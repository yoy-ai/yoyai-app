/**
 * w5089-obw-key-verdict-contract.test.js  (A1 P0 — first-run wizard can never show "Key works!")
 *
 * DEFECT (main 00586b170, 2026-12-12): the first-run wizard's Test-key button could never succeed.
 * The two ends of `api-health:check-now` disagree about what a verdict looks like:
 *
 *   renderer/js/onboarding-wizard.js  obwKeyVerdict(res)  →  res.ok === true || res.healthy === true
 *   ipc/model-handlers.js             check-now           →  returns ApiHealthMonitor.checkKey(...) untouched
 *   runtime/sdk/api-health-monitor.js checkKey(...)       →  { keyId, status, latencyMs, error, errorType, errorLabel }
 *                                                          — no `ok`, no `healthy`, ever
 *
 * row 121 (f95cf24a1) correctly stopped a garbage key earning "Key works!" by requiring an EXPLICIT boolean. It
 * did not notice that the producer never sent one, so the same predicate rejects a GOOD key too. Every user who
 * presses Test key is told their key is unverified.
 *
 * WHAT THIS PINS — the CONTRACT BETWEEN THE REAL PIECES, not a copy of any of them:
 *   the real ApiHealthMonitor  (network stubbed at _pingProvider only — the seam every sibling test uses)
 *   the real IPC handler       (registerModelHandlers, called exactly as ipcMain would call it)
 *   the real wizard predicate  (obwKeyVerdict, extracted from the shipped file)
 * Nothing here re-implements a verdict, a classification or a response shape.
 *
 * WHY `ok` AND NOT "accept status === healthy" (the choice left open by the brief):
 *   `status` is the key's STANDING circuit-breaker state, not the outcome of THIS probe. A network failure is
 *   deliberately not counted against the key (2026-09-27), so a key that was healthy before an offline probe still
 *   reports status:"healthy" after a probe that proved nothing. Reading that as a pass would re-open a false green.
 *   `ok` is `result.success` of the probe that was just run — the same evidence the API tab's badge relies on.
 *   row 121 intent is untouched: the wizard still only accepts an explicit boolean, never keyId / model / status.
 *
 * NOT A BYTE/GEOMETRY PIN: this file reads onboarding-wizard.js only to cut `obwKeyVerdict` out and RUN it
 * (it asserts on behaviour, never on bytes, hash, size, length or text geometry), so it does not have to be
 * re-anchored whenever the wizard file changes for an unrelated reason.
 * guard-drift: behaviour-contract onboarding-wizard.js
 *
 * Run:  npx vitest run src/tests/unit/w5089-obw-key-verdict-contract.test.js
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const REPO = path.join(__dirname, "..", "..", "..");
const registerModelHandlers = require(path.join(REPO, "src/ipc/model-handlers.js"));
const { APIHealthMonitor } = require(path.join(REPO, "src/runtime/sdk/api-health-monitor.js"));

const PROVIDER = "openai";
const GOOD_KEY = "sk-unit-good-0000000000000000000000000000";
const GARBAGE_KEY = "sk-unit-garage-000000000000000000000000000";

/* ── the real wizard predicate, pulled out of the shipped renderer file ─────────────────── */
function loadRealObwKeyVerdict() {
  // [re-anchor 2026-12-12, Brian — legacy first-run card removed, Boss directive 14:26]
  // src/renderer/js/onboarding-wizard.js touched in this change: obwRetireLegacyFirstRun() and its 2 call sites removed (nothing left to retire).
  // This test's assertions against it were re-run green in the same change — re-anchored per the guard-drift
  // union rule, no assertion flips.
  const file = fs.readFileSync(path.join(REPO, "src/renderer/js/onboarding-wizard.js"), "utf8");
  const start = file.indexOf("function obwKeyVerdict(");
  if (start < 0) throw new Error("obwKeyVerdict must exist in onboarding-wizard.js");
  const brace = file.indexOf("{", start);
  let depth = 0;
  for (let i = brace; i < file.length; i++) {
    if (file[i] === "{") depth++;
    else if (file[i] === "}" && --depth === 0) return file.slice(start, i + 1);
  }
  throw new Error("unbalanced obwKeyVerdict body");
}
const ctx = vm.createContext({});
vm.runInContext(`${loadRealObwKeyVerdict()}\nthis.obwKeyVerdict = obwKeyVerdict;`, ctx);
const obwKeyVerdict = ctx.obwKeyVerdict;

/* ── harness: the real IPC handler + the real monitor; only the provider ping is stubbed ──── */
function callCheckNow(pingImpl, keyEntry) {
  const handlers = new Map();
  const ipcMain = { handle: (channel, fn) => handlers.set(channel, fn) };
  registerModelHandlers(ipcMain, { chatWithAI: async () => ({ success: true, reply: "ok" }), modelProbe: {} });

  const monitor = new APIHealthMonitor({ dataDir: "" }, { pollIntervalMs: 999_999 });
  monitor.start = () => {}; // never start timers in tests (same as health-network-race.test.js)
  monitor._pingProvider = pingImpl;
  monitor._probeBalance = async () => null;

  const savedRelay = global.chatroomRelay;
  global.chatroomRelay = { healthMonitor: monitor };
  const handler = handlers.get("api-health:check-now");
  const p = handler(null, { keyEntry });
  if (savedRelay === undefined) delete global.chatroomRelay;
  else global.chatroomRelay = savedRelay;
  return p;
}

const pingResult = (r) => async () => r;

describe("A1 — the wizard's Test-key verdict reaches the wizard (real IPC + real monitor + real predicate)", () => {
  it("A good key produces a response the wizard accepts as a pass", async () => {
    const res = await callCheckNow(pingResult({ success: true }), { provider: PROVIDER, key: GOOD_KEY });
    expect(res.status).toBe("healthy");
    expect(res.error).toBeNull();
    expect(obwKeyVerdict(res)).toBe(true);
  });

  it("A garbage key produces a response the wizard rejects", async () => {
    const res = await callCheckNow(pingResult({ success: false, error: "Incorrect API key provided", status: 401 }), {
      provider: PROVIDER,
      key: GARBAGE_KEY,
    });
    expect(res.status).toBe("dead");
    expect(res.errorType).toBe("auth_invalid");
    expect(obwKeyVerdict(res)).toBe(false);
  });

  it("A response that carries only metadata is not a pass", async () => {
    const full = await callCheckNow(pingResult({ success: true }), { provider: PROVIDER, key: GOOD_KEY });
    const { keyId, model } = full;
    expect(keyId).toBeTruthy();
    expect(obwKeyVerdict({ keyId, model: "gpt-4o-mini" })).toBe(false);
  });

  it("The IPC response carries an explicit boolean; it is never inferred from identity fields", async () => {
    const res = await callCheckNow(pingResult({ success: true }), { provider: PROVIDER, key: GOOD_KEY });
    expect(typeof res.ok).toBe("boolean");
    expect(res.ok).toBe(true);
    // The existing fields are still there, unchanged — this PR adds a field, it does not reshape the response.
    for (const f of ["keyId", "status", "latencyMs", "errorType", "errorLabel"]) expect(f in res).toBe(true);
  });

  it("ok is false on a failed probe even though the metadata looks identical", async () => {
    const res = await callCheckNow(pingResult({ success: false, error: "Incorrect API key provided", status: 401 }), {
      provider: PROVIDER,
      key: GARBAGE_KEY,
    });
    expect(res.ok).toBe(false);
    expect(res.keyId).toBeTruthy();
  });

  it("ok is not manufactured: no verdict from identity fields on the renderer side", () => {
    // row 121 contract, restated against the REAL predicate: the wizard must not learn to read keyId/model/status.
    expect(obwKeyVerdict({ keyId: "abc123", model: "deepseek-chat" })).toBe(false);
    expect(obwKeyVerdict({ keyId: "abc123", status: "healthy" })).toBe(false);
    expect(obwKeyVerdict({ status: "healthy" })).toBe(false);
  });
});

describe("A1 — a probe that proved nothing must not earn a pass", () => {
  it("A network failure is ok:false while the key was previously healthy", async () => {
    // The exact false-green this fix must avoid: status stays "healthy" through an offline probe.
    const handlers = new Map();
    const ipcMain = { handle: (channel, fn) => handlers.set(channel, fn) };
    registerModelHandlers(ipcMain, { chatWithAI: async () => ({ success: true, reply: "ok" }), modelProbe: {} });
    const monitor = new APIHealthMonitor({ dataDir: "" }, { pollIntervalMs: 999_999 });
    monitor.start = () => {};
    monitor._probeBalance = async () => null;
    monitor._pingProvider = pingResult({ success: true });
    const savedRelay = global.chatroomRelay;
    global.chatroomRelay = { healthMonitor: monitor };
    const handler = handlers.get("api-health:check-now");
    const keyEntry = { provider: PROVIDER, key: GOOD_KEY };

    const before = await handler(null, { keyEntry });
    expect(before.status).toBe("healthy");

    monitor._pingProvider = async () => {
      throw Object.assign(new Error("fetch failed"), { code: "ENOTFOUND" });
    };
    const after = await handler(null, { keyEntry });

    if (savedRelay === undefined) delete global.chatroomRelay;
    else global.chatroomRelay = savedRelay;

    expect(after.ok).toBe(false);
    expect(after.status).toBe("healthy"); // standing state — NOT evidence that this probe passed
    expect(obwKeyVerdict(after)).toBe(false);
  });

  it("A missing key or provider is not a pass", async () => {
    const res = await callCheckNow(pingResult({ success: true }), { provider: PROVIDER, key: "" });
    expect(res.ok).toBe(false);
    expect(obwKeyVerdict(res)).toBe(false);
  });
});
