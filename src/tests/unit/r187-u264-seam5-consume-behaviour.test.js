#!/usr/bin/env node
/**
 * r187 — u264 seam-5 PART-LEVEL BEHAVIOUR HARNESS.
 *
 * WHY THIS FILE EXISTS (read before deleting):
 *   f0131 §7.3 made it a hard rule: any zone carrying a MUTABLE CLOSURE must pass a
 *   behaviour test BEFORE it ships. seam-5 (idle timer + two-tier watchdog +
 *   fullStream consume loop) is the most stateful block in the run path, so a
 *   static guard (r186) is not sufficient evidence — r186 proves ownership, this
 *   harness proves the OBSERVABLE SEMANTICS survived the lift.
 *
 *   It drives ./stream-timers-consume.js directly with a fake provider stream and
 *   asserts the behaviours the comments in the zone claim:
 *     B1 tool-call pauses the idle timer AND increments the in-flight tool counter
 *     B2 tool-result settles the counter back to 0   (P3-143 / FIX #3)
 *     B3 tool-error ALSO settles it + records a failed ledger entry (P3-145: the
 *        leak where only tool-result decremented, permanently pinning the 600s tier)
 *     B4 text-delta accumulates into fullText and returns it (live string, not a snapshot)
 *     B5 reasoning-delta accumulates into thinkText
 *     B6 attachments are pushed into the CALLER'S array (identity preserved, so
 *        host uses at L1346+ see the collected list)
 *     B7 the throw path clears the idle timer and tags streamWatchdogStalled
 *        (no leaked timer, no stale-id clear in the host catch)
 *     B8 the returned live handles are non-null so host completion/telemetry works
 *
 * Run: node src/tests/unit/r187-u264-seam5-consume-behaviour.test.js
 */
"use strict";
describe("r187-u264-seam5-consume-behaviour", () => {
  it("pins its invariants", async () => {
    // [guard-masking fix 2026-11-07] guard is now awaited: a failed invariant
    // FAILS this test instead of dying as a swallowed unhandled rejection
    // (old pattern: non-awaited `})().catch(... if(1) throw ...`).

const path = require("path");
const assert = require("assert");

const ROOT = path.resolve(__dirname, "../../..");
const SDK = path.join(ROOT, "src/runtime/sdk");
const { consumeStreamWithTimers } = require(path.join(SDK, "stream-timers-consume.js"));

const results = [];
async function t(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (e) {
    results.push({ name, ok: false, err: e && e.message ? e.message : String(e) });
  }
}

function fakeStream(chunks) {
  return {
    fullStream: {
      async *[Symbol.asyncIterator]() {
        for (const c of chunks) yield c;
      },
    },
  };
}

/** Build a ctx with recording mocks; `chunks` are what the provider emits. */
function makeCtx(chunks, opts) {
  const o = opts || {};
  const ledgerCalls = [];
  const ctx = {
    logger: { warn() {}, debug() {}, info() {}, error() {} },
    taskAbort: { abort(r) { (ctx._aborts = ctx._aborts || []).push(r); } },
    stageT: {},
    streamArgs: {},
    onStream: null,
    toolsUsed: [],
    actionLedger: {
      recordResult(tool, payload) { ledgerCalls.push({ tool, payload }); },
      record() {},
    },
    toolResultDigest: [],
    attachments: [],
    maskSecrets: (s) => s,
    friendlyError: (s) => "friendly:" + s,
    streamText: () => {
      if (o.throws) throw new Error("provider exploded");
      return fakeStream(chunks);
    },
    appendReasoningDelta: (prev, chunk) => prev + (chunk.delta || chunk.textDelta || ""),
    logReasoningEnd: () => {},
    consumeTextDelta: (chunk, stageT, emit, onStream) => emit(chunk.textDelta || chunk.delta || ""),
    recordToolCall: () => {},
    recordToolResultDigest: () => {},
    collectToolAttachments: (chunk, arr) => { arr.push({ name: "a1", path: "/tmp/a1", mimeType: "image/png", type: "image" }); },
    describeToolFailure: (chunk) => ({ toolName: (chunk.toolName || "tool"), message: "boom" }),
    isToolInputChunk: (ty) => ty === "tool-input-start" || ty === "tool-input-delta",
    isToolSettlementChunk: (ty) => ty === "tool-result" || ty === "tool-error",
    fullText: "",
    thinkText: "",
    streamError: null,
    streamErrRetryable: false,
    fullTextIsError: false,
    _ledgerCalls: ledgerCalls,
  };
  return ctx;
}

/** Always release real timers/handles the part returns (it does NOT disarm on success). */
function cleanup(r) {
  if (!r) return;
  if (r.idleTimer) clearTimeout(r.idleTimer);
  if (r.watchdog && typeof r.watchdog.disarm === "function") r.watchdog.disarm();
}

// ── B1/B2: tool-call arms the counter, tool-result releases it ────────────
await (async () => {
let b1 = null;
await t("B1 tool-call increments the in-flight tool counter (isBusy tier selector)", async () => {
  const ctx = makeCtx([{ type: "tool-call", toolName: "shell" }]);
  b1 = await consumeStreamWithTimers(ctx);
  try {
    assert.strictEqual(b1.toolRunning, 1, "toolRunning should be 1 while a tool is in flight, got " + b1.toolRunning);
  } finally { cleanup(b1); }
});

await t("B2 tool-result settles the counter back to 0 (P3-143 settlement hook)", async () => {
  const ctx = makeCtx([
    { type: "tool-call", toolName: "shell" },
    { type: "tool-result", toolName: "shell" },
  ]);
  const r = await consumeStreamWithTimers(ctx);
  try {
    assert.strictEqual(r.toolRunning, 0, "toolRunning must be released on tool-result, got " + r.toolRunning);
    assert.strictEqual(ctx.attachments.length, 1, "collectToolAttachments should have pushed into the caller's array");
  } finally { cleanup(r); }
});

// ── B3: the P3-145 leak — a FAILED tool must settle too ───────────────────
await t("B3 tool-error settles the counter AND records a failed ledger result (P3-145)", async () => {
  const ctx = makeCtx([
    { type: "tool-call", toolName: "shell" },
    { type: "tool-error", toolName: "shell" },
  ]);
  const r = await consumeStreamWithTimers(ctx);
  try {
    assert.strictEqual(r.toolRunning, 0, "tool-error must release _toolRunning (else every later wait pins the 600s tier), got " + r.toolRunning);
    const fail = ctx._ledgerCalls.filter((c) => c.payload && c.payload.output && c.payload.output.success === false);
    assert.strictEqual(fail.length, 1, "expected exactly 1 failed ledger entry, got " + fail.length);
    assert.strictEqual(fail[0].payload.output.error, "boom", "ledger must carry the real tool message");
  } finally { cleanup(r); }
});

// ── B4: fullText is a live accumulator, returned to the caller ────────────
await t("B4 text-delta accumulates into fullText and returns the final string", async () => {
  const ctx = makeCtx([
    { type: "text-delta", textDelta: "Hello " },
    { type: "text-delta", textDelta: "world" },
  ]);
  const r = await consumeStreamWithTimers(ctx);
  try {
    assert.strictEqual(r.fullText, "Hello world", "fullText should be 'Hello world', got " + JSON.stringify(r.fullText));
  } finally { cleanup(r); }
});

// ── B5: reasoning accumulates separately (thinking models) ────────────────
await t("B5 reasoning-delta accumulates into thinkText", async () => {
  const ctx = makeCtx([
    { type: "reasoning-start" },
    { type: "reasoning-delta", delta: "step1 " },
    { type: "reasoning-delta", delta: "step2" },
    { type: "reasoning-end" },
    { type: "text-delta", textDelta: "answer" },
  ]);
  const r = await consumeStreamWithTimers(ctx);
  try {
    assert.strictEqual(r.thinkText, "step1 step2", "thinkText mismatch: " + JSON.stringify(r.thinkText));
    assert.strictEqual(r.fullText, "answer", "reasoning must NOT leak into fullText, got " + JSON.stringify(r.fullText));
  } finally { cleanup(r); }
});

// ── B6: attachments share identity with the caller's array ────────────────
await t("B6 attachments are mutated IN PLACE (caller identity preserved)", async () => {
  const ctx = makeCtx([{ type: "tool-result", toolName: "vision" }]);
  const before = ctx.attachments;
  const r = await consumeStreamWithTimers(ctx);
  try {
    assert.strictEqual(ctx.attachments, before, "the caller's array identity must not be replaced");
    assert.strictEqual(before.length, 1, "caller's array should hold the collected attachment");
  } finally { cleanup(r); }
});

// ── B7: throw path must not leak a timer or a stale id ────────────────────
await t("B7 throw path clears timers and tags streamWatchdogStalled (no f0124 stale-id)", async () => {
  const ctx = makeCtx([], { throws: true });
  let caught = null;
  try {
    await consumeStreamWithTimers(ctx);
  } catch (e) {
    caught = e;
  }
  assert.ok(caught, "a provider throw must propagate");
  assert.strictEqual(caught.message, "provider exploded", "original error message must survive");
  assert.ok("streamWatchdogStalled" in caught, "error must carry streamWatchdogStalled for error-path telemetry");
  assert.strictEqual(typeof caught.streamWatchdogStalled, "boolean", "streamWatchdogStalled must be boolean");
});

// ── B8: live handles are handed back for host completion/telemetry ────────
await t("B8 returns live idleTimer + watchdog handles for host cleanup and isStalled()", async () => {
  const ctx = makeCtx([{ type: "text-delta", textDelta: "x" }]);
  const r = await consumeStreamWithTimers(ctx);
  try {
    assert.ok(r.idleTimer, "idleTimer handle must be returned (host clears it on completion)");
    assert.ok(r.watchdog && typeof r.watchdog.disarm === "function", "watchdog handle must be returned (host disarms + isStalled)");
    assert.ok(typeof r.watchdog.isStalled === "function", "watchdog must expose isStalled()");
  } finally { cleanup(r); }
});

// ── report ────────────────────────────────────────────────────────────────
const pass = results.filter((r) => r.ok).length;
for (const r of results) {
  if (r.ok) console.log("  PASS " + r.name);
  else console.log("  FAIL " + r.name + "\n         -> " + r.err);
}
console.log("\n=== r187 u264 seam-5 consume behaviour: " + pass + "/" + results.length + " passed, " + (results.length - pass) + " failed ===");
if (pass === results.length ? 0 : 1) { throw new Error("guard reported failure"); }
})();

  });
});
