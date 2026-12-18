/**
 * W159 — Pro Feature Gate (main-side, capability gates for Pro-only automation)
 * =============================================================================
 * Boss directive (2026-10-31): the four-stage funnel is
 *   0) download → use free instantly (no email, no CC)
 *   1) 14-day full Pro trial (email only, no CC)
 *   2) trial ends → Pro offer: 30-day card-trial + free cancellation
 *   3) no cancel → auto-bills $7.90/mo or $79/yr
 *
 * Unit ③ of mission m-mvvw90pj: AME / NightShift / media are the Pro selling
 * points. Media + AME labour are ALREADY metered by the Deep Task quota
 * (deep-task-classifier.js: generate/edit_image/video + mission tools). What
 * was missing is a CAPABILITY gate for the overnight automation itself:
 * a free user must not be able to ARM NightShift missions.
 *
 * This module answers exactly one question for callers (IPC/relay/runtime):
 * "is this Pro-only feature allowed for this user right now?" — with the same
 * trial/paid/free logic as the Deep Task quota (entitlements.evaluateAccess).
 *
 * HARD RULES (mirroring entitlement-gate.js):
 *   1. FAIL OPEN. Any internal error → allowed:true + reason:"fail_open".
 *      Gating a Pro user out of a paid feature because of OUR bug is worse
 *      than giving an automation away once.
 *   2. NEVER invents. No trial context → cannot claim "trial". Callers pass
 *      what accountManager already owns; nothing is guessed.
 *   3. Pure decision, no side effects. The caller decides what to show when
 *      allowed:false (the renderer already has the wall + nudge machinery).
 *   4. Unknown features are NOT gated (returns allowed:true, reason:"unknown").
 *      Only features listed in entitlements.PRO_FEATURES require Pro.
 */

const { evaluateFeature, resolveTier, PRO_FEATURES } = require("./entitlements.js");

class ProFeatureGate {
  /**
   * @param {object} [opts]
   * @param {object} [opts.accountManager]  needs getTier() and, ideally,
   *   getTrialStartedAt() / getBonusDays(); every part is optional so tests
   *   and early boot can inject a minimal object.
   * @param {() => number} [opts.clock]     injectable clock (tests)
   */
  constructor(opts = {}) {
    this.accountManager = opts.accountManager || null;
    this._clock = typeof opts.clock === "function" ? opts.clock : () => Date.now();
  }

  _context() {
    const am = this.accountManager;
    if (!am) return { tier: "free", trialStartedAt: null, bonusDays: 0 };
    // getTier errors DELIBERATELY propagate -> canUse catches -> fail_open
    // (hard rule 1: never strand a paying user behind our own hiccup).
    const tier = am.getTier() || "free";
    let trialStartedAt = null;
    try {
      trialStartedAt = am.getTrialStartedAt?.() || null;
    } catch (_) {
      trialStartedAt = null; // intentional: fail open — an unreadable trial start must not block a paid user
    }
    let bonusDays = 0;
    try {
      bonusDays = Number(am.getBonusDays?.()) || 0;
    } catch (_) {
      bonusDays = 0; // intentional: fail open — burn-in bonus degrades to 0, never to a crash
    }
    return { tier, trialStartedAt, bonusDays };
  }

  /**
   * Decision for one feature.
   * @param {string} feature  e.g. "nightshift"
   * @returns {{allowed: boolean, reason: string, feature: string, trialDaysLeft: number}}
   */
  canUse(feature) {
    try {
      if (typeof feature !== "string" || !PRO_FEATURES.has(feature.trim().toLowerCase())) {
        return { allowed: true, reason: "unknown", feature: String(feature), trialDaysLeft: 0 };
      }
      const ctx = this._context();
      const decision = evaluateFeature({
        feature,
        tier: ctx.tier,
        trialStartedAt: ctx.trialStartedAt,
        bonusDays: ctx.bonusDays,
        now: this._clock(),
      });
      return {
        allowed: decision.allowed,
        reason: decision.reason,
        feature: feature.trim().toLowerCase(),
        trialDaysLeft: decision.trialDaysLeft || 0,
      };
    } catch (_) {
      // intentional: HARD RULE 1 — fail open, never strand a paying user.
      return { allowed: true, reason: "fail_open", feature: String(feature), trialDaysLeft: 0 };
    }
  }

  /** Convenience for callers that want a one-line guard. */
  isPro() {
    try {
      return resolveTier(this._context().tier) === "pro";
    } catch (_) {
      return true; // fail open
    }
  }
}

module.exports = { ProFeatureGate };
