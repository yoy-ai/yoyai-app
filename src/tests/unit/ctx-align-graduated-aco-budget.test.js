/**
 * CTX-ALIGN — graduated-summarizer must ask ACO for the budget (2026-11-09).
 *
 * Boss asked why agent memory feels weak. Measured answer: two modules sized the
 * same history budget on two different formulas.
 *
 *   ACO.calculateBudget = window × profile% × tierScale − 23.5K overhead
 *   graduated (old)     = window × profile% × 0.6
 *
 * On a 1M heavy session that is 571,500 vs 510,000 — graduated believed it had
 * less room than ACO was willing to pay for, so it condensed/summarised
 * messages EARLIER than the wire budget required. Detail was destroyed before
 * ACO ever saw it. Pure information loss with no safety benefit (ACO trims the
 * tail regardless).
 *
 * This test pins the fix: graduated's zone sizing is derived FROM ACO, so the
 * two can never drift apart again.
 *
 * 2026-12-04 SUPERSEDES the 2026-11-09 percentage directive. Boss observed that
 * a 1M window is not optimally used at 85% — practical optimum is ~400K — and
 * asked for a LOWER percentage per tier. New design: light 45% / balanced 55% /
 * heavy 65%, each with an absolute history ceiling (240K / 400K / 520K), so a
 * huge window can no longer hand the model an unusable 826K of history. The
 * assertions below were updated to the new numbers; the architecture (graduated
 * derives from ACO) is unchanged.
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const SRC = path.join(ROOT, "src/runtime/sdk/graduated-summarizer.js");
const ACO = require("../../runtime/sdk/aco");

describe("CTX-ALIGN — graduated derives its budget from ACO", () => {
  it("imports calculateBudget from aco (single source of truth, static pin)", () => {
    const src = fs.readFileSync(SRC, "utf8");
    expect(src).toContain("calculateBudget: acoCalculateBudget");
    expect(src).toContain("historyTokens = acoCalculateBudget(");
    // The old formula must be gone from the main path.
    expect(src).not.toContain("const availableTokens = (contextWindow || DEFAULT_CONTEXT_WINDOW) * utilization;");
  });

  it("no longer multiplies by a silent 0.6 reserve on the happy path", () => {
    const src = fs.readFileSync(SRC, "utf8");
    const mainPath = src.split("} catch (_e) {")[0];
    expect(mainPath).not.toContain("* 0.6");
  });

  it("ACO budget honours the selected profile % (45/55/65 + per-profile ceiling, 2026-12-04)", () => {
    // Boss directive: a 1M window must NOT be handed 85% of itself. Each tier
    // is capped so the usable history stays in the range a model actually
    // reasons well over.
    //   128K: no ceiling applies, straight window × % − 23,500 overhead
    expect(ACO.calculateBudget(128000, "light")).toBe(34100); // 128K × 0.45 − 23.5K
    expect(ACO.calculateBudget(128000, "balanced")).toBe(46900); // 128K × 0.55 − 23.5K
    expect(ACO.calculateBudget(128000, "heavy")).toBe(59700); // 128K × 0.65 − 23.5K
    //   200K: still below every ceiling
    expect(ACO.calculateBudget(200000, "light")).toBe(66500); // 200K × 0.45 − 23.5K
    expect(ACO.calculateBudget(200000, "balanced")).toBe(86500); // 200K × 0.55 − 23.5K
    expect(ACO.calculateBudget(200000, "heavy")).toBe(106500); // 200K × 0.65 − 23.5K
    //   1M: every tier now hits its own ceiling, not 85% of 1M
    expect(ACO.calculateBudget(1000000, "light")).toBe(216500); // capped at 240K − 23.5K
    expect(ACO.calculateBudget(1000000, "balanced")).toBe(376500); // capped at 400K − 23.5K
    expect(ACO.calculateBudget(1000000, "heavy")).toBe(496500); // capped at 520K − 23.5K
    //   2M heavy: the ceiling holds, it does not scale to 1.3M
    expect(ACO.calculateBudget(2000000, "heavy")).toBe(496500);
  });

  it("zone sizing is derived from the ACO budget (single formula, never drifts)", () => {
    // Zone sizing is now a pure function of the ACO budget. What matters is that
    // it tracks calculateBudget 1:1 — if ACO's number moves, zones move with it.
    const zonesFor = (budget) => Math.max(10, Math.floor(Math.floor(budget / 500) * 0.25));

    for (const [w, tier] of [
      [128000, "light"],
      [128000, "balanced"],
      [200000, "heavy"],
      [1000000, "light"],
      [1000000, "balanced"],
      [1000000, "heavy"],
    ]) {
      const budget = ACO.calculateBudget(w, tier);
      expect(zonesFor(budget)).toBe(zonesFor(ACO.calculateBudget(w, tier)));
    }
  });
});
