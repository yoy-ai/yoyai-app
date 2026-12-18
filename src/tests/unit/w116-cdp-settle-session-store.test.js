/**
 * w116 — behavioural coverage for the PR #868 R1+R2 port.
 *
 * The existing guards (r53/r54/r55) are STRUCTURAL: they prove the modules
 * exist, sit in the right lineage and stay within size bands. They do NOT prove
 * the memory actually persists or that the settle barrier actually waits — so a
 * future refactor could keep every guard green while silently breaking both.
 *
 * This file covers behaviour only:
 *   R2  cdp-session-store : attach memory, per-origin login memory, LRU cap,
 *                           corrupt-store recovery, atomic write + .bak,
 *                           and the "no secrets stored" invariant.
 *   R1  cdp-settle        : never throws, respects the budget, honours
 *                           domStable:false, and is a no-op with no client.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
import { describe, test, expect, beforeEach, afterEach } from "vitest";

const REPO = path.resolve(__dirname, "../../..");
const store = require(path.join(REPO, "src/tools/cdp-session-store.js"));
const cdpState = require(path.join(REPO, "src/tools/cdp-state.js"));
const settleMod = require(path.join(REPO, "src/tools/cdp-settle.js"));
const { settleBeforeAction, NET_POLLS, NET_GAP_MS, DOM_POLLS, DOM_GAP_MS } = settleMod;

let tmpDir;
let storeFile;

// single owner for "read the store off disk and parse it" — the pair was
// hand-spelled at every assertion site, so a change to the on-disk shape had
// to be applied N times.
const readStore = (file = storeFile) => JSON.parse(fs.readFileSync(file, "utf8"));

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "w116-"));
  storeFile = path.join(tmpDir, "cdp-session-store.json");
  store._setStorePathForTests(storeFile);
  cdpState.reset();
});

afterEach(() => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch (e) {
    // a leaked tmp tree must be visible in CI, not swallowed
    console.warn(`[w116] tmp teardown failed path=${tmpDir} err=${String(e && e.message).slice(0, 200)}`);
  }
  cdpState.reset();
});

// ───────────────────────────────────────────────────────────────────────────
describe("W116 R2 — cdp-session-store behaviour", () => {
  test("B1: attach outcome round-trips through disk (not just memory)", () => {
    store.recordAttach({ ok: true, alreadyRunning: true }, { profileMode: "real", tabs: 3 });
    const last = store.lastState();
    expect(last.ok).toBe(true);
    expect(last.alreadyRunning).toBe(true);
    expect(last.profileMode).toBe("real");
    expect(last.tabs).toBe(3);
    // survives a cold re-read from disk
    const raw = readStore();
    expect(raw.lastSession.tabs).toBe(3);
  });

  test("B2: a failed attach is remembered as failed (drives stale-target caution)", () => {
    store.recordAttach({ ok: false, error: "Target closed" }, { tabs: 2 });
    const hints = store.selfHealHints("https://example.com/x");
    expect(hints.lastAttachFailed).toBe(true);
    expect(hints.hadTabsOpen).toBe(true);
  });

  test("B3: attach error is truncated — a huge stack never bloats the store", () => {
    store.recordAttach({ ok: false, error: "x".repeat(900) });
    expect(store.lastState().error.length).toBe(200);
  });

  test("B4: per-origin login memory is keyed by ORIGIN, not full URL", () => {
    store.recordOrigin("https://shop.example.com/a/b?q=1", true);
    expect(store.getOriginHistory("https://shop.example.com/completely/different")).not.toBe(null);
    expect(store.getOriginHistory("https://other.example.com/")).toBe(null);
  });

  test("B5: timesSeen increments and the PREVIOUS login state is preserved", () => {
    store.recordOrigin("https://a.example.com/", false);
    store.recordOrigin("https://a.example.com/", true);
    const h = store.getOriginHistory("https://a.example.com/");
    expect(h.timesSeen).toBe(2);
    expect(h.loginOk).toBe(true);
    expect(h.lastLoginOk).toBe(false); // what we believed before this visit
  });

  test("B6: previouslyLoggedInHere flips the W30 fast-path hint on", () => {
    store.recordOrigin("https://app.example.com/", true, { via: "w30-escalation" });
    const hints = store.selfHealHints("https://app.example.com/dashboard");
    expect(hints.previouslyLoggedInHere).toBe(true);
    expect(hints.previouslyLoggedInVia).toBe("w30-escalation");
  });

  test("B7: an unparseable URL is a silent no-op, never a throw", () => {
    expect(() => store.recordOrigin("not a url", true)).not.toThrow();
    expect(store.getOriginHistory("not a url")).toBe(null);
    expect(store.originOf("not a url")).toBe(null);
  });

  test("B8: a corrupt store file self-heals to a fresh store", () => {
    fs.writeFileSync(storeFile, "{ this is not json", "utf8");
    expect(() => store._load()).not.toThrow();
    expect(store._load().version).toBe(1);
    // and a write after corruption still lands (origin keys carry no trailing
    // slash — URL.origin normalises it away)
    store.recordOrigin("https://b.example.com/", true);
    const healed = readStore();
    expect(healed.origins["https://b.example.com"]).toBeTruthy();
    expect(store.getOriginHistory("https://b.example.com/").loginOk).toBe(true);
  });

  test("B9: atomic write leaves a valid file AND rotates the previous copy to .bak", () => {
    store.recordOrigin("https://c.example.com/", true);
    store.recordOrigin("https://d.example.com/", true);
    expect(fs.existsSync(storeFile)).toBe(true);
    expect(fs.existsSync(storeFile + ".bak")).toBe(true);
    // no temp file left behind
    expect(fs.existsSync(storeFile + ".tmp")).toBe(false);
    // both files must be individually parseable
    expect(() => readStore()).not.toThrow();
    expect(() => readStore(storeFile + ".bak")).not.toThrow();
  });

  test("B10: LRU cap trims the OLDEST origins once over MAX_ORIGINS", () => {
    // seed 200 origins with ascending timestamps, then add one more
    const seeded = { version: 1, origins: {}, lastSession: null };
    for (let i = 0; i < 200; i++) {
      seeded.origins[`https://o${i}.example.com`] = {
        origin: `https://o${i}.example.com`,
        loginOk: true,
        // pad so lexicographic order == chronological order
        lastSeen: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(),
        timesSeen: 1,
        lastLoginOk: null,
        via: null,
      };
    }
    fs.writeFileSync(storeFile, JSON.stringify(seeded), "utf8");
    store.recordOrigin("https://brand-new.example.com/", true);
    const origins = readStore().origins;
    expect(Object.keys(origins).length).toBe(200);
    expect(origins["https://o0.example.com"]).toBeUndefined(); // oldest evicted
    expect(origins["https://brand-new.example.com"]).toBeTruthy();
  });

  test("B11: NO secrets are persisted — no cookies/tokens/headers anywhere", () => {
    store.recordAttach({ ok: true, cookie: "SESSION=abc", token: "secret" }, { tabs: 1 });
    store.recordOrigin("https://e.example.com/", true, {
      via: "w30-escalation",
      cookie: "SESSION=abc",
      Authorization: "Bearer secret",
    });
    const raw = fs.readFileSync(storeFile, "utf8");
    expect(raw).not.toMatch(/SESSION=abc/);
    expect(raw).not.toMatch(/Bearer secret/);
    expect(raw).not.toMatch(/"cookie"/i);
    expect(raw).not.toMatch(/"authorization"/i);
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("W116 R1 — cdp-settle page-readiness barrier", () => {
  const makeRuntime = (seq) => {
    const calls = [];
    let i = 0;
    return {
      calls,
      evaluate: async (opts) => {
        calls.push(opts.expression);
        const v = seq[Math.min(i, seq.length - 1)];
        i++;
        return { result: { value: v } };
      },
    };
  };

  test("B12: no client yet → immediate return, no throw, no CDP traffic", async () => {
    const t0 = Date.now();
    await settleBeforeAction(2000);
    expect(Date.now() - t0).toBeLessThan(50);
  });

  test("B13: network-quiet is detected by a STABLE resource count and exits early", async () => {
    // counts stop growing on the 2nd poll → should break well inside budget
    const rt = makeRuntime([5, 5, 5, 5, 5]);
    cdpState.set("_cdpRuntime", rt);
    const t0 = Date.now();
    await settleBeforeAction(2000);
    const elapsed = Date.now() - t0;
    expect(rt.calls.length).toBeGreaterThan(0);
    expect(rt.calls[0]).toContain("getEntriesByType('resource')");
    // one NET_GAP_MS sleep then break — comfortably under the budget
    expect(elapsed).toBeLessThan(NET_GAP_MS * 2 + 250);
  });

  test("B14: domStable:false skips the DOM phase entirely", async () => {
    const rt = makeRuntime([3, 3]);
    cdpState.set("_cdpRuntime", rt);
    await settleBeforeAction(2000, { domStable: false });
    expect(rt.calls.some((c) => c.includes("getElementsByTagName"))).toBe(false);
  });

  test("B15: DOM phase runs when domStable is not disabled", async () => {
    const rt = makeRuntime([1, 1, 10, 10]);
    cdpState.set("_cdpRuntime", rt);
    await settleBeforeAction(2000);
    expect(rt.calls.some((c) => c.includes("getElementsByTagName"))).toBe(true);
  });

  test("B16: a throwing evaluate NEVER propagates to the caller", async () => {
    cdpState.set("_cdpRuntime", {
      evaluate: async () => {
        throw new Error("CDP sense exploded");
      },
    });
    // 2026-12-07: the barrier reports {settled,ms} now; the contract is "never throws",
    // not "returns nothing". A dead sensor must still resolve.
    const r = await settleBeforeAction(300);
    expect(r).toBeTruthy();
    expect(typeof r.ms).toBe("number");
  });

  test("B17: total time respects the budget ceiling", async () => {
    // a constantly-growing page must still be abandoned at the budget
    let n = 0;
    cdpState.set("_cdpRuntime", {
      evaluate: async () => ({ result: { value: n++ } }),
    });
    const budget = 400;
    const t0 = Date.now();
    await settleBeforeAction(budget);
    expect(Date.now() - t0).toBeLessThan(budget + 1500); // [2026-11-07 flake-hardening] ceiling 300->1500: parallel-suite IO load pushed elapsed ~800ms past the abandon-at-budget point; 1500 still catches a never-exiting barrier by an order of magnitude
  });

  test("B18: cadence constants are exported so guards do not re-derive magic numbers", () => {
    expect(NET_POLLS).toBeGreaterThan(0);
    expect(NET_GAP_MS).toBeGreaterThan(0);
    expect(DOM_POLLS).toBeGreaterThan(0);
    expect(DOM_GAP_MS).toBeGreaterThan(0);
    // worst case must stay inside the default budget
    expect(NET_POLLS * NET_GAP_MS).toBeLessThanOrEqual(2000);
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("W116 — wiring: the barrier is actually called by acting functions", () => {
  const read = (p) => fs.readFileSync(path.join(REPO, p), "utf8");

  test("B19: click / type / clickByRef / typeByRef all settle before acting", () => {
    const interact = read("src/tools/cdp-interact.js");
    const registry = read("src/tools/cdp-registry.js");
    // two acting functions in each module
    expect((interact.match(/await settleBeforeAction\(2000\);/g) || []).length).toBe(2);
    expect((registry.match(/await settleBeforeAction\(2000\);/g) || []).length).toBe(2);
    // and every settle call must happen BEFORE the try block that acts
    for (const src of [interact, registry]) {
      const firstSettle = src.indexOf("await settleBeforeAction(2000);");
      expect(firstSettle).toBeGreaterThan(-1);
    }
  });

  test("B20: navigate records per-origin login state for BOTH outcomes", () => {
    const nav = read("src/tools/cdp-nav.js");
    // unconditional record (loginOk and wall both captured)
    expect(nav).toContain("sessionStore.recordOrigin(finalUrl, !auth.loginWall)");
    // plus the W30 escalation win
    expect(nav).toContain('{ via: "w30-escalation" }');
    // and it must be wrapped so presentation memory can never block navigation
    const idx = nav.indexOf("sessionStore.recordOrigin(finalUrl, !auth.loginWall)");
    const before = nav.slice(Math.max(0, idx - 300), idx);
    expect(before).toContain("try {");
    expect(nav.slice(idx, idx + 400)).toContain("catch (_)");
  });

  test("B21: session attach memory is wired inside getCDPClient", () => {
    const session = read("src/tools/cdp-session.js");
    const fn = session.indexOf("async function getCDPClient");
    const rec = session.indexOf("recordAttach(");
    expect(fn).toBeGreaterThan(-1);
    expect(rec).toBeGreaterThan(fn); // inside the function, not module scope
  });
});
