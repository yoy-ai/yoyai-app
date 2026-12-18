/**
 * Boss 2026-12-05: "無論用咩 model 都應該一路 continue 幫 user 去做，唔應該無啦啦卡住。"
 *
 * Eric (glm-5.3) ended a turn on "…RED-first 落手：" — a lead-in — and the run stopped. The engine's continuation
 * nudge was gated to `provider === "openai"`, and the dangling-lead-in detector lived only in the SDK path.
 *
 * These tests pin the decision, not the text: any provider continues on a lead-in, a plain answer never gets nudged,
 * a declared-complete task is left alone, and the budget stops runaway chatter.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require_ = createRequire(import.meta.url);
const { planEngineContinue } = require_(path.join(ROOT, "src/ai/engine-continue-decision.js"));

const base = { usedTools: false, continueCount: 0 };

describe("any model continues an unfinished reply", () => {
  const eric = "收到 — 續做。Worktree 在位但空轉。而家照 RED-first 紀律行：開 worktree → RED test → 實作：";

  for (const provider of ["zai-coding", "deepseek", "openai", "anthropic", "google"]) {
    it(`${provider}: a trailing colon continues`, () => {
      const r = planEngineContinue({ ...base, reply: eric, provider });
      expect(r.action).toBe("continue");
      expect(r.reason).toBe("dangling-lead-in");
      expect(r.nudge).toMatch(/Continue exactly where you left off/);
    });
  }

  it("an ellipsis lead-in continues too", () => {
    const r = planEngineContinue({ ...base, reply: "Let me check the worktree and then…", provider: "zai-coding" });
    expect(r.action).toBe("continue");
  });

  it("a bare bullet lead-in continues", () => {
    const r = planEngineContinue({ ...base, reply: "Next steps:\n-", provider: "deepseek" });
    expect(r.action).toBe("continue");
  });
});

describe("ordinary answers are left alone", () => {
  it("a plain Q&A answer with no tools never nudges", () => {
    const r = planEngineContinue({
      ...base,
      reply: "The capital of France is Paris.",
      provider: "zai-coding",
    });
    expect(r.action).toBe("stop");
    expect(r.reason).toBe("finished-or-untouched");
  });

  it("a completed task is left alone even after tools", () => {
    const r = planEngineContinue({
      usedTools: true,
      continueCount: 0,
      reply: "Fixed the gate and merged #1234.\n\nTASK COMPLETE — summary: one line.",
      provider: "zai-coding",
    });
    expect(r.action).toBe("stop");
  });

  it("mid-task narration after tools continues", () => {
    const r = planEngineContinue({
      usedTools: true,
      continueCount: 0,
      reply: "I checked the two worktrees and both are empty. Next I will open the RED test.",
      provider: "anthropic",
    });
    expect(r.action).toBe("continue");
    expect(r.reason).toBe("unfinished-after-tools");
  });
});

describe("the budget stops runaway chatter", () => {
  it("stops once the continuation budget is spent", () => {
    const r = planEngineContinue({ ...base, reply: "And then:", provider: "zai-coding", continueCount: 3 });
    expect(r.action).toBe("stop");
    expect(r.reason).toBe("budget-exhausted");
  });

  it("empty text stops", () => {
    expect(planEngineContinue({ ...base, reply: "   ", provider: "zai-coding" }).action).toBe("stop");
  });
});
