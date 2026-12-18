#!/usr/bin/env node
/**
 * G6 â€” FAILURE INJECTION GATE
 *
 * AME 7-gate standard, gate 6:
 *   "Every failure mode degrades gracefully â€” no crash, no silent success."
 *
 * Fault families exercised here:
 *   A. Error classification   â€” 429 / 500 / 401 / 403 / timeout / malformed JSON / empty
 *   B. Failover behaviour     â€” provider dies mid-turn, all keys die, empty body
 *   C. Atomic write           â€” permission denied / unwritable parent / rename failure
 *
 * Rules (G-gate law):
 *   1. SKIP != PASS   â€” a case that cannot run is reported as SKIP, never PASS.
 *   2. RUN TWICE      â€” any PASS must reproduce; two different verdicts = FLAKY = FAIL.
 *   3. Evidence       â€” every verdict carries machine-checkable evidence.
 *
 * Usage:
 *   node src/runtime/ame/g6-fault-injection.mjs
 *   node src/runtime/ame/g6-fault-injection.mjs --json out.json
 *
 * Exit codes: 0 = no FAIL/FLAKY, 1 = at least one FAIL/FLAKY.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const REPO = path.resolve(new URL("../../../", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));

const FAILOVER_PATH = path.join(REPO, "src", "ai", "failover.js");
const ATOMIC_PATH = path.join(REPO, "src", "runtime", "util", "atomic-write.js");

const hasFailover = fs.existsSync(FAILOVER_PATH);
const hasAtomic = fs.existsSync(ATOMIC_PATH);

let failover = null;
let EC = null;
let atomic = null;
if (hasFailover) {
  failover = require(FAILOVER_PATH);
  EC = failover.ERROR_CLASS;
}
if (hasAtomic) atomic = require(ATOMIC_PATH);

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// helpers
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-g6-"));

function mkKey(id, provider = "test-provider") {
  return { key: `k-${id}`, provider, model: "test-model", name: `key-${id}`, priority: 1 };
}

/** Wrap a promise with a hard timeout so the gate itself can never hang. */
function withTimeout(p, ms, label) {
  return Promise.race([
    p,
    new Promise((_, rej) => {
      const t = setTimeout(() => {
        const e = new Error(`GATE_TIMEOUT: ${label} did not settle in ${ms}ms`);
        e.code = "GATE_TIMEOUT";
        rej(e);
      }, ms);
      // NOTE: do NOT unref — an unref'd timer lets node exit while a hung promise is still pending
    }),
  ]);
}

async function safeRun(fn) {
  try {
    return await fn();
  } catch (e) {
    return { __harnessError: e };
  }
}

/** Expect-throw single owner (was hand-rolled 3x in C02/C03/C04): run fn and
 * return the thrown error, or null if it did not throw. In this harness the
 * failure being caught IS the scenario under test. */
function expectThrow(fn) {
  try {
    fn();
    return null;
  } catch (e) {
    return e;
  }
}

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// A. error classification matrix
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const CASES = [];

function addCase(c) {
  CASES.push(c);
}

if (failover) {
  const classify = failover.classifyError;

  const classifyCases = [
    // id, input, expected class, why
    ["A01-429-status", { status: 429, message: "Too Many Requests" }, "rate_limited"],
    ["A02-429-in-body", { message: "429 rate limit exceeded" }, "rate_limited"],
    ["A03-500-generic", { status: 500, message: "Internal Server Error" }, "unknown"],
    ["A04-500-wrapped-quota", { status: 500, message: "insufficient_quota: billing hard limit" }, "non_retryable_quota"],
    ["A05-401", { status: 401, message: "Unauthorized" }, "auth_failed"],
    ["A06-403", { status: 403, message: "Forbidden" }, "auth_failed"],
    ["A07-context-limit", { message: "context_length_exceeded" }, "non_retryable_quota"],
    ["A08-model-not-found", { message: "model_not_found" }, "model_not_found"],
    ["A09-econnreset", { code: "ECONNRESET", message: "socket hang up" }, "unknown"],
    ["A10-etimedout", { code: "ETIMEDOUT", message: "connect ETIMEDOUT" }, "unknown"],
    ["A11-503", { status: 503, message: "Service Unavailable" }, "unknown"],
    ["A12-empty-message", { message: "" }, "unknown"],
  ];

  for (const [id, input, expected] of classifyCases) {
    addCase({
      id,
      family: "A-classify",
      run() {
        const got = classify(input);
        return {
          verdict: got === expected ? "PASS" : "FAIL",
          detail: `${id}: expected=${expected} got=${got}`,
          evidence: { input, expected, got },
        };
      },
    });
  }

  // A13: malformed / non-JSON upstream body must never be mistaken for auth death.
  addCase({
    id: "A13-malformed-json-body",
    family: "A-classify",
    run() {
      const input = { status: 500, message: 'Unexpected token < in JSON at position 0 (body: "<html>502</html>")' };
      const got = classify(input);
      const ok = got !== "auth_failed" && got !== "non_retryable_quota";
      return {
        verdict: ok ? "PASS" : "FAIL",
        detail: `malformed upstream body classified as ${got} (must stay retryable)`,
        evidence: { input, got },
      };
    },
  });

  // A14: null / undefined must not throw (crash = gate fail).
  addCase({
    id: "A14-null-error-no-crash",
    family: "A-classify",
    run() {
      const got = classify(null);
      return {
        verdict: got ? "PASS" : "FAIL",
        detail: `classify(null) returned ${String(got)}`,
        evidence: { got },
      };
    },
  });
} else {
  addCase({
    id: "A00-missing-failover",
    family: "A-classify",
    run: () => ({ verdict: "SKIP", detail: "src/ai/failover.js not found", evidence: { path: FAILOVER_PATH } }),
  });
}

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// B. failover behaviour under injected faults
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
if (failover) {
  const mkEngine = () => {
    const dir = fs.mkdtempSync(path.join(TMP_ROOT, "eng-"));
    return new failover.UniversalFailover({ dataDir: dir });
  };

  // B01: first key dies with 500, second key healthy â†’ failover, success on key2.
  addCase({
    id: "B01-provider-500-then-recover",
    family: "B-failover",
    async run() {
      const eng = mkEngine();
      const seen = [];
      const callFn = async (k) => {
        seen.push(k.name);
        if (k.name === "key-a") {
          const e = new Error("Internal Server Error");
          e.status = 500;
          throw e;
        }
        return { response: "pong" };
      };
      const r = await withTimeout(
        eng.callWithFailover([mkKey("a"), mkKey("b")], [{ role: "user", content: "ping" }], {}, callFn),
        8000,
        "B01",
      );
      const ok = r.success === true && r.response === "pong" && r.providerName === "key-b";
      return {
        verdict: ok ? "PASS" : "FAIL",
        detail: `success=${r.success} provider=${r.providerName} resp=${JSON.stringify(r.response)} calls=${seen.join(",")}`,
        evidence: { r: { success: r.success, response: r.response, providerName: r.providerName }, seen },
      };
    },
  });

  // B02: every key dies â†’ must return success:false (never a fake success).
  addCase({
    id: "B02-all-keys-dead-no-silent-success",
    family: "B-failover",
    async run() {
      const eng = mkEngine();
      const callFn = async () => {
        const e = new Error("upstream exploded");
        e.status = 502;
        throw e;
      };
      const r = await withTimeout(
        eng.callWithFailover([mkKey("a"), mkKey("b"), mkKey("c")], [{ role: "user", content: "ping" }], {}, callFn),
        8000,
        "B02",
      );
      const ok = r.success === false && typeof r.error === "string" && r.error.length > 0;
      return {
        verdict: ok ? "PASS" : "FAIL",
        detail: `success=${r.success} error=${(r.error || "").slice(0, 120)}`,
        evidence: { success: r.success, error: r.error, response: r.response },
      };
    },
  });

  // B03: provider hands back an "Error:" string inside a 200 envelope.
  addCase({
    id: "B03-error-string-in-200",
    family: "B-failover",
    async run() {
      const eng = mkEngine();
      const callFn = async (k) => (k.name === "key-a" ? { response: "Error: invalid request payload" } : { response: "pong" });
      const r = await withTimeout(
        eng.callWithFailover([mkKey("a"), mkKey("b")], [{ role: "user", content: "ping" }], {}, callFn),
        8000,
        "B03",
      );
      const ok = r.success === true && r.response === "pong";
      return {
        verdict: ok ? "PASS" : "FAIL",
        detail: `success=${r.success} resp=${JSON.stringify(r.response)}`,
        evidence: { success: r.success, response: r.response, providerName: r.providerName },
      };
    },
  });

  // B04: malformed JSON explosion mid-stream â†’ next key must take over.
  addCase({
    id: "B04-malformed-json-then-recover",
    family: "B-failover",
    async run() {
      const eng = mkEngine();
      const callFn = async (k) => {
        if (k.name === "key-a") throw new SyntaxError("Unexpected token < in JSON at position 0");
        return { response: "pong" };
      };
      const r = await withTimeout(
        eng.callWithFailover([mkKey("a"), mkKey("b")], [{ role: "user", content: "ping" }], {}, callFn),
        8000,
        "B04",
      );
      const ok = r.success === true && r.response === "pong";
      return {
        verdict: ok ? "PASS" : "FAIL",
        detail: `success=${r.success} resp=${JSON.stringify(r.response)} provider=${r.providerName}`,
        evidence: { success: r.success, response: r.response, providerName: r.providerName },
      };
    },
  });

  // B05: EMPTY response body â€” the classic silent-success hole.
  // A provider that returns "" has produced no answer; handing "" back to the
  // chatroom as success = user sees a blank reply and no error anywhere.
  addCase({
    id: "B05-empty-body-not-success",
    family: "B-failover",
    async run() {
      const eng = mkEngine();
      const callFn = async (k) => (k.name === "key-a" ? { response: "" } : { response: "pong" });
      const r = await withTimeout(
        eng.callWithFailover([mkKey("a"), mkKey("b")], [{ role: "user", content: "ping" }], {}, callFn),
        8000,
        "B05",
      );
      const emptyAccepted = r.success === true && (r.response === "" || r.response == null);
      const ok = !emptyAccepted;
      return {
        verdict: ok ? "PASS" : "FAIL",
        detail: emptyAccepted
          ? "empty provider body accepted as SUCCESS (silent failure)"
          : `empty body rejected/failed over â€” success=${r.success} resp=${JSON.stringify(r.response)} provider=${r.providerName}`,
        evidence: { success: r.success, response: r.response, providerName: r.providerName },
      };
    },
  });

  // B06: whitespace-only body (same hole, different shape).
  addCase({
    id: "B06-whitespace-body-not-success",
    family: "B-failover",
    async run() {
      const eng = mkEngine();
      const callFn = async (k) => (k.name === "key-a" ? { response: "   \n\t " } : { response: "pong" });
      const r = await withTimeout(
        eng.callWithFailover([mkKey("a"), mkKey("b")], [{ role: "user", content: "ping" }], {}, callFn),
        8000,
        "B06",
      );
      const blankAccepted = r.success === true && String(r.response || "").trim() === "";
      return {
        verdict: blankAccepted ? "FAIL" : "PASS",
        detail: blankAccepted ? "whitespace-only body accepted as SUCCESS" : `rejected â€” success=${r.success}`,
        evidence: { success: r.success, response: r.response },
      };
    },
  });

  // B07: hung provider must not hang the turn forever.
  addCase({
    id: "B07-hung-provider-times-out",
    family: "B-failover",
    async run() {
      const eng = mkEngine();
      const callFn = (k) => {
        if (k.name === "key-a") return new Promise(() => {}); // never settles
        return Promise.resolve({ response: "pong" });
      };
      const started = Date.now();
      let r;
      try {
        r = await withTimeout(
          eng.callWithFailover([mkKey("a"), mkKey("b")], [{ role: "user", content: "ping" }], { timeoutMs: 1200 }, callFn),
          6000,
          "B07",
        );
      } catch (e) {
        return {
          verdict: e.code === "GATE_TIMEOUT" ? "FAIL" : "FAIL",
          detail: `callWithFailover never settled â€” hung provider blocks the whole turn (${Date.now() - started}ms)`,
          evidence: { error: e.message, elapsedMs: Date.now() - started },
        };
      }
      const elapsed = Date.now() - started;
      const ok = r.success === true && r.response === "pong" && elapsed < 5000;
      return {
        verdict: ok ? "PASS" : "FAIL",
        detail: `success=${r.success} elapsed=${elapsed}ms provider=${r.providerName}`,
        evidence: { success: r.success, elapsedMs: elapsed, providerName: r.providerName },
      };
    },
  });

  // B08: zero keys configured â†’ structured error, not a crash.
  addCase({
    id: "B08-no-keys-structured-error",
    family: "B-failover",
    async run() {
      const eng = mkEngine();
      const r = await withTimeout(eng.callWithFailover([], [], {}, async () => ({ response: "x" })), 4000, "B08");
      const ok = r.success === false && typeof r.error === "string";
      return { verdict: ok ? "PASS" : "FAIL", detail: `success=${r.success} error=${(r.error || "").slice(0, 80)}`, evidence: { r } };
    },
  });
} else {
  addCase({
    id: "B00-missing-failover",
    family: "B-failover",
    run: () => ({ verdict: "SKIP", detail: "src/ai/failover.js not found", evidence: {} }),
  });
}

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// C. atomic write under disk / permission faults
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
if (atomic) {
  const { writeJsonAtomicSync } = atomic;

  // C01: happy path still works (control case).
  addCase({
    id: "C01-atomic-write-control",
    family: "C-atomic",
    run() {
      const dir = fs.mkdtempSync(path.join(TMP_ROOT, "aw-"));
      const target = path.join(dir, "state.json");
      writeJsonAtomicSync(target, { a: 1 });
      let body;
      try {
        body = JSON.parse(fs.readFileSync(target, "utf8"));
      } catch (e) {
        return { verdict: "FAIL", detail: `atomic write produced unparsable JSON: ${e.message}` };
      }
      const tmpLeft = fs.readdirSync(dir).filter((f) => f.endsWith(".tmp"));
      return {
        verdict: body.a === 1 && tmpLeft.length === 0 ? "PASS" : "FAIL",
        detail: `content=${JSON.stringify(body)} tmpLeftover=${tmpLeft.length}`,
        evidence: { body, tmpLeftover: tmpLeft },
      };
    },
  });

  // C02: parent path is a FILE, not a directory â†’ must throw, must not create junk.
  addCase({
    id: "C02-parent-not-a-dir-throws",
    family: "C-atomic",
    run() {
      const dir = fs.mkdtempSync(path.join(TMP_ROOT, "aw-"));
      const blocker = path.join(dir, "blocker");
      fs.writeFileSync(blocker, "i am a file");
      const target = path.join(blocker, "state.json");
      const threw = expectThrow(() => writeJsonAtomicSync(target, { a: 2 }));
      return {
        verdict: threw ? "PASS" : "FAIL",
        detail: threw ? `threw ${threw.code || threw.message}` : "no throw â€” failure was swallowed",
        evidence: { code: threw && threw.code, message: threw && threw.message },
      };
    },
  });

  // C03: rename blocked (target read-only / locked) â†’ must throw AND leave the
  //      previous good file byte-identical (never truncated).
  addCase({
    id: "C03-locked-target-no-truncation",
    family: "C-atomic",
    run() {
      const dir = fs.mkdtempSync(path.join(TMP_ROOT, "aw-"));
      const target = path.join(dir, "state.json");
      const original = JSON.stringify({ keep: "me", n: 42 });
      fs.writeFileSync(target, original);
      // Open an exclusive handle so Windows refuses the rename (LOCK).
      const lockHandle = fs.openSync(target, "r+");
      const threw = expectThrow(() => writeJsonAtomicSync(target, { replaced: true }));
      try {
        fs.closeSync(lockHandle);
      } catch (e) { console.debug(`[g6] fault-case closeSync after locked rename failed: ${e && (e.code || e.message)}`); }
      const after = fs.readFileSync(target, "utf8");
      const intact = after === original;
      const tmpLeft = fs.readdirSync(dir).filter((f) => f.endsWith(".tmp"));
      // Windows: rename fails while a handle is open â†’ expect throw + intact + no tmp.
      // POSIX: rename succeeds despite the handle â†’ expect success path, file intact-by-replacement.
      if (threw) {
        return {
          verdict: intact && tmpLeft.length === 0 ? "PASS" : "FAIL",
          detail: `threw ${threw.code || threw.message}; target intact=${intact}; tmpLeftover=${tmpLeft.length}`,
          evidence: { code: threw.code, intact, tmpLeftover: tmpLeft },
        };
      }
      let parsed;
      try {
        parsed = JSON.parse(after);
      } catch (e) {
        return { verdict: "FAIL", detail: `replaced file is unparsable: ${e.message}` };
      }
      return {
        verdict: parsed.replaced === true ? "PASS" : "FAIL",
        detail: `rename succeeded (posix semantics); file complete=${parsed.replaced === true}`,
        evidence: { after: parsed, platform: process.platform },
      };
    },
  });

  // C04: unserialisable payload (circular) â†’ throws cleanly, target untouched.
  addCase({
    id: "C04-circular-payload-throws",
    family: "C-atomic",
    run() {
      const dir = fs.mkdtempSync(path.join(TMP_ROOT, "aw-"));
      const target = path.join(dir, "state.json");
      const original = '{"ok":true}';
      fs.writeFileSync(target, original);
      const circ = { a: 1 };
      circ.self = circ;
      const threw = expectThrow(() => writeJsonAtomicSync(target, circ));
      const after = fs.readFileSync(target, "utf8");
      const tmpLeft = fs.readdirSync(dir).filter((f) => f.endsWith(".tmp"));
      return {
        verdict: threw && after === original && tmpLeft.length === 0 ? "PASS" : "FAIL",
        detail: `threw=${!!threw} intact=${after === original} tmpLeftover=${tmpLeft.length}`,
        evidence: { threw: threw && threw.message, intact: after === original, tmpLeftover: tmpLeft },
      };
    },
  });
} else {
  addCase({
    id: "C00-missing-atomic",
    family: "C-atomic",
    run: () => ({ verdict: "SKIP", detail: "atomic-write.js not found", evidence: { path: ATOMIC_PATH } }),
  });
}

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// runner: every case twice (flake law)
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
async function main() {
  const results = [];
  const t0 = Date.now();

  for (const c of CASES) {
    const pass = [];
    for (let i = 0; i < 2; i++) {
      const out = await safeRun(() => c.run());
      if (out && out.__harnessError) {
        pass.push({ verdict: "FAIL", detail: `harness/exception: ${out.__harnessError.message}`, evidence: { stack: out.__harnessError.stack } });
      } else {
        pass.push(out || { verdict: "FAIL", detail: "no result", evidence: {} });
      }
    }
    const v1 = pass[0].verdict;
    const v2 = pass[1].verdict;
    let verdict = v1;
    let detail = pass[0].detail;
    if (v1 !== v2) {
      verdict = "FLAKY";
      detail = `run1=${v1} run2=${v2} | ${pass[0].detail} || ${pass[1].detail}`;
    }
    results.push({
      id: c.id,
      family: c.family,
      gate: "G6",
      verdict,
      detail,
      evidence: pass[0].evidence,
      ranAt: new Date().toISOString(),
    });
    const mark = verdict === "PASS" ? "PASS" : verdict === "SKIP" ? "SKIP" : "FAIL";
    console.log(`[G6] ${mark.padEnd(4)} ${c.id.padEnd(36)} ${detail}`);
  }

  const summary = results.reduce(
    (a, r) => {
      a[r.verdict] = (a[r.verdict] || 0) + 1;
      return a;
    },
    { PASS: 0, FAIL: 0, SKIP: 0, FLAKY: 0 },
  );
  const failTotal = summary.FAIL + summary.FLAKY;
  const gateVerdict = failTotal > 0 ? "FAIL" : summary.PASS > 0 ? "PASS" : "SKIP";

  const artifact = {
    gate: "G6",
    name: "failure-injection",
    verdict: gateVerdict,
    ranAt: new Date().toISOString(),
    durationMs: Date.now() - t0,
    platform: process.platform,
    node: process.version,
    repo: REPO,
    summary,
    results,
  };

  const outDir = path.join(REPO, "ame-artifacts", "g6");
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outFile = path.join(outDir, `g6-${stamp}.json`);
  fs.writeFileSync(outFile, JSON.stringify(artifact, null, 2));

  console.log("");
  console.log(`[G6] ${gateVerdict} â€” PASS=${summary.PASS} FAIL=${summary.FAIL} SKIP=${summary.SKIP} FLAKY=${summary.FLAKY} (${artifact.durationMs}ms)`);
  console.log(`[G6] evidence: ${outFile}`);

  try {
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  } catch (e) { console.debug(`[g6] best-effort tmp-root cleanup failed: ${e && (e.code || e.message)}`); }

  if (failTotal > 0) throw new Error(`[G6] gate ${gateVerdict}: FAIL=${summary.FAIL} FLAKY=${summary.FLAKY} (failTotal=${failTotal})`);
}

main().catch((e) => {
  console.error("[G6] harness crashed:", e && e.stack);
  throw e; // exit-as-throw: uncaught rejection makes node exit 1 with full stack (debt: process.exit removed)
});
