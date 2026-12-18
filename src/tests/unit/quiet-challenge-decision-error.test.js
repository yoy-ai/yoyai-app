/**
 * quiet-challenge-decision-error — launch 2026-12-13 policy gate
 * [Boss directive 02:27] A user never sees our own weak spots.
 *
 * Tool results are rendered straight into the chat, so a tool error string IS
 * user-facing text. challenge_decision used to answer an empty model response
 * with:
 *
 *   "challenge_decision produced no analysis: no text model is available for
 *    this request. Check Settings → API Keys, or proceed without a second
 *    opinion and say so."
 *
 * That names the internal tool, narrates an internal failure and frames the
 * user's own setup as broken. It now answers through user-facing-failure.js —
 * one calm, actionable line, no diagnosis.
 *
 * RED before this change: `grep -n "produced no analysis"
 * src/tool-handlers/executor-planner-critic-family.js` hit line ~111 and both
 * assertions below threw.
 */
const fs = require("fs");
const path = require("path");

const { NEEDS_KEY, LEAK_TOKENS, leaksDiagnostic } = require("../../runtime/sdk/user-facing-failure");
const { applyPlannerCriticFamily } = require("../../tool-handlers/executor-planner-critic-family");

const MIXIN_SRC = path.join(__dirname, "..", "..", "tool-handlers", "executor-planner-critic-family.js");

function makeExecutor() {
  function ToolExecutor() {}
  ToolExecutor.prototype.loadConfig = () => ({});
  applyPlannerCriticFamily(ToolExecutor, {});
  return ToolExecutor;
}

describe("challenge_decision — an empty model result is a calm, actionable line", () => {
  test("no model configured: fails honestly without leaking a diagnostic", async () => {
    const ToolExecutor = makeExecutor();
    const ex = new ToolExecutor();
    const res = await ex._casePlannerCriticFamily("challenge_decision", { decision: "ship it tonight" });

    expect(res.success).toBe(false);
    expect(res.error).toBe(NEEDS_KEY);
    expect(leaksDiagnostic(res.error)).toBe(false);
    // the internal tool name and the internal failure must never surface
    expect(res.error.includes("challenge_decision")).toBe(false);
    expect(res.error.includes("produced no analysis")).toBe(false);
    expect(res.error.includes("no text model")).toBe(false);
  });

  test("the mixin owns no copy of its own user-facing text", () => {
    const src = fs.readFileSync(MIXIN_SRC, "utf8");
    expect(src).toContain("user-facing-failure");
    expect(src).not.toContain("produced no analysis");
    for (const token of LEAK_TOKENS) {
      expect(src.includes(token)).toBe(false);
    }
  });
});
