/**
 * P3-200 — the Engine's own tool loop must stop when the master abort gate
 * blocked its round.
 *
 * WHY THIS EXISTS
 * P3-138 / P3-146 / P3-179 all live in the AI-SDK loop (agent.js `stopWhen`:
 * `isRunAborted`, `isSignalAborted`, `stepHitAbortGate`). The Engine —
 * `src/ai/engine.js` `_callProvider` — runs a SECOND tool loop that none of
 * them can see: it executes the round, pushes results back as messages and
 * `continue`s, up to MAX_TOOL_ROUNDS = 50.
 *
 * Live evidence, DavidParker `system/logs/keep-alive.out` (4 days):
 *   50 × `[ToolExecutor] ABORT GATE: … blocked — reason=…`
 *    0 × any P3-138 / P3-146 / P3-179 stop line
 * The shape repeats: one abort, then 2–7 blocked calls across several steps
 * and an extra LLM round ("Anti-stall nudge injected" follows the 08:12Z
 * burst). Every one of those is a paid round-trip that could not execute, and
 * each one writes a `Task stopped by user.` failure row.
 *
 * THE RULE PINNED HERE
 *  • a round whose results came from the abort gate ends the turn
 *  • the turn's text never claims work was done (nothing ran)
 *  • a healthy round still continues to the next round (no over-stopping)
 *  • both wire branches (OpenAI-compatible and Anthropic) honour it
 */
const path = require("path");

const ENGINE_PATH = path.join(__dirname, "..", "..", "ai", "engine.js");
// [row 8.1 re-pin 2026-11-17] the two tool-round bodies moved to the carve
// owner on row 8.0; the gate consult lives there now.
const CLAMPS_PATH = path.join(__dirname, "..", "..", "ai", "engine-provider-clamps.js");
const GATE_PATH = path.join(__dirname, "..", "..", "runtime", "sdk", "abort-gate.js");

function freshRequire(p) {
  delete require.cache[require.resolve(p)];
  return require(p);
}

function stubEngine() {
  const { AIEngine } = freshRequire(ENGINE_PATH);
  const engine = new AIEngine({ dataDir: "/tmp/p3-200-test" });
  engine.failover = { on() {}, getNextKey: async () => null, getAllKeys: () => [] };
  engine.telemetry = { logEvent() {} };
  return engine;
}

const OPENAI_TOOL_ROUND = {
  response: { ok: true },
  data: {
    choices: [
      {
        finish_reason: "tool_calls",
        message: {
          content: "",
          tool_calls: [{ id: "c1", type: "function", function: { name: "shell_exec", arguments: "{}" } }],
        },
      },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  },
};

const OPENAI_TEXT_ROUND = {
  response: { ok: true },
  data: { choices: [{ finish_reason: "stop", message: { content: "done" } }], usage: { prompt_tokens: 1 } },
};

const BLOCKED_ROUND = {
  raw: { success: false, aborted: true, abortReason: "user_preempt", error: "Task stopped by user." },
  modelSafe: { success: false, aborted: true, abortReason: "user_preempt", error: "Task stopped by user." },
};

const HEALTHY_ROUND = { raw: { success: true, message: "ok" }, modelSafe: { success: true, message: "ok" } };

describe("P3-200 Engine — a gate-blocked tool round ends the turn", () => {
  it("roundHitAbortGate reads every result shape the Engine and SDK hand it", () => {
    const { roundHitAbortGate, isAbortedResult } = freshRequire(GATE_PATH);
    expect(roundHitAbortGate([BLOCKED_ROUND])).toEqual({ reason: "user_preempt" });
    expect(roundHitAbortGate([{ raw: { aborted: true } }])).toEqual({ reason: "unknown" });
    expect(roundHitAbortGate([{ aborted: true, abortReason: "no_progress_watchdog" }])).toEqual({
      reason: "no_progress_watchdog",
    });
    expect(roundHitAbortGate([{ modelSafe: { success: true } }, BLOCKED_ROUND])).toEqual({
      reason: "user_preempt",
    });
    // `output` may be a wrapped part — same tolerance as stepHitAbortGate.
    expect(roundHitAbortGate([{ modelSafe: { value: { aborted: true, abortReason: "user_stop" } } }])).toEqual({
      reason: "user_stop",
    });
    expect(roundHitAbortGate([HEALTHY_ROUND])).toBeNull();
    expect(roundHitAbortGate([])).toBeNull();
    expect(roundHitAbortGate(null)).toBeNull();
    expect(isAbortedResult({ aborted: false })).toBe(false);
  });

  it("OpenAI-compatible branch returns after ONE blocked round instead of stepping again", async () => {
    const engine = stubEngine();
    let calls = 0;
    engine._callOpenAICompatible = async () => {
      calls++;
      return OPENAI_TOOL_ROUND;
    };
    engine._executeTool = async () => BLOCKED_ROUND;

    const out = await engine._callProvider(
      { provider: "zai-coding", model: "glm-5.3-flash", key: "k" },
      [],
      [],
      [],
      1000,
    );

    expect(calls).toBe(1); // MAX_TOOL_ROUNDS is 50 — one is the whole point
    expect(out.response).toContain("Nothing was executed");
    expect(out.response).not.toMatch(/Task stopped by user/);
  });

  it("Anthropic branch honours the same rule", async () => {
    const engine = stubEngine();
    let calls = 0;
    engine._callAnthropic = async () => {
      calls++;
      return {
        response: { ok: true },
        data: {
          stop_reason: "tool_use",
          content: [{ type: "tool_use", id: "t1", name: "shell_exec", input: {} }],
          usage: { input_tokens: 5, output_tokens: 2 },
        },
      };
    };
    engine._executeTool = async () => BLOCKED_ROUND;

    const out = await engine._callProvider(
      { provider: "anthropic", model: "claude-sonnet-4.6", key: "k" },
      [],
      [],
      [],
      1000,
    );

    expect(calls).toBe(1);
    expect(out.response).toContain("Nothing was executed");
  });

  it("a healthy round still continues (the guard must not stop normal tool loops)", async () => {
    const engine = stubEngine();
    let calls = 0;
    engine._callOpenAICompatible = async () => {
      calls++;
      return calls === 1 ? OPENAI_TOOL_ROUND : OPENAI_TEXT_ROUND;
    };
    engine._executeTool = async () => HEALTHY_ROUND;

    const out = await engine._callProvider(
      { provider: "zai-coding", model: "glm-5.3-flash", key: "k" },
      [],
      [],
      [],
      1000,
    );

    expect(calls).toBe(2); // round 1 ran the tool, round 2 answered
    expect(out.response).toBe("done");
  });

  it("source guard: both Engine branches consult the gate before their `continue`", () => {
    const fs = require("fs");
    const src = fs.readFileSync(ENGINE_PATH, "utf8");
    const clamps = fs.readFileSync(CLAMPS_PATH, "utf8");
    // One check per branch — this fails if a future edit adds a third tool loop
    // or drops the guard while keeping the loop. Both branches now live in the
    // carve owner, and BOTH must consult the gate (2, not 1).
    expect(clamps.split("roundHitAbortGate(roundRaw)").length - 1).toBe(2);
    expect(clamps).toMatch(/const roundRaw = \[\];/);
    expect(clamps.split("roundRaw.push(result)").length - 1).toBe(2);
    // and no orphan loop body was left behind in engine.js — an unguarded
    // third loop there is exactly the P3-200 bug this guard exists to catch.
    expect(src.split("roundHitAbortGate(roundRaw)").length - 1).toBe(0);
    expect(src.split("roundRaw.push(result)").length - 1).toBe(0);
  });
});
