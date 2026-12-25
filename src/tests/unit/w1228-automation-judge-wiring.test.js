/**
 * w1228 — automation completion judge ADAPTER + WIRING (2026-12-20)
 * ─────────────────────────────────────────────────────────────────────────
 * WHY: W1222 shipped the goal-level completion gate (judge hook) but nothing
 * ever wired a judge — the gate could never fire ("landed but not activated"
 * sweep, 2026-12-20). This pins the missing half:
 *   - createLlmJudge: only runs when request.goal is supplied (zero cost
 *     otherwise), parses GOAL_MET|true|false, fails open on garbage
 *   - createWiredOrchestrator: forwards deps.judge to the orchestrator
 *   - a11y_click / use_app: opt-in `goal` arg reaches the ladder request
 */
const { describe, it, expect } = global;

const {
  createLlmJudge,
  parseJudgeVerdict,
  buildJudgePrompt,
} = require("../../runtime/automation/completion-judge-adapter.js");
const { createWiredOrchestrator } = require("../../runtime/automation/orchestrator-adapters.js");
const { applyA11yFamily } = require("../../tool-handlers/executor-a11y-family.js");

describe("w1228 — completion judge adapter", () => {
  it("parses GOAL_MET|true and GOAL_MET|false with REASON", () => {
    expect(parseJudgeVerdict("GOAL_MET|true\nREASON|the file was saved")).toMatchObject({
      goalMet: true,
      reason: "the file was saved",
    });
    expect(parseJudgeVerdict("GOAL_MET|false\nREASON|dialog still open")).toMatchObject({
      goalMet: false,
      reason: "dialog still open",
    });
  });

  it("unparsable reply -> goalMet:null (fail-open, never blocks)", () => {
    const v = parseJudgeVerdict("I think it probably worked?");
    expect(v.goalMet).toBe(null);
    expect(typeof v.reason).toBe("string");
  });

  it("prompt includes goal, step and result", () => {
    const p = buildJudgePrompt({
      goal: "save the document",
      rung: { key: "a11y" },
      request: { action: "click", target: "Save" },
      output: "clicked Save",
    });
    expect(p).toContain("save the document");
    expect(p).toContain("click");
    expect(p).toContain("clicked Save");
    expect(p).toContain("GOAL_MET");
  });

  it("does NOT call the model when no goal is supplied", async () => {
    let calls = 0;
    const judge = createLlmJudge({
      getConfig: () => ({ apiKeys: ["k"] }),
      generateText: async () => {
        calls += 1;
        return { text: "GOAL_MET|true" };
      },
      selectModel: () => "model",
    });
    const v = await judge({ request: {}, rung: { key: "builtin" }, output: "ok" });
    expect(calls).toBe(0);
    expect(v.goalMet).toBe(null);
  });

  it("calls the model with the goal and returns its verdict", async () => {
    let seen = null;
    const judge = createLlmJudge({
      getConfig: () => ({ apiKeys: ["k"] }),
      generateText: async (args) => {
        seen = args;
        return { text: "GOAL_MET|false\nREASON|still on the login page" };
      },
      selectModel: (cfg) => ({ cfg }),
    });
    const v = await judge({
      rung: { key: "a11y" },
      request: { action: "click", target: "Sign in", goal: "open the dashboard" },
      output: "clicked Sign in",
    });
    expect(seen.prompt).toContain("open the dashboard");
    expect(v.goalMet).toBe(false);
    expect(v.reason).toContain("login page");
  });

  it("throws when no API keys are configured (orchestrator fails open)", async () => {
    const judge = createLlmJudge({ getConfig: () => ({ apiKeys: [] }) });
    await expect(judge({ request: { goal: "x" }, rung: { key: "a11y" }, output: "y" })).rejects.toThrow(/no API keys/);
  });
});

describe("w1228 — judge wiring", () => {
  it("createWiredOrchestrator forwards deps.judge to the orchestrator", () => {
    const judge = async () => ({ goalMet: true });
    const { orchestrator } = createWiredOrchestrator({ judge });
    expect(orchestrator._judge).toBe(judge);
  });

  it("a11y_click ladder request carries goal only when supplied", async () => {
    class T {}
    applyA11yFamily(T, {});
    const t = new T();
    t._a11yClick = async () => ({ success: true, output: "direct" });

    let captured = null;
    t._automationExecutor = {
      execute: async (req) => {
        captured = req;
        return { success: false };
      },
    };

    await t._a11yClickWithLadder({ description: "Save", app: "Notes", goal: "save the note" });
    expect(captured.goal).toBe("save the note");

    await t._a11yClickWithLadder({ description: "Save", app: "Notes" });
    expect(captured.goal).toBeUndefined();
  });
});
