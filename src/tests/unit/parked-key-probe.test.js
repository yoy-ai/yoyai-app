/**
 * Background revival probe for parked keys — Boss directive 2026-12-09, pinned.
 *
 * "如果要 check 嘅時候… 我哋係真係要 check 到… 係有 quota，唔係就咁睇下"
 *
 * The contract this file pins:
 *   1. A parked key is NEVER handed to the user's turn — not once per window,
 *      not ever. (Selection is parked-provider-filter's job; asserted here end
 *      to end so the two modules cannot drift apart.)
 *   2. The BACKGROUND probe spends the probe window instead, and it spends it
 *      destructively: one tiny request per parked key per window.
 *   3. The probe goes through the SAME provider factory with the REAL key +
 *      model, asks for ONE output token and does not retry.
 *   4. Success → the key is cleared and selectable again on the normal path, at
 *      its own priority position.
 *   5. Failure → the key stays parked for its full TTL; nothing else changes.
 *   6. Local providers and keyless entries are never probed.
 *   7. A throwing / rejected / hanging probe is a failed probe, never a crash.
 *
 * How this is mocked — measured on vitest 4.1.5 in THIS repo, not assumed:
 *   vi.mock("ai") is honoured by `await import()` but BYPASSED by require(),
 *   and the probe module is CommonJS (`require("ai")`). So the "ai" module is
 *   real and the seam is the NETWORK boundary instead: global.fetch is stubbed
 *   for the whole file. That also makes the test stronger — it exercises the
 *   real SDK request path (real headers, real auth header, real max_tokens)
 *   with zero network and zero tokens.
 *   The call log lives OUTSIDE the per-test module graph because beforeEach
 *   calls vi.resetModules().
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PARKED_TTL_MS = 7 * 24 * 60 * 60 * 1000; // a week-long plan cap
const entry = (suffix = "AAAA1111", provider = "zai-coding") => ({
  provider,
  model: "glm-5.3",
  key: "sk-test-" + suffix,
});

// ── shared state, deliberately OUTSIDE the per-test module graph ─────────────
const net = { calls: [], next: "ok" }; // next: "ok" | "throw" | "reject" | "hang"
const jsonResponse = (status, body) => ({
  status,
  ok: status >= 200 && status < 300,
  // the real SDK iterates response.headers — a plain object throws "not iterable"
  headers: new Headers({ "content-type": "application/json" }),
  json: async () => body,
  text: async () => JSON.stringify(body),
});
const okResponse = () =>
  jsonResponse(200, {
    id: "probe",
    object: "chat.completion",
    model: "probe-model",
    choices: [{ index: 0, message: { role: "assistant", content: "p" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
const fetchStub = vi.fn(async (url, init) => {
  let body = null;
  try {
    body = init && typeof init.body === "string" ? JSON.parse(init.body) : null;
  } catch (_e) {
    body = null;
  }
  net.calls.push({
    url: String(url),
    auth: (init && init.headers && (init.headers.Authorization || init.headers.authorization)) || null,
    body,
  });
  if (net.next === "reject") throw new TypeError("fetch failed");
  if (net.next === "hang") return new Promise(() => {}); // never settles
  if (net.next === "throw") {
    return jsonResponse(402, { error: { message: "Insufficient balance", code: "1113" } });
  }
  return jsonResponse(200, {
    id: "probe",
    object: "chat.completion",
    model: "probe-model",
    choices: [{ index: 0, message: { role: "assistant", content: "p" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
});

let probe;
let STATE;
let filterParkedProviders;

beforeEach(() => {
  vi.resetModules(); // fresh provider-state maps for every test
  vi.stubGlobal("fetch", fetchStub);
  fetchStub.mockClear();
  net.calls.length = 0;
  net.next = "ok";
  probe = require("../../runtime/sdk/parked-key-probe");
  STATE = require("../../runtime/sdk/agent-helpers-provider-state");
  filterParkedProviders = require("../../runtime/sdk/parked-provider-filter").filterParkedProviders;
});

afterEach(async () => {
  if (probe) await probe.stopParkedKeyProbe();
  if (STATE) STATE.clearAllEntryTerminal();
  vi.unstubAllGlobals();
  net.calls.length = 0;
});

const selectable = (e, healthy) => filterParkedProviders([e, healthy]).includes(e);
const openWindow = () => Date.now() + STATE.PROBE_EVERY_MS + 1000;

describe("parked-key-probe — background probe replaces the selection probe", () => {
  it("1. a parked key is never handed to the user's turn, even when its window is open", () => {
    const e = entry("NEVER1111");
    const healthy = entry("HEAL9999");
    STATE.markEntryTerminal(e, PARKED_TTL_MS);
    expect(selectable(e, healthy)).toBe(false);

    // the window is open, and it goes to the BACKGROUND probe, not to the user
    const targets = STATE.getParkedProbeTargets(openWindow());
    expect(targets.length).toBe(1);
    expect(targets[0].entry.key).toBe(e.key);
    expect(selectable(e, healthy)).toBe(false); // the user's turn never gets it
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it("2. the probe sends ONE tiny REAL request with the real key + model, then revives the key", async () => {
    const e = entry("REVIVE2222");
    const healthy = entry("HEAL9999");
    STATE.markEntryTerminal(e, PARKED_TTL_MS);
    expect(STATE.isEntryTerminalDead(e)).toBe(true);
    expect(selectable(e, healthy)).toBe(false);

    const out = await probe.scanOnce(openWindow());

    expect(out).toEqual({ scanned: 1, probed: 1, revived: 1 });
    expect(fetchStub).toHaveBeenCalledTimes(1);
    const [call] = net.calls;
    expect(call.url).toContain("chat/completions");
    expect(call.auth).toBe("Bearer " + e.key); // the REAL key was sent
    expect(call.body.model).toBe("glm-5.3"); // the REAL model was sent
    expect(call.body.max_tokens).toBe(1); // one token
    expect(call.body.messages.length).toBe(1); // the user's context is NOT sent
    // revived: back on the normal path, no longer parked
    expect(STATE.isEntryTerminalDead(e)).toBe(false);
    expect(selectable(e, healthy)).toBe(true);
  });

  it("3. a failed probe leaves the key parked for its full TTL and does not re-probe inside the window", async () => {
    const e = entry("STILL3333");
    const healthy = entry("HEAL9999");
    STATE.markEntryTerminal(e, PARKED_TTL_MS);
    net.next = "throw"; // 402 insufficient balance

    const t1 = openWindow();
    const out = await probe.scanOnce(t1);
    expect(out).toEqual({ scanned: 1, probed: 1, revived: 0 });
    expect(fetchStub).toHaveBeenCalledTimes(1);
    expect(STATE.isEntryTerminalDead(e)).toBe(true); // still parked
    expect(selectable(e, healthy)).toBe(false); // still never the user's turn

    // a second scan inside the same window sends nothing — the window was consumed
    const out2 = await probe.scanOnce(t1 + 30 * 1000);
    expect(out2).toEqual({ scanned: 0, probed: 0, revived: 0 });
    expect(fetchStub).toHaveBeenCalledTimes(1);

    // next window: exactly one request again
    const out3 = await probe.scanOnce(t1 + STATE.PROBE_EVERY_MS + 2000);
    expect(out3).toEqual({ scanned: 1, probed: 1, revived: 0 });
    expect(fetchStub).toHaveBeenCalledTimes(2);
  });

  it("3b. a revived key keeps its own priority position in the cascade (no reordering)", async () => {
    const first = entry("FIRST4444"); // user's #1 preference — parked
    const second = entry("SECOND555"); // user's #2 — healthy
    STATE.markEntryTerminal(first, PARKED_TTL_MS);
    let order = filterParkedProviders([first, second]).map((x) => x.key);
    expect(order).toEqual([second.key]); // parked #1 is skipped

    await probe.scanOnce(openWindow()); // probe succeeds → first comes back
    order = filterParkedProviders([first, second]).map((x) => x.key);
    expect(order).toEqual([first.key, second.key]); // and it is #1 again
  });

  it("4. a healthy sibling is never probed and never touched", async () => {
    const dead = entry("DEAD66666");
    const alive = entry("ALIVE7777");
    STATE.markEntryTerminal(dead, PARKED_TTL_MS);
    net.next = "throw";
    await probe.scanOnce(openWindow());
    expect(fetchStub).toHaveBeenCalledTimes(1);
    expect(net.calls[0].auth).toBe("Bearer " + dead.key);
    expect(STATE.isEntryTerminalDead(alive)).toBe(false);
    expect(selectable(alive, entry("OTHER8888"))).toBe(true);
  });

  it("5. local providers and keyless entries are never probed", async () => {
    expect(await probe.probeParkedEntry({ provider: "lmstudio", model: "" })).toBe(false);
    expect(await probe.probeParkedEntry({ provider: "zai-coding", key: "", model: "glm-5.3" })).toBe(false);
    expect(await probe.probeParkedEntry(null)).toBe(false);
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it("6. a rejected request is a failed probe, never a crash", async () => {
    net.next = "reject";
    expect(await probe.probeParkedEntry(entry("REJECT999"))).toBe(false);
    expect(fetchStub).toHaveBeenCalledTimes(1);
  });

  // [D follow-up 2026-12-12] "does not retry" must hold on EVERY provider route, not just the
  // one id test 6 uses. The fetch layer below the SDK retries transient errors up to 5 times
  // (_resilient); the probe opts into the single-shot wrapper, so a rejected probe is ONE
  // request whatever the provider: the anthropic / openai / google branches, a thinking compat
  // route (zai-coding -> zai_thinking) and a plain compat route (openrouter). CI run
  // 48965667634 went red here at 5 calls.
  it("6d. a rejected probe is ONE request on every provider route (no retry below the SDK)", async () => {
    const routes = ["anthropic", "openai", "google", "zai-coding", "openrouter"];
    for (const provider of routes) {
      fetchStub.mockClear();
      net.next = "reject";
      expect(await probe.probeParkedEntry(entry("ONCE0000", provider))).toBe(false);
      expect(fetchStub, provider + " probe must send exactly one request").toHaveBeenCalledTimes(1);
    }
  });

  it("6e. a transient rejection is still retried on a normal turn (single-shot is opt-in)", async () => {
    // The user's turn must keep its DNS resilience: the plain resilient fetch (what a normal
    // turn uses, because it never passes opts.singleShot) still retries the same transient
    // error. Fix D never trades the turn's retries for the probe's.
    const { resilientFetch } = require("../../runtime/sdk/resilient-fetch");
    fetchStub.mockClear();
    net.next = "reject";
    await expect(resilientFetch("https://probe.invalid/v1/x", {}, 3)).rejects.toThrow();
    expect(fetchStub.mock.calls.length).toBe(3);
  });

  it("6f. the single-shot wrapper still reports the request to the run's bookkeeping", async () => {
    // One request, no retry — but the stall timers must still hear it open and settle.
    const { single } = require("../../runtime/sdk/resilient-fetch");
    const lifecycle = require("../../runtime/sdk/provider-request-lifecycle");
    const ac = new AbortController();
    let openDuringCall = null;
    const fetchImpl = async () => {
      openDuringCall = lifecycle.openCount(ac.signal);
      return new Response("{}");
    };
    await single(fetchImpl)("https://probe.invalid/v1/x", { signal: ac.signal });
    expect(openDuringCall).toBe(1); // open while the request is in flight
    expect(lifecycle.openCount(ac.signal)).toBe(0); // released when it settles
    expect(lifecycle.faults()).toEqual({ faults: 0, listenerFaults: 0 });
  });

  it("6b. a throwing provider factory is a failed probe, never a crash", async () => {
    // the factory is require()'d by the probe (CommonJS), so the real module's
    // export is replaced for this test and restored afterwards
    const providers = require("../../runtime/sdk/providers");
    const original = providers.createProviderInstance;
    providers.createProviderInstance = () => {
      throw new Error("unknown provider");
    };
    try {
      expect(await probe.probeParkedEntry(entry("THROW8888"))).toBe(false);
    } finally {
      providers.createProviderInstance = original;
    }
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it("6c. a probe that never answers times out, stays parked, and does not block the rest of the scan", async () => {
    const e = entry("HANG99999");
    const after = entry("AFTER1111");
    STATE.markEntryTerminal(e, PARKED_TTL_MS);
    STATE.markEntryTerminal(after, PARKED_TTL_MS);
    // first fetch hangs; the second one answers normally
    let n = 0;
    fetchStub.mockImplementation(async (url, init) => {
      n += 1;
      if (n === 1) return new Promise(() => {});
      return okResponse();
    });
    const started = Date.now();
    const out = await probe.scanOnce(openWindow());
    const elapsed = Date.now() - started;
    expect(out).toEqual({ scanned: 2, probed: 2, revived: 1 });
    expect(elapsed).toBeGreaterThanOrEqual(probe.PROBE_TIMEOUT_MS - 50);
    expect(elapsed).toBeLessThan(probe.PROBE_TIMEOUT_MS + 15000); // it really timed out, did not hang
    expect(STATE.isEntryTerminalDead(e)).toBe(true); // hung key: still parked
    expect(STATE.isEntryTerminalDead(after)).toBe(false); // the next key was still probed and revived
  }, 60000);

  it("7. an empty parked set is a no-op scan", async () => {
    expect(await probe.scanOnce()).toEqual({ scanned: 0, probed: 0, revived: 0 });
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it("8. a key parked AFTER the timer started is found by the next scan", async () => {
    const e = entry("LATER2222");
    STATE.markEntryTerminal(e, PARKED_TTL_MS);
    // scan #1 inside the 15-min window: the key is parked, nothing is due yet
    expect(await probe.scanOnce(Date.now() + 60 * 1000)).toEqual({ scanned: 0, probed: 0, revived: 0 });
    expect(fetchStub).not.toHaveBeenCalled();
    // window opens → the next scan revives it
    expect(await probe.scanOnce(openWindow())).toEqual({ scanned: 1, probed: 1, revived: 1 });
    expect(fetchStub).toHaveBeenCalledTimes(1);
    expect(STATE.isEntryTerminalDead(e)).toBe(false);
  });

  it("9. the timer is idempotent and stop() clears it", async () => {
    const t1 = probe.startParkedKeyProbe({ scanEveryMs: 60 * 60 * 1000, startDelayMs: 60 * 60 * 1000 });
    const t2 = probe.startParkedKeyProbe({ scanEveryMs: 60 * 60 * 1000 });
    expect(t1).toBe(t2); // same timer, not a second one
    expect(probe.__parkProbeState()).toEqual({ running: true, scanning: false });
    await probe.stopParkedKeyProbe();
    expect(probe.__parkProbeState()).toEqual({ running: false, scanning: false });
    expect(fetchStub).not.toHaveBeenCalled();
  });
});
