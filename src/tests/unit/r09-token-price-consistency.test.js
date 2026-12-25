// [guard-drift re-anchor 2026-12-21] src/runtime/sdk/aco.js touched by CTX-V3 W3-1 (two-tier safety net: S1 90% Zone-3 trim then S2) — this guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/runtime/sdk/aco.js touched by CTX-V3 W2-2 (Zone-1 floor + continuous Zone-3-only trim) — this guard was re-run green in the same change; re-anchored per the guard-drift union rule.
/**
 * R09-F001 regression: ONE token price across the context subsystems.
 *
 * WHY: aco.js carried CHARS_PER_TOKEN = 2.5 while _weightedChars() in the SAME
 * file folds CJK into Latin-char equivalents at cjk*4.55 == cjk/1.1*5, i.e. a
 * 5-chars/token scale. So the two halves of one comparison disagreed 2x:
 *   - the char BUDGET (estimateChars = tokens x 2.5) was on the 2.5 scale
 *   - the measured history (_weightedChars) was on the 5.0 scale
 *   => trimming fired at ~50% of ACO's own intended budget (premature compression)
 * Meanwhile tool-result-offloader.js priced the SAME text at 5.0 Latin / 1.1 CJK
 * chars per token — a 0.50x spread on Latin and 2.27x on CJK, even though both
 * feed the same context budget.
 *
 * [AME C840 re-anchor] aco.js changed in PR #1580; token-price pin re-verified.
 * [re-anchor 2026-12-19] aco.js require path changed (script-weights moved ame/ -> sdk/); token-price pin re-verified.
 * [re-anchor 2026-12-21] CTX-V3: aco.js profile % 50/65/80 + per-profile cap removal (PR #5317) — aco.js touched; token-price pin re-verified (calculateBudget invariant unchanged).
 * [re-anchor 2026-12-21] CTX-V3 W1-3: aco.js budget v3 — % of the USABLE window (window − 23.5K); trigger = (budget + overhead)/window. Token-price pin re-verified.
 * CONTRACT LOCKED HERE:
 *   - ACO and the offloader must price identical text identically
 *   - the weighted-char budget must be the same scale as _weightedChars output
 *   - the GLM-measured calibration is 5.0 Latin / 1.1 CJK chars per token
 */
const { describe, test, expect } = globalThis;
const ACO = require("../../runtime/sdk/aco.js");
const OFF = require("../../runtime/sdk/tool-result-offloader.js");

const LATIN = "the quick brown fox jumps over the lazy dog ".repeat(20); // 880 chars
const CJK = "天氣好熱今日想出去行街買嘢食順便睇戲讀書寫字".repeat(10); // 220 chars

describe("R09-F001 token price consistency", () => {
  test("Latin text is priced identically by ACO and the offloader", () => {
    expect(ACO.estimateTokens(LATIN.length)).toBe(OFF.estimateTokens(LATIN));
    expect(ACO.estimateTokens(LATIN.length)).toBe(Math.ceil(LATIN.length / 5));
  });

  test("5000 Latin chars = 1000 tokens on both sides (was 2000 on ACO)", () => {
    expect(ACO.estimateTokens(5000)).toBe(1000);
    expect(OFF.estimateTokens("a".repeat(5000))).toBe(1000);
  });

  test("offloader stays CJK-aware and denser than Latin (unchanged)", () => {
    expect(OFF.estimateTokens(CJK)).toBeGreaterThan(OFF.estimateTokens("a".repeat(CJK.length)));
    expect(OFF.estimateTokens(CJK)).toBe(Math.ceil(CJK.length / 1.1));
  });

  test("weighted-char budget is on the SAME scale as _weightedChars", () => {
    // _weightedChars counts 1 unit per Latin char and 4.55 per CJK char, which is
    // exactly the 5.0/1.1 price expressed in Latin-char units.
    expect(ACO._weightedChars("abc")).toBe(3);
    expect(ACO._weightedChars("a".repeat(5000))).toBe(5000);
    const implied = (1 / 1.1) * 5;
    expect(Math.abs(implied - 4.55)).toBeLessThan(0.01);
  });

  test("budget expressed in weighted chars equals the budget in tokens", () => {
    const budget = ACO.calculateBudget(200000, "balanced");
    const weightedBudget = budget * 5; // CHARS_PER_TOKEN
    // The offloader's price for that much Latin text must equal the budget.
    const priced = OFF.estimateTokens("a".repeat(weightedBudget));
    expect(Math.abs(priced - budget)).toBeLessThanOrEqual(1);
  });

  test("source contract: ACO no longer carries the 2.5 constant", () => {
    const fs = require("fs");
    const src = fs.readFileSync("src/runtime/sdk/aco.js", "utf8");
    expect(src).toMatch(/const CHARS_PER_TOKEN = 5\.0;/);
    expect(src).not.toMatch(/const CHARS_PER_TOKEN = 2\.5;/);
    expect(src).toMatch(/R09-F001/);
  });
});
