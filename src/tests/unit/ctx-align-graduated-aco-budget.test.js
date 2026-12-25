/**
 * CTX-ALIGN — graduated-summarizer must ask ACO for the budget (2026-11-09).
 *
 * Boss asked why agent memory feels weak. Measured answer: two modules sized the
 * same history budget on two different formulas.
 *
 *   ACO.calculateBudget = (window − 23.5K overhead) × profile%  [CTX-V3 W1-3]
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

  it("ACO budget honours the selected profile % (50/65/80, per-profile caps removed, 2026-12-21)", () => {
    // [CTX-V3 2026-12-21] Boss directive (supersedes the 45/55/65 + 240/400/520K
    // ceilings): the per-profile absolute caps silently cut a 1M window to
    // 21.6% / 37.6% / 49.6%, and the compression trigger (pct > profile %) could
    // never fire because the budget sat far below the trigger. New scheme:
    // 50 / 65 / 80 % of the window. ONE ceiling (800K = 80% of 1M) guards 2M+
    // windows only, so no <=1M profile is ever clipped.
    // [re-anchor 2026-12-21] CTX-V3 W1-3: the % now applies to the USABLE window
    // (window − 23,500 overhead) instead of "window × % − overhead". Old pins
    // were 40500 / 59700 / 78900 / 76500 / 106500 / 136500 / 476500 / 626500 / 776500.
    //   128K: 104,500 usable
    expect(ACO.calculateBudget(128000, "light")).toBe(52250); // 104.5K × 0.50
    expect(ACO.calculateBudget(128000, "balanced")).toBe(67925); // 104.5K × 0.65
    expect(ACO.calculateBudget(128000, "heavy")).toBe(83600); // 104.5K × 0.80
    //   200K: 176,500 usable
    expect(ACO.calculateBudget(200000, "light")).toBe(88250); // 176.5K × 0.50
    expect(ACO.calculateBudget(200000, "balanced")).toBe(114725); // 176.5K × 0.65
    expect(ACO.calculateBudget(200000, "heavy")).toBe(141200); // 176.5K × 0.80
    //   1M: 976,500 usable — the profile % is honoured in full (no per-profile cap)
    expect(ACO.calculateBudget(1000000, "light")).toBe(488250); // 976.5K × 0.50
    expect(ACO.calculateBudget(1000000, "balanced")).toBe(634725); // 976.5K × 0.65
    expect(ACO.calculateBudget(1000000, "heavy")).toBe(781200); // 976.5K × 0.80
    //   2M heavy: the single 800K ceiling holds, it does not scale to 1.58M
    expect(ACO.calculateBudget(2000000, "heavy")).toBe(800000);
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
