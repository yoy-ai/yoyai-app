/**
 * [2026-12-10, #5074] Two context governors must agree about the window.
 *
 * MEASURED (Hugo, live log):
 *   [ACO] decision ... window=1000K budget=377K effUtil=55% action=no-op
 *   [PromptBudget] dropped 3006 oldest message(s) (~586305 chars) to fit budget 180224 chars (window 131072 tok)
 *
 * ACO thought it owned 1M and did nothing; prompt-budget assumed 131072 and threw away three thousand
 * messages. On a 1M model that throws away ~87% of what the user pays for, and it makes the adaptive
 * governor decorative. The fix is one line at the call site (pass windowTokens); this test is the pin.
 */
const {
  applyPromptBudget,
  DEFAULT_WINDOW_TOKENS,
  CHARS_PER_TOKEN,
  SAFETY_RATIO,
} = require("../../runtime/sdk/prompt-budget");

function historyOfChars(totalChars, per = 2000) {
  const n = Math.ceil(totalChars / per);
  return Array.from({ length: n }, (_, i) => ({ role: "user", content: "x".repeat(per) + i }));
}

// [2026-12-24 re-anchor] budget is TOKENS (CJK-aware estimate): window × SAFETY_RATIO.
const { estimateTextTokens } = require("../../runtime/sdk/script-weights");

function historyOfTokens(targetTokens, per = 2000) {
  // "x" Latin → ~5 chars/token; size each message from the real estimator.
  const perTokens = estimateTextTokens("x".repeat(per));
  const n = Math.max(1, Math.ceil(targetTokens / perTokens));
  return Array.from({ length: n }, (_, i) => ({ role: "user", content: "x".repeat(per) + i }));
}

describe("[#5074] prompt-budget must use the window it is given, not a hardcoded floor", () => {
  it("with a 1M window, a history at 90% of the token budget fits without dropping anything", () => {
    const W = 1_000_000;
    const budgetTokens = Math.floor(W * SAFETY_RATIO);
    const history = historyOfTokens(Math.floor(budgetTokens * 0.9));
    const r = applyPromptBudget(history, { windowTokens: W });
    expect(r.dropped).toBe(0);
    expect(r.budget).toBe(budgetTokens);
  });

  it("the same history is shredded when the window is the old default (documents the bug)", () => {
    const history = historyOfTokens(300_000);
    const r = applyPromptBudget(history, { windowTokens: DEFAULT_WINDOW_TOKENS });
    expect(r.dropped).toBeGreaterThan(0);
    expect(r.budget).toBe(Math.floor(DEFAULT_WINDOW_TOKENS * SAFETY_RATIO));
  });

  it("env override is honoured when no explicit window is passed", () => {
    const prev = process.env.YOY_MODEL_WINDOW_TOKENS;
    process.env.YOY_MODEL_WINDOW_TOKENS = "500000";
    try {
      const r = applyPromptBudget(historyOfChars(1000), {});
      expect(r.budget).toBe(Math.floor(500000 * SAFETY_RATIO));
    } finally {
      if (prev === undefined) delete process.env.YOY_MODEL_WINDOW_TOKENS;
      else process.env.YOY_MODEL_WINDOW_TOKENS = prev;
    }
  });
});
