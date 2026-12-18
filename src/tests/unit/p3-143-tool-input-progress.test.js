/**
 * p3-143-tool-input-progress.test.js — [P3-143 2026-11-01]
 *
 * THE BUG (fleet evidence, 14 h to 2026-11-01T07:00Z):
 *   `no_progress_watchdog` is the fleet's single largest failure class — 59 of
 *   383 rows (Brian 12, GraceRoy 20, HugoDay 7, Fay 13, Eric 7) — i.e. ~15 % of
 *   every recorded failure is a turn the runtime killed for "zero progress".
 *   P3-138/P3-139 taught the abort to stop the run and to name itself, but not
 *   why a *live* stream ever looks dead.
 *
 *   The fullStream loop in agent.js re-arms the stream-idle timer and beats the
 *   watchdog on exactly five chunk types: reasoning-start, reasoning-delta,
 *   text-delta, tool-call, tool-result. The switch has NO `default:` branch.
 *   AI SDK v6 (locked 6.0.141) emits tool-argument tokens as `tool-input-start`
 *   → `tool-input-delta` (×N) → `tool-input-end`, and only THEN `tool-call`.
 *   So while the model is writing a multi-KB tool argument (big save_file
 *   payload, long heredoc, large JSON, multi-KB shell command) the loop receives
 *   real bytes and beats nothing.
 *
 *   Worse, `tool-call` is the ONLY chunk that increments `_toolRunning`, which is
 *   what promotes the watchdog from its 240 s "waiting on model" tier to its
 *   600 s "tool running" tier. So the abort always landed in the short tier and
 *   a healthy turn was killed at ~240 s of pure argument generation.
 *
 * THE FIX: `isToolInputChunk()` + one guard at the top of the stream loop that
 *   resets both timers for the tool-input family — the identical treatment
 *   reasoning-delta already gets ("thinking models can stream reasoning for
 *   minutes — don't kill them"). No threshold is changed, no provider logic is
 *   touched, and no chunk type that already had a case is re-handled.
 *
 * HONEST SCOPE: this proves the hole exists and that the fix closes it. It does
 *   NOT prove the 59 observed rows were all tool-input stalls — a genuinely
 *   wedged provider still trips the watchdog, by design.
 */

// [P3-197+u264 2026-11-04] Pin union: the u264 seam split lifted the run body out
// of agent.js / agent-run-inner.js into run-inner-*.js, stream-*.js and friends.
// Pins must read the whole pipeline or they fail on code that merely moved.
const _sdkNames = ["agent.js","agent-run-inner.js","run-inner-catch-cascade.js","run-inner-catch-tail.js","run-inner-exhausted-error.js","run-inner-post-response.js","run-inner-prepare-step.js","run-inner-provider-reset-task-card.js","run-inner-request-preamble.js","run-inner-stop-when.js","run-inner-stream-success.js","stream-delta-consume.js","stream-timers-consume.js","stream-leak-guard.js","recall-orchestrator.js","token-accounting.js","lesson-search.js","memory-recall.js","completion-gate.js","abort-gate.js","turn-resume.js","task-card-gate.js","progress-watchdog.js","dci-mem-block.js","system-prompt-assembly.js","secret-masking.js","stream-error-normalizer.js","output-limit-truncation.js"];
const _sdkRead = require("node:fs").readFileSync;
const sdkUnion = () =>
  _sdkNames
    .map((f) => {
      try {
        return _sdkRead(require("node:path").join(__dirname, "../../runtime/sdk", f), "utf8");
      } catch {
        return "";
      }
    })
    .join("\n");

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const AGENT_SRC = path.join(ROOT, "src/runtime/sdk/agent-run-inner.js");
const { isToolInputChunk, TOOL_INPUT_CHUNK_TYPES } = require(path.join(ROOT, "src/runtime/sdk/tool-input-progress"));
const { createProgressWatchdog } = require(path.join(ROOT, "src/runtime/sdk/progress-watchdog"));

const agentSrc = sdkUnion();

describe("P3-143 isToolInputChunk", () => {
  it("recognises the three AI SDK v6 tool-argument chunk types", () => {
    expect(isToolInputChunk("tool-input-start")).toBe(true);
    expect(isToolInputChunk("tool-input-delta")).toBe(true);
    expect(isToolInputChunk("tool-input-end")).toBe(true);
    expect(TOOL_INPUT_CHUNK_TYPES.slice().sort()).toEqual(["tool-input-delta", "tool-input-end", "tool-input-start"]);
  });

  it("does NOT claim any chunk type that already has a case in the loop", () => {
    // Negative controls: these must keep flowing through their existing cases,
    // otherwise the guard would double-reset timers and mask real drift.
    for (const handled of [
      "reasoning-start",
      "reasoning-delta",
      "reasoning-end",
      "text-delta",
      "tool-call",
      "tool-result",
      "step-finish",
      "error",
    ]) {
      expect(isToolInputChunk(handled)).toBe(false);
    }
  });

  it("is defensive about junk without throwing", () => {
    for (const junk of [null, undefined, "", "tool-input", "TOOL-INPUT-DELTA", 42, {}, [], true]) {
      expect(isToolInputChunk(junk)).toBe(false);
    }
    // prefix is not enough — only the exact SDK names count
    expect(isToolInputChunk("tool-input-delta-extra")).toBe(false);
  });
});

describe("P3-143 mechanism: no beats ⇒ a live stream looks dead", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("REPRODUCES the bug: a 300 s tool-argument stream with no beats trips the watchdog", () => {
    vi.useFakeTimers();
    const trips = [];
    const wd = createProgressWatchdog({
      noProgressMs: 600000,
      idleNoProgressMs: 240000,
      intervalMs: 15000,
      logger: { warn() {} },
      onStall: () => trips.push(Date.now()),
    });
    wd.arm();

    // The old loop: tool-input-delta chunks arrive, but nothing beats.
    const chunkCount = 300; // one delta per second for 5 minutes
    for (let i = 0; i < chunkCount; i++) {
      const type = "tool-input-delta";
      if (type === "text-delta" || type === "reasoning-delta") wd.beat(); // <- what old code did
      vi.advanceTimersByTime(1000);
      if (trips.length) break;
    }

    expect(trips.length).toBe(1);
    expect(wd.isStalled()).toBe(true);
  });

  it("FIXED: the same 300 s argument stream never trips it once tool-input chunks beat", () => {
    vi.useFakeTimers();
    const trips = [];
    const wd = createProgressWatchdog({
      noProgressMs: 600000,
      idleNoProgressMs: 240000,
      intervalMs: 15000,
      logger: { warn() {} },
      onStall: () => trips.push(Date.now()),
    });
    wd.arm();

    for (let i = 0; i < 300; i++) {
      if (isToolInputChunk("tool-input-delta")) wd.beat(); // <- the fix
      vi.advanceTimersByTime(1000);
    }

    expect(trips).toEqual([]);
    expect(wd.isStalled()).toBe(false);
    expect(wd.hasTimer()).toBe(true);
    wd.disarm();
  });

  it("does not make the watchdog blind: beats stop ⇒ it still fires", () => {
    vi.useFakeTimers();
    const trips = [];
    const wd = createProgressWatchdog({
      noProgressMs: 600000,
      idleNoProgressMs: 240000,
      intervalMs: 15000,
      logger: { warn() {} },
      onStall: () => trips.push(Date.now()),
    });
    wd.arm();

    // 30 s of argument streaming, then the provider really does go silent.
    for (let i = 0; i < 30; i++) {
      if (isToolInputChunk("tool-input-delta")) wd.beat();
      vi.advanceTimersByTime(1000);
    }
    expect(trips).toEqual([]);
    vi.advanceTimersByTime(241000);
    expect(trips.length).toBe(1);
  });
});

describe("P3-143 wiring in agent-run-inner.js (u209 split)", () => {
  it("resets the idle timer (which also beats the watchdog) for tool-input chunks", () => {
    // _resetIdleTimer() calls _touchProgress() first thing — one call covers both.
    expect(agentSrc).toMatch(/const _resetIdleTimer = \(\) => \{\s*\n\s*_touchProgress\(\);/);
    expect(agentSrc).toMatch(/if \(isToolInputChunk\(chunk\.type\)\) _resetIdleTimer\(\);/);
  });

  it("the guard sits inside the fullStream loop, before the chunk dispatch", () => {
    // [beat2218] The 10-case `switch (chunk.type)` became a `Map` lookup so each
    // stream event has exactly ONE owner; the invariant is unchanged — the
    // tool-input guard still runs INSIDE the loop and BEFORE any chunk is
    // dispatched. Re-pinned to the dispatch call, not the switch keyword.
    const loopAt = agentSrc.indexOf("for await (const chunk of result.fullStream)");
    const guardAt = agentSrc.indexOf("if (isToolInputChunk(chunk.type)) _resetIdleTimer();");
    const dispatchAt = agentSrc.indexOf("_chunkHandlers.get(chunk.type)?.(", loopAt);
    expect(loopAt).toBeGreaterThan(-1);
    expect(guardAt).toBeGreaterThan(loopAt);
    expect(dispatchAt).toBeGreaterThan(guardAt);
  });

  it("every chunk family is explicit — dispatch is a lookup with no default branch", () => {
    // [beat2218] Replaces the old "the switch has no `default:`" pin, which went
    // VACUOUS the moment the switch was removed: with nothing left to grep, the
    // negative assertion could never fail again. Now asserted POSITIVELY — the
    // handler table must list every family, and dispatch must stay a bare Map
    // lookup so an unlisted type is a no-op, exactly like the old
    // switch-with-no-default.
    for (const family of [
      "reasoning-start",
      "reasoning-delta",
      "reasoning-end",
      "text-delta",
      "tool-call",
      "tool-result",
      "tool-error",
      "finish-step",
      "step-finish",
      "error",
    ]) {
      expect(agentSrc).toContain(`["${family}",`);
    }
    expect(agentSrc).toContain("_chunkHandlers.get(chunk.type)?.(");
    // a `?? fallback` or a resurrected switch would swallow unknown families
    expect(agentSrc).not.toMatch(/_chunkHandlers\.get\(chunk\.type\)[^\n]*\?\?/);
    expect(agentSrc).not.toMatch(/switch \(chunk\.type\)/);
  });

  it("the AI SDK we ship is v6, the version that emits tool-input-*", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "node_modules/ai/package.json"), "utf8"));
    expect(pkg.version.split(".")[0]).toBe("6");
  });
});
