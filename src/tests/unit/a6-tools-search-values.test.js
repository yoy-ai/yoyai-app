/**
 * A6 / tools-search + tools-search-browser-apps — APP-LEVEL pin (returned values only).
 * No chat, no model turn. Asserts the RESULT OBJECT of the real handlers.
 *
 * Rows: A6 tools-search (core web_search) + A6 tools-search-browser-apps (web_search_google)
 * Defect shape (ledger 11-21): Google fallback returned {ok:true, results:[]} — a fake success.
 * Fixed by #4531 (099bad963): empty <h3> parse now falls back to tieredSearch and returns
 * ok:false + honest error instead of ok:true with zero items.
 *
 * Owner chain (origin/main 1ef0c090d):
 *   src/tool-executor.js:581          case "web_search" -> _webSearch
 *   src/tool-handlers/web-tools.js    applyWebMixin -> _webSearch -> tieredSearch
 *   src/tools/search-tiered.js:423    _floorErrorEnvelope (honest offline envelope)
 *   src/tools/web-browser-readonly.js web_search_google (fallback + ok:false branch)
 *
 * ── HERMETIC OFFLINE BREAKER (2026-11-26 hardening; lifts the 17:33 gate HOLD) ──
 * The previous `global.fetch = offlineFetch()` stub was a NO-OP on every network
 * path this contract pins. None of the three channels read global.fetch — all of
 * them bottom out in node-fetch, loaded by NATIVE dynamic import inside CJS
 * siblings (safe-fetch.js:11 documents per-file vi.mock("node-fetch") as the seam
 * for CJS `require`, but a dynamic `import()` in a CJS file bypasses the vitest
 * mock registry — verified live: mock hit-counter stayed 0 while real network
 * calls took 4s):
 *   src/tools/search-tiered-providers.js:23   const fetch = async () => await import("node-fetch")
 *   src/tools/web-browser-readonly.js:21      safe-fetch wrap over import("node-fetch")
 *   src/tools/meta-search.js:17               safe-fetch wrap over import("node-fetch")
 * Symptom: the pins leaned on the REAL network (≈4s live latency observed while
 * "stubbed") and went red on cold runs whenever real DNS/latency shifted.
 *
 * The breaker below patches `http.request` / `https.request` on the REAL core
 * module objects (same mutable module.exports instance node-fetch resolves), so
 * EVERY outbound request from the pinned contract is intercepted deterministically:
 *   - "offline"  → request emits ENETUNREACH instantly (no sockets, cold or warm)
 *   - "respond"  → forwarded through the REAL http machinery to a loopback server
 *                  (127.0.0.1 only — nothing leaves the machine) that serves the
 *                  synthetic control payload. Real ClientRequest/IncomingMessage
 *                  → real node-fetch Response → real provider pipeline. The
 *                  control URLs exist only in this file, so the live network can
 *                  never produce them: a pass proves the breaker sits on the real
 *                  path and the pins are driven by the stub, not network mood.
 * web_navigate keeps its designed LaneB seam (__setLaneBNavForTest), which was
 * already intercepting correctly; only the tieredSearch channels needed this.
 *
 * ── MEASURED 2026-11-26 23:3x (hardening:pr4657-hermetic-pin) ────────────────
 * Why the breaker and NOT the prescribed vi.mock("node-fetch") alone: the mock
 * covers only the ESM channel. Same probe, same run, one hoisted vi.mock:
 *     web_search_google (web-browser-readonly.js:21, ESM)  → 1 mock hit,   3ms
 *     tieredSearch       (search-tiered-providers.js:23, CJS native import())
 *                                                           → 0 mock hits, 4037ms
 * i.e. the core floor would still have gone to the real network. The breaker
 * patches the core request function every channel bottoms out in, so ONE seam
 * covers all three. Verified hermeticity two ways: breaker hit-counter advances
 * (seam is live) and node:net connect counter stays empty (no real socket).
 * The residual ~1s per call was never network — it was search-quality's Brave
 * 429-prevention gap, neutralised test-side (see beforeAll) so the file runs
 * offline in ~0.7s instead of ~12s.
 */
import { describe, it, expect, afterEach, beforeAll, afterAll } from "vitest";
import { createRequire } from "node:module";
import wb from "../../tools/web-browser-readonly.js";
import { applyWebMixin } from "../../tool-handlers/web-tools.js";
import { tieredSearch } from "../../tools/search-tiered.js";

const { TOOLS, __setLaneBNavForTest } = wb;
const require_ = createRequire(import.meta.url);
const http = require_("node:http");
const https = require_("node:https");
const net = require_("node:net");
const searchQuality = require_("../../tools/search-quality.js");

// ── Hermeticity counter (zero real sockets) ──────────────────────────────────
// Every outbound TCP connect that is NOT loopback lands here, whoever issues it
// (node-fetch, undici, http.request, a stray SDK). The suite asserts this stays
// empty — a pin that needs working internet is not a pin. Loopback is allowed:
// the respond-mode control server lives on 127.0.0.1 in this same file.
const externalConnects = [];
const origSocketConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const t = args[0];
  const host = t && typeof t === "object" ? String(t.host || t.path || "") : String(t || "");
  if (!/^(127\.0\.0\.1|localhost|::1)?$/.test(host)) externalConnects.push(host);
  return origSocketConnect.apply(this, args);
};

// Google SERP with NO <h3> result markup — exactly the shape that produced the fake success.
const GOOGLE_NO_H3_HTML =
  "<!doctype html><html><head><title>Google</title></head><body>" +
  "<h1>Google Search</h1><p>unusual query — nothing parseable here</p></body></html>";

// Synthetic DDG instant-answer payload. URLs exist ONLY here — the live network
// can never return them, so a passing respond-control proves the breaker is
// live on the REAL code path (never a vacuous green).
const DDG_CONTROL = {
  AbstractText: "Synthetic abstract from the offline harness control.",
  AbstractURL: "https://offline-harness.invalid/abstract",
  Heading: "Offline Harness Control",
  RelatedTopics: [
    { Text: "Control topic one - synthetic", FirstURL: "https://offline-harness.invalid/t1" },
    { Text: "Control topic two - synthetic", FirstURL: "https://offline-harness.invalid/t2" },
  ],
};

// ── Breaker state + loopback control server ───────────────────────────────────
const breaker = { mode: "offline", hits: 0, server: null, port: 0 };
const origHttpRequest = http.request;
const origHttpsRequest = https.request;
let origThrottleBrave = null;

function breakerRequest(...args) {
  breaker.hits += 1;
  // Normalize node-fetch's call shape: (urlString|URL, options) or (options)
  let opts = {};
  if (typeof args[0] === "string" || args[0] instanceof URL) {
    const u = new URL(args[0].toString());
    opts = { ...(args[1] || {}), hostname: u.hostname, port: u.port, path: u.pathname + u.search };
  } else if (args[0] && typeof args[0] === "object") {
    opts = { ...args[0], ...(args[1] || {}) };
  }

  if (breaker.mode === "offline") {
    // Deterministic offline: emit ENETUNREACH after the current tick so every
    // listener node-fetch attaches synchronously is in place first.
    const req = new (require_("node:events").EventEmitter)();
    req.end = () => {};
    req.write = () => {};
    req.flushHeaders = () => {};
    req.abort = () => {};
    req.destroy = () => {};
    req.setNoDelay = () => req;
    req.setSocketKeepAlive = () => req;
    req.setTimeout = () => req;
    req.destroyed = false;
    process.nextTick(() => req.emit("error", new Error("ENETUNREACH offline test harness")));
    return req;
  }
  // respond: forward through the REAL http machinery to the loopback control
  // server. Real ClientRequest + real IncomingMessage + real node-fetch Response
  // — zero contract fakery, and nothing leaves the machine.
  return origHttpRequest({
    ...opts,
    protocol: "http:",
    hostname: "127.0.0.1",
    port: breaker.port,
    agent: false,
  });
}

beforeAll(async () => {
  http.request = breakerRequest;
  https.request = breakerRequest;
  // The product's Brave 429-prevention gap (search-quality.throttleBrave,
  // BRAVE_MIN_GAP_MS + jitter) is pure DEAD TIME offline: it exists only to
  // space out REAL Brave requests. Measured 2026-11-26: one offline
  // searchBraveHtml call = 1052ms of pure sleep; neutralising it (test-side
  // only, same shared CJS module object the product requires — the call site
  // does a property lookup at call time) took tieredSearch from
  // 1111/2498ms to 116/224/265ms. No product file changes.
  origThrottleBrave = searchQuality.throttleBrave;
  searchQuality.throttleBrave = async () => {};
  breaker.server = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(DDG_CONTROL));
  });
  await new Promise((resolve) => breaker.server.listen(0, "127.0.0.1", resolve));
  breaker.port = breaker.server.address().port;
});

afterAll(async () => {
  http.request = origHttpRequest;
  https.request = origHttpsRequest;
  searchQuality.throttleBrave = origThrottleBrave;
  net.Socket.prototype.connect = origSocketConnect;
  if (breaker.server) await new Promise((resolve) => breaker.server.close(resolve));
});

afterEach(() => {
  breaker.mode = "offline";
  __setLaneBNavForTest(null);
});

function makeExecutor(config) {
  function FakeExecutor() {}
  applyWebMixin(FakeExecutor);
  const ex = new FakeExecutor();
  ex.loadConfig = () => config;
  return ex;
}

const configNoKeys = () => ({
  security: { enhancements: { search: {} } },
  enhanced: { webSearch: {} },
  keys: [],
  apiKeys: [],
  ui: { language: "en" },
});

describe("A6 tools-search — returned value contract (no chat, values only)", () => {
  it("CORE web_search: offline + no keys returns success:false + honest error, results EMPTY", async () => {
    const ex = makeExecutor(configNoKeys());
    const r = await ex._webSearch("sydney opera house hours", 5);
    expect(r.success).toBe(false);
    expect(typeof r.error).toBe("string");
    expect(r.error.length).toBeGreaterThan(10);
    expect(r.error).toContain("No API keys configured and no internet");
    // shipped failure envelope has NO fake items: results absent or empty
    expect((r.results || []).length).toBe(0);
  });

  it("CORE web_search: never success:true with zero items (the defect shape)", async () => {
    const ex = makeExecutor(configNoKeys());
    const r = await ex._webSearch("anything at all", 5);
    expect(r.success === true && (r.results || []).length === 0).toBe(false);
  });

  it("SIBLING web_search_google: empty SERP parse must NOT return ok:true with results:[]", async () => {
    __setLaneBNavForTest({ fetch: async () => new Response(GOOGLE_NO_H3_HTML, { status: 200 }) });
    const r = await TOOLS.web_search_google({ query: "electron ipcMain" });
    // THE assertion: the 11-21 defect returned ok:true + results:[] here.
    expect(r.ok).toBe(false);
    expect(Array.isArray(r.results)).toBe(true);
    expect(r.results).toHaveLength(0);
    expect(typeof r.error).toBe("string");
    expect(r.error.length).toBeGreaterThan(10);
  });

  // ── TEETH — the breaker is live on the real path, never a vacuous green ─────
  // (a) seam-liveness: tieredSearch's own calls pass THROUGH the breaker (hit
  //     counter advances) and produce the deterministic no-keys floor envelope.
  // (b) positive control: flip the SAME seam to respond (loopback) — only the
  //     REAL provider pipeline can turn the synthetic DDG payload into
  //     success:true with a harness-only URL; the live network cannot emit it.
  // (c) counter-control: seam back offline → the pinned floor envelope returns.
  it("TEETH: breaker is live — respond-control reaches tieredSearch; offline-control drives the floor envelope", async () => {
    const hitsBefore = breaker.hits;

    const down = await tieredSearch("offline harness control", 5);
    expect(down.success).toBe(false);
    expect(down.error).toContain("No API keys configured and no internet");
    expect(breaker.hits).toBeGreaterThan(hitsBefore); // real path really passes through the breaker

    breaker.mode = "respond";
    const live = await tieredSearch("offline harness control", 5);
    expect(live.success).toBe(true);
    expect(live.results.some((r) => r.url === "https://offline-harness.invalid/abstract")).toBe(true);

    breaker.mode = "offline";
    const down2 = await tieredSearch("offline harness control", 5);
    expect(down2.success).toBe(false);
    expect(down2.error).toContain("No API keys configured and no internet");
  });

  // ── HERMETICITY — nothing above may have opened a real socket ───────────────
  // Runs last (file order): after every channel has been exercised, the count
  // of non-loopback connects must still be zero. This is the assertion that
  // makes "hermetic" a property of the suite rather than a claim in a comment.
  it("HERMETIC: every channel above ran without opening a single real socket", () => {
    expect(externalConnects).toEqual([]);
  });
});
