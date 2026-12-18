/**
 * p3-145-tool-settlement.test.js — [P3-145 2026-11-01]
 *
 * THE BUG (measured, not inferred): AI SDK v6 settles a tool call with one of
 * three chunk types, and agent.js's fullStream switch matched exactly ONE of
 * them. `tool-result` decremented `_toolRunning`; `tool-error` and
 * `tool-output-denied` had no case at all.
 *
 * `_toolRunning` is what promotes the no-progress watchdog from its 240 s
 * "waiting on model" tier to its 600 s "tool running" tier, and `tool-call`
 * clears the 300 s stream-idle timer outright. So after the first failed tool the
 * counter never returned to 0 and the idle timer was never re-armed: a wedged
 * provider — the exact case the #960 idle tier exists for — hung the turn for
 * 10 minutes instead of 4, with no 300 s guard in between.
 *
 * Two independent real paths reach `tool-error` (both driven through
 * `ai@6.0.141` + MockLanguageModelV3 in this file):
 *   1. a tool whose `execute()` throws,
 *   2. a model that calls a tool which does not exist (NoSuchToolError).
 * In both, ZERO `tool-result` parts are emitted — so the leak is the default
 * outcome of any failed call, not a rare edge.
 *
 * THE FIX: `isToolSettlementChunk()` (tool-settlement.js) + one hook before the
 * switch that releases the counter and re-arms both timers for every settlement
 * type, plus a named `tool-error` case (log + ledger ❌ + digest) so a failed
 * tool stops being mute, plus the v6 `finish-step` label (the old `step-finish`
 * label matched nothing — dead branch).
 *
 * HONEST SCOPE: this proves the state leak and that the fix closes it. It does
 * NOT claim how many fleet rows were caused by it — `tool-error` was never
 * logged, which is precisely why the hole survived this long.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { streamText, tool, jsonSchema } from "ai";
import { MockLanguageModelV3 } from "ai/test";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../../..");
const AGENT_SRC = path.join(ROOT, "src/runtime/sdk/agent-run-inner.js");
const { isToolSettlementChunk, describeToolFailure, SETTLEMENT_CHUNK_TYPES } = require(
  path.join(ROOT, "src/runtime/sdk/tool-settlement"),
);
const { createProgressWatchdog } = require(path.join(ROOT, "src/runtime/sdk/progress-watchdog"));

// [2026-11-04] The u264 split moved the fullStream loop + the settlement hook out of
// agent-run-inner.js into stream-timers-consume.js. These are wiring-in-SOURCE
// assertions, so read BOTH: the island is where that wiring lives now, and reading the
// host alone pins a shape that no longer exists anywhere (7 permanently-red pins).
// [#960-d re-anchor 2026-12-09] stream-timers-consume.js +13L — the stall watchdog
// abort now names its tier (no_progress_watchdog_busy when a tool is in flight).
// One new `_stallPhase` const is hoisted into the loop scope; nothing is renamed
// or removed. Anchors below re-verified green in the same change per C771 刀3; no flips.
const agentSrc =
  fs.readFileSync(AGENT_SRC, "utf8") +
  "\n" +
  // [RE-ANCHOR 2026-12-12 David — hang fix D (provider-request heartbeat)] p3-145-tool-settlement.test.js
  // reads src/runtime/sdk/stream-timers-consume.js to assert BEHAVIOUR and text contracts, not to pin its bytes or geometry.
  // Fix D adds a per-request ticket in resilient-fetch, a run-scoped provider-event subscription in
  // stream-timers-consume, and routes two OpenAI factories / the compat branch through resilient-fetch.
  // It changes no line these contracts read; this guard was re-run green on the D tree (26/26 owning tests).
  // guard-drift: behaviour-contract src/runtime/sdk/stream-timers-consume.js
  fs.readFileSync(path.join(ROOT, "src/runtime/sdk/stream-timers-consume.js"), "utf8") +
  "\n" +
  // [RE-ANCHOR 2026-12-16 Charles — #5188 empty-response live paint] p3-145-tool-settlement.test.js
  // reads src/runtime/sdk/run-inner-stream-success.js to assert BEHAVIOUR and text contracts, not to pin its
  // bytes or geometry. #5188 adds 15L AFTER buildEmptyResponseFallback (measure tools-but-no-text, flag the
  // fallback as a failure narration, push it through onStream). It changes no line these contracts read —
  // the tool-settlement wiring lives in the consume island and is untouched; this guard was re-run green
  // in the same change (23 files / 182 tests). guard-drift: behaviour-contract run-inner-stream-success.js
  fs.readFileSync(path.join(ROOT, "src/runtime/sdk/run-inner-stream-success.js"), "utf8");

// ── helpers ───────────────────────────────────────────────────────────────────

/** One-shot mock model that calls `toolName` with `input` and finishes. */
function mockToolCall(toolName, input) {
  return new MockLanguageModelV3({
    doStream: async () => ({
      stream: new ReadableStream({
        start(c) {
          c.enqueue({ type: "stream-start", warnings: [] });
          c.enqueue({ type: "tool-input-start", id: "c1", toolName });
          c.enqueue({ type: "tool-input-delta", id: "c1", delta: input });
          c.enqueue({ type: "tool-input-end", id: "c1" });
          c.enqueue({ type: "tool-call", toolCallId: "c1", toolName, input });
          c.enqueue({
            type: "finish",
            finishReason: "tool-calls",
            usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          });
          c.close();
        },
      }),
    }),
  });
}

/** Drain a streamText run and return the ordered chunk types. */
async function collectChunkTypes(model, tools) {
  const types = [];
  const chunks = [];
  const r = streamText({ model, prompt: "x", tools });
  for await (const ch of r.fullStream) {
    types.push(ch.type);
    chunks.push(ch);
  }
  return { types, chunks };
}

const okTool = {
  ok_tool: tool({
    description: "returns fine",
    inputSchema: jsonSchema({ type: "object", properties: {} }),
    execute: async () => "fine",
  }),
};

// ── 1. the type guard ────────────────────────────────────────────────────────

describe("P3-145 isToolSettlementChunk", () => {
  it("recognises all three AI SDK v6 tool-settlement chunk types", () => {
    expect(isToolSettlementChunk("tool-result")).toBe(true);
    expect(isToolSettlementChunk("tool-error")).toBe(true);
    expect(isToolSettlementChunk("tool-output-denied")).toBe(true);
    expect(SETTLEMENT_CHUNK_TYPES.slice().sort()).toEqual(["tool-error", "tool-output-denied", "tool-result"]);
  });

  it("does NOT claim chunk types that keep their own case", () => {
    for (const other of [
      "reasoning-start",
      "reasoning-delta",
      "reasoning-end",
      "text-delta",
      "text-start",
      "text-end",
      "tool-call",
      "tool-input-start",
      "tool-input-delta",
      "tool-input-end",
      "finish-step",
      "step-finish",
      "start-step",
      "error",
      "abort",
      "finish",
    ]) {
      expect(isToolSettlementChunk(other)).toBe(false);
    }
  });

  it("is defensive about junk without throwing", () => {
    for (const junk of [null, undefined, "", "tool-", "TOOL-ERROR", 42, {}, [], true, NaN]) {
      expect(isToolSettlementChunk(junk)).toBe(false);
    }
    // exact names only — a prefix or suffix must not match
    expect(isToolSettlementChunk("tool-error-extra")).toBe(false);
    expect(isToolSettlementChunk("xtool-error")).toBe(false);
  });
});

// ── 2. describeToolFailure: every error shape the SDK actually emits ──────────

describe("P3-145 describeToolFailure", () => {
  it("reads an Error thrown by execute()", () => {
    const d = describeToolFailure({ toolName: "shell_exec", error: new Error("kaboom from execute") });
    expect(d.toolName).toBe("shell_exec");
    expect(d.message).toBe("kaboom from execute");
    expect(d.errorName).toBe("Error");
    expect(d.truncated).toBe(false);
  });

  it("reads the bare STRING the SDK puts on NoSuchToolError chunks", () => {
    // measured: for an unavailable tool `chunk.error` is the message string,
    // not an Error object — a `.message`-only reader would print "undefined".
    const d = describeToolFailure({ toolName: "nope", error: "Model tried to call unavailable tool 'nope'" });
    expect(d.message).toContain("unavailable tool 'nope'");
    expect(d.errorName).toBe("string");
  });

  it("survives a circular error object (must never throw inside the stream loop)", () => {
    const circ = {};
    circ.self = circ;
    const d = describeToolFailure({ toolName: "c", error: circ });
    expect(d.toolName).toBe("c");
    expect(d.message.length).toBeGreaterThan(0);
    expect(d.message).not.toBe("(the runtime reported no message)");
  });

  it("never returns an empty message and always names something", () => {
    for (const chunk of [undefined, null, {}, { error: null }, { error: "" }, { toolName: "" }]) {
      const d = describeToolFailure(chunk);
      expect(typeof d.toolName).toBe("string");
      expect(d.toolName.length).toBeGreaterThan(0);
      expect(d.message).toBe("(the runtime reported no message)");
    }
  });

  it("collapses newlines and truncates a multi-KB error to one log line", () => {
    const d = describeToolFailure({ toolName: "big", error: new Error("a\nb\n\nc".padEnd(5000, "x")) });
    expect(d.message).not.toContain("\n");
    expect(d.truncated).toBe(true);
    expect(d.message.length).toBeLessThanOrEqual(201);
    expect(d.message.endsWith("…")).toBe(true);
  });
});

// ── 3. the measurement that justifies the fix (real SDK, real version) ───────

describe("P3-145 measured: a failed tool emits tool-error and NEVER tool-result", () => {
  it("ai is v6, the version whose settlement union has three members", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "node_modules/ai/package.json"), "utf8"));
    expect(pkg.version.split(".")[0]).toBe("6");
  });

  it("execute() that throws ⇒ tool-error, no tool-result", async () => {
    const tools = {
      boom: tool({
        description: "throws",
        inputSchema: jsonSchema({ type: "object", properties: {} }),
        execute: async () => {
          throw new Error("kaboom from execute");
        },
      }),
    };
    const { types, chunks } = await collectChunkTypes(mockToolCall("boom", "{}"), tools);
    expect(types).toContain("tool-error");
    expect(types).not.toContain("tool-result");
    const err = chunks.find((c) => c.type === "tool-error");
    expect(describeToolFailure(err).message).toBe("kaboom from execute");
    expect(isToolSettlementChunk(err.type)).toBe(true);
  });

  it("a call to an unavailable tool ⇒ tool-error, no tool-result", async () => {
    const { types, chunks } = await collectChunkTypes(mockToolCall("does_not_exist", "{}"), okTool);
    expect(types).toContain("tool-error");
    expect(types).not.toContain("tool-result");
    const err = chunks.find((c) => c.type === "tool-error");
    expect(err.toolName).toBe("does_not_exist");
    expect(describeToolFailure(err).message).toMatch(/unavailable tool/i);
  });

  it("a healthy call still settles as tool-result (the fix must not re-route it)", async () => {
    const { types } = await collectChunkTypes(mockToolCall("ok_tool", "{}"), okTool);
    expect(types).toContain("tool-result");
    expect(types).not.toContain("tool-error");
  });

  it("the real v6 step boundary is `finish-step` — `step-finish` is never emitted", async () => {
    const { types } = await collectChunkTypes(mockToolCall("ok_tool", "{}"), okTool);
    expect(types).toContain("finish-step");
    expect(types).not.toContain("step-finish");
  });
});

// ── 4. the state leak, replayed against the REAL watchdog ────────────────────

/**
 * Replays the measured chunk sequence through the same bookkeeping agent.js
 * does, so the difference between "decrement on tool-result only" (before) and
 * "decrement on settlement" (after) is measured on the real watchdog, not
 * asserted from prose.
 */
function replayThroughWatchdog({ settleOnError, silentSecondsAfterFailure, toolSettles = true }) {
  vi.useFakeTimers();
  const trips = [];
  let toolRunning = 0;
  const start = Date.now();
  const wd = createProgressWatchdog({
    noProgressMs: 600000,
    idleNoProgressMs: 240000,
    intervalMs: 15000,
    isBusy: () => toolRunning > 0, // the real wiring in agent-run-inner.js (u209 split)
    logger: { warn() {} },
    onStall: () => trips.push({ atMs: Date.now() - start }),
  });
  wd.arm();

  // the measured stream: start, start-step, tool-input-*, tool-call, tool-error, finish-step
  const stream = [
    "start",
    "start-step",
    "tool-input-start",
    "tool-input-delta",
    "tool-input-end",
    "tool-call",
    ...(toolSettles ? ["tool-error", "finish-step"] : []),
  ];
  for (const type of stream) {
    if (type === "tool-call") {
      toolRunning++; // agent.js: tool-call arms the busy tier
    }
    if (settleOnError && isToolSettlementChunk(type)) {
      wd.beat(); // the fix: settlement re-arms the watchdog…
      toolRunning = Math.max(0, toolRunning - 1); // …and releases the busy counter
    }
    if (type === "tool-result") {
      wd.beat();
      toolRunning = Math.max(0, toolRunning - 1);
    }
    vi.advanceTimersByTime(1000);
  }
  expect(wd.isStalled()).toBe(false);

  // provider goes silent: nothing beats from here on
  vi.advanceTimersByTime(silentSecondsAfterFailure * 1000);
  const result = { trips, busyAtEnd: toolRunning > 0, isStalled: wd.isStalled() };
  wd.disarm();
  vi.useRealTimers();
  return result;
}

describe("P3-145 mechanism: one failed tool disables the 240 s idle tier", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("REPRODUCES the bug: decrementing only on tool-result leaves isBusy() stuck true ⇒ 600 s, not 240 s", () => {
    const before = replayThroughWatchdog({ settleOnError: false, silentSecondsAfterFailure: 300 });
    // 300 s of silence after a failed tool: the short tier should have fired at
    // 240 s, and it did not — the run is still "busy" and still alive.
    expect(before.busyAtEnd).toBe(true);
    expect(before.trips).toEqual([]);
    expect(before.isStalled).toBe(false);
  });

  it("FIXED: the same silence trips at the 240 s idle tier once tool-error settles", () => {
    const after = replayThroughWatchdog({ settleOnError: true, silentSecondsAfterFailure: 300 });
    expect(after.busyAtEnd).toBe(false);
    expect(after.trips.length).toBe(1);
    // 240 s idle tier + up to one 15 s poll interval
    expect(after.trips[0].atMs).toBeGreaterThanOrEqual(240000);
    expect(after.trips[0].atMs).toBeLessThanOrEqual(240000 + 15000);
  });

  it("does not make the watchdog trigger-happy: a tool that never settles keeps its 600 s tier", () => {
    // a genuinely long tool (no settlement chunk yet): 300 s of silence must NOT
    // abort — this is exactly the false-positive the 600 s tier exists to avoid.
    const midTool = replayThroughWatchdog({
      settleOnError: true,
      silentSecondsAfterFailure: 300,
      toolSettles: false,
    });
    expect(midTool.busyAtEnd).toBe(true);
    expect(midTool.trips).toEqual([]);

    // …but silence past 600 s while busy still aborts (the ceiling is intact).
    const stuck = replayThroughWatchdog({
      settleOnError: true,
      silentSecondsAfterFailure: 620,
      toolSettles: false,
    });
    expect(stuck.trips.length).toBe(1);
    expect(stuck.trips[0].atMs).toBeGreaterThanOrEqual(600000);
    expect(stuck.trips[0].atMs).toBeLessThanOrEqual(600000 + 15000);
  });
});

// ── 5. wiring in agent-run-inner.js (u209 split) ────────────────────────────────────────────────────

describe("P3-145 wiring in agent-run-inner.js (u209 split)", () => {
  it("imports the settlement helper", () => {
    // [2026-11-04] The require moved with the island (stream-success part, single quotes).
    expect(agentSrc).toMatch(
      /const \{ isToolSettlementChunk, describeToolFailure \} = require\(['"]\.\/tool-settlement['"]\)/,
    );
  });

  it("the settlement hook sits inside the fullStream loop, before the chunk switch", () => {
    const loopAt = agentSrc.indexOf("for await (const chunk of result.fullStream)");
    const hookAt = agentSrc.indexOf("if (isToolSettlementChunk(chunk.type)) {");
    // [re-pin 2026-11-19] the switch became a Map dispatch; the ordering contract (settle, then dispatch) is unchanged.
    const switchAt = agentSrc.indexOf("_chunkHandlers.get(chunk.type)?.(chunk)", loopAt);
    expect(loopAt).toBeGreaterThan(-1);
    expect(hookAt).toBeGreaterThan(loopAt);
    expect(switchAt).toBeGreaterThan(hookAt);
  });

  it("re-arms the idle timer AND releases the busy counter on every settlement", () => {
    const hookAt = agentSrc.indexOf("if (isToolSettlementChunk(chunk.type)) {");
    const hookBody = agentSrc.slice(hookAt, hookAt + 400);
    expect(hookBody).toMatch(/_resetIdleTimer\(\)/);
    expect(hookBody).toMatch(/_toolRunning = Math\.max\(0, _toolRunning - 1\)/);
  });

  it("`_toolRunning` is decremented exactly ONCE in the whole file (no double-release)", () => {
    const decrements = agentSrc.match(/_toolRunning = Math\.max\(0, _toolRunning - 1\)/g) || [];
    expect(decrements.length).toBe(1);
    const increments = agentSrc.match(/_toolRunning\+\+/g) || [];
    expect(increments.length).toBe(1);
  });

  it("the tool-result case no longer owns the counter (it moved to the shared hook)", () => {
    const caseAt = agentSrc.indexOf('["tool-result", (chunk) => {');
    expect(caseAt).toBeGreaterThan(-1);
    const body = agentSrc.slice(caseAt, agentSrc.indexOf('["tool-error", (chunk) => {'));
    expect(body).not.toMatch(/_toolRunning/);
    // …but it still keeps its own digest + attachment seams
    expect(body).toMatch(/recordToolResultDigest\(chunk/);
    expect(body).toMatch(/collectToolAttachments\(chunk/);
  });

  it("names the failed tool in the log and settles the ledger as ❌ with the real message", () => {
    const caseAt = agentSrc.indexOf('["tool-error", (chunk) => {');
    expect(caseAt).toBeGreaterThan(-1);
    // [C1010 re-pin 2026-11-13] The fixed 1400-byte window expired when 65279395c
    // ("single run-lifecycle authority, phase 1 — shadow mode") inserted the
    // `_shadowToolTokens` lifecycle block INSIDE this case (also P3-145-tagged):
    // recordResult( moved to +1497B and `error: _te.message` to +1580B. The
    // settlement itself never moved — slice to the next case instead of a byte
    // constant, mirroring the tool-result sibling test above.
    const body = agentSrc.slice(caseAt, agentSrc.indexOf('["finish-step",', caseAt));
    expect(body).toMatch(/describeToolFailure\(chunk\)/);
    expect(body).toMatch(/logger\.warn\(/);
    expect(body).toMatch(/_actionLedger\.recordResult\(/);
    expect(body).toMatch(/success: false/);
    expect(body).toMatch(/error: _te\.message/);
    // [shadow] the failed-tool settlement must ALSO release the shadow lifecycle
    // wait exactly once (65279395c) — pin it so the re-pin cannot silently rot.
    // [re-pin 2026-11-19] the inline leaveTool call became _settleShadowTool("error"); pin the call AND the helper
    // body so a rename to an empty helper cannot satisfy this.
    expect(body).toMatch(/_settleShadowTool\("error"\)/);
    // [re-pin 2026-11-22] e2b0c39a0 (#4319, CC 35->30) extracted the counted
    // leaveTool wait into _leaveShadowToolWait and left _settleShadowTool as the
    // one-line delegate. Pin BOTH: the delegate exists and still names the
    // outcome, and the extracted helper really calls leaveTool with a shifted
    // token + pass-through clock — a rename to an empty helper cannot satisfy it.
    expect(agentSrc).toMatch(/const _settleShadowTool = \(outcome\) =>\s*\n?\s*_leaveShadowToolWait\(/);
    expect(agentSrc).toMatch(
      /function _leaveShadowToolWait\(lifecycle, tokens, outcome, now\) \{[\s\S]{0,200}?lifecycle\.leaveTool\(tokens\.shift\(\), now\(\), outcome\)/,
    );
  });

  it("uses the v6 step label `finish-step` and keeps `step-finish` as the legacy alias", () => {
    // [re-pin 2026-11-19] both labels are keys on ONE handler — the pairing is the contract, not the `case` syntax.
    expect(agentSrc).toMatch(/\["finish-step", _onStepFinish\]/);
    expect(agentSrc).toMatch(/\["step-finish", _onStepFinish\]/);
    // a step boundary is observable progress
    const caseAt = agentSrc.indexOf("const _onStepFinish = (chunk) => {");
    const body = agentSrc.slice(caseAt, caseAt + 400);
    expect(body).toMatch(/_touchProgress\(\)/);
  });

  it("every settlement type in the helper is a real AI SDK v6 part name", () => {
    // Ground the helper against the SHIPPED SDK, not against memory: a name the
    // SDK never emits would be dead code, and a missing one would be the bug again.
    const dts = fs.readFileSync(path.join(ROOT, "node_modules/ai/dist/index.d.ts"), "utf8");
    for (const t of SETTLEMENT_CHUNK_TYPES) {
      expect(dts).toContain(t);
    }
    expect(dts).toContain("finish-step");
    expect(dts).not.toContain("step-finish"); // the label the old code waited for
  });

  it("the stream switch still has no default branch — every chunk family stays explicit", () => {
    const loopAt = agentSrc.indexOf("for await (const chunk of result.fullStream)");
    const switchAt = agentSrc.indexOf("switch (chunk.type) {", loopAt);
    // the switch ends at the line that closes the loop body's switch; take a
    // generous window but stop at the next top-level `for await`/`} catch` seam
    const window = agentSrc.slice(switchAt, switchAt + 9000);
    expect(window).not.toMatch(/\bdefault:/);
  });
});
