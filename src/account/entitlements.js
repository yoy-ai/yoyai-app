/**
 * YOY Developer: Entitlements
 *
 * The pricing model in one place. Pure functions — no I/O, no Electron, no
 * network — so the same logic runs in main, renderer and tests.
 *
 * Launch Bible v2.0 (§2, §3, §5):
 *   Free : unlimited chat / writing / research
 *          + 14 days of FULL access (unlimited Deep Tasks) from first run
 *          + after the clock: FREE_DAILY_DEEP_TASK_LIMIT Deep Tasks per day
 *   Pro  : $7.90/mo or $79/yr — unlimited Deep Tasks, BYOK any model
 *          + Pro-only automation features: AME / NightShift / media engine
 *            (W159 feature gate — Boss directive: NightShift sells Pro, chat
 *             is free; media + AME already metered via deep-task quota)
 *
 * Grandfathering: legacy tiers ("beta", "ultimate", "family", "pro_family")
 * all resolve to "pro" so nobody who already pays or already had beta access
 * loses capability. The new model only ever *adds* two buckets.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

const FREE_DAILY_DEEP_TASK_LIMIT = 5;
const FULL_TRIAL_DAYS = 14;
const REFERRAL_BONUS_DAYS = 14;
const REFERRAL_YEARLY_CAP = 6;
const PROMO_TRIAL_DAYS = 30;

const PRO_MONTHLY_USD = 7.9;
const PRO_ANNUAL_USD = 79;

/**
 * EARLY ACCESS (Boss directive 2026-12-02): the app ships free while we build
 * the user base — no trial clock, no quota, no paywall, no upsell surfaces.
 * The whole Launch Bible billing skeleton stays in the repo, dormant; every
 * early-access branch fails OPEN to "everything works, nothing sells".
 * Set YOY_EARLY_ACCESS=0 (or "false"/"off") to bring the billing path back —
 * the test suite pins that env so legacy suites keep exercising paid logic.
 */
function isEarlyAccess() {
  const v = String((process.env && process.env.YOY_EARLY_ACCESS) || "")
    .trim()
    .toLowerCase();
  return v !== "0" && v !== "false" && v !== "off";
}

/** Legacy + current tier strings that mean "paid / unlimited". */
const PAID_TIERS = new Set(["pro", "beta", "ultimate", "pro_family", "ultimate_family", "family", "team"]);

/**
 * W159 — Pro-only automation features (Launch Bible §3: NightShift sells Pro).
 * Chat/media/AME labour stays metered by the Deep Task quota; these gates are
 * CAPABILITY gates, not usage gates: free users keep the 3-choice wall path
 * for media (quota), but cannot ARMS overnight automation without Pro.
 */
const PRO_FEATURES = new Set(["nightshift", "daybreak", "overchain"]);

/**
 * Normalise any tier string the app might hold into the two-tier model.
 * @param {string|undefined|null} tier
 * @returns {"free"|"pro"}
 */
function resolveTier(tier) {
  if (typeof tier !== "string") return "free";
  const t = tier.trim().toLowerCase();
  if (!t) return "free";
  if (PAID_TIERS.has(t)) return "pro";
  return "free";
}

/**
 * Trial end timestamp given a start + accumulated promo bonus days.
 * @param {Date|string|number} startedAt
 * @param {number} [bonusDays]
 * @returns {Date}
 */
function computeTrialEnd(startedAt, bonusDays = 0) {
  const start = new Date(startedAt).getTime();
  const base = Number.isFinite(start) ? start : Date.now();
  const days = Number.isFinite(bonusDays) && bonusDays > 0 ? bonusDays : 0;
  return new Date(base + (FULL_TRIAL_DAYS + days) * DAY_MS);
}

/**
 * Add referral bonus days to an existing expiry.
 * Extends from whichever is later: now (if already expired) or the current
 * expiry — so a bonus is never swallowed by an expired clock.
 * @param {Date|string|number|null} currentEnd
 * @param {number} [days]
 * @param {number} [now]
 * @returns {Date}
 */
function extendAccess(currentEnd, days = REFERRAL_BONUS_DAYS, now = Date.now()) {
  const cur = currentEnd ? new Date(currentEnd).getTime() : NaN;
  const base = Number.isFinite(cur) && cur > now ? cur : now;
  return new Date(base + days * DAY_MS);
}

/**
 * The one decision the whole app asks: what can this user do right now?
 *
 * @param {object} input
 * @param {string} input.tier              raw tier string from profile/subscription
 * @param {Date|string|number} [input.trialStartedAt] first-run timestamp (machine-bound)
 * @param {number} [input.bonusDays]       accumulated referral/promo days
 * @param {number} [input.consumedToday]   Deep Tasks already charged today
 * @param {number} [input.dailyLimit]      override (tests)
 * @param {number} [input.now]             override clock (tests)
 * @returns {{
 *   tier: "free"|"pro",
 *   unlimited: boolean,
 *   reason: "paid"|"trial"|"free_quota"|"free_exhausted",
 *   limit: number|null,
 *   used: number,
 *   remaining: number|null,
 *   trialEndsAt: string|null,
 *   trialDaysLeft: number,
 * }}
 */
function evaluateAccess(input = {}) {
  const now = Number.isFinite(input.now) ? input.now : Date.now();
  const tier = resolveTier(input.tier);
  const limit = Number.isFinite(input.dailyLimit) ? input.dailyLimit : FREE_DAILY_DEEP_TASK_LIMIT;
  const used = Number.isFinite(input.consumedToday) && input.consumedToday > 0 ? Math.floor(input.consumedToday) : 0;

  const hasTrialStart = input.trialStartedAt !== undefined && input.trialStartedAt !== null;
  // BONUS ANCHOR (W115 fix). Bonus days must be measured from the moment the
  // award happens, NEVER from the original trial start. A user 60 days past
  // their window who is awarded 14 days today would otherwise get an expiry 32
  // days in the PAST - a reward that grants nothing. That is exactly the user
  // the limit wall offers "+14 days" to (Bible §6), so the promise must be real.
  // `bonusUntil` is an ABSOLUTE timestamp captured at award time (see
  // DeepTaskCounter.addBonusDays), so the expiry can never slide with `now`.
  const baseEnd = hasTrialStart ? computeTrialEnd(input.trialStartedAt, 0) : null;
  let bonusEnd = Number.isFinite(input.bonusUntil) ? input.bonusUntil : null;
  if (bonusEnd === null && Number.isFinite(input.bonusDays) && input.bonusDays > 0 && hasTrialStart) {
    // Legacy ledger with no absolute anchor: keep the old start-anchored maths
    // so already-stored state resolves exactly as it did before this fix.
    bonusEnd = computeTrialEnd(input.trialStartedAt, input.bonusDays).getTime();
  }
  const endMs = Math.max(baseEnd ? baseEnd.getTime() : -Infinity, bonusEnd === null ? -Infinity : bonusEnd);
  const trialEnds = Number.isFinite(endMs) ? new Date(endMs) : null;
  const trialDaysLeft = trialEnds ? Math.max(0, Math.ceil((trialEnds.getTime() - now) / DAY_MS)) : 0;

  if (tier === "pro") {
    return {
      tier,
      unlimited: true,
      reason: "paid",
      limit: null,
      used,
      remaining: null,
      trialEndsAt: trialEnds ? trialEnds.toISOString() : null,
      trialDaysLeft,
    };
  }

  // Free tier, still inside the full-access window.
  if (trialEnds && trialEnds.getTime() > now) {
    return {
      tier,
      unlimited: true,
      reason: "trial",
      limit: null,
      used,
      remaining: null,
      trialEndsAt: trialEnds.toISOString(),
      trialDaysLeft,
    };
  }

  const remaining = Math.max(0, limit - used);
  return {
    tier,
    unlimited: false,
    reason: remaining > 0 ? "free_quota" : "free_exhausted",
    limit,
    used,
    remaining,
    trialEndsAt: trialEnds ? trialEnds.toISOString() : null,
    trialDaysLeft: 0,
  };
}

/**
 * W159 — is this Pro-only automation feature unlocked right now?
 * Trial and paid Pro both open it; free-after-trial does not.
 *
 * @param {object} input
 * @param {string} input.feature          "nightshift" | "daybreak" | "overchain"
 * @param {string} input.tier             raw tier string
 * @param {Date|string|number} [input.trialStartedAt]
 * @param {number} [input.bonusDays]
 * @param {number} [input.now]
 * @returns {{allowed: boolean, reason: "pro"|"trial"|"free", trialDaysLeft: number}}
 */
function evaluateFeature({ feature, tier, trialStartedAt, bonusDays = 0, now = Date.now() } = {}) {
  const nowMs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const isProTier = resolveTier(tier) === "pro";
  let trialEnds = null;
  if (trialStartedAt && !isProTier) {
    try {
      trialEnds = computeTrialEnd(trialStartedAt, bonusDays);
    } catch (_) {
      trialEnds = null; // intentional: unparseable trial start means no trial — never invent free Pro time
    }
  }
  const inTrial = !!(trialEnds && trialEnds.getTime() > nowMs);
  if (isProTier) {
    return { allowed: true, reason: "pro", trialDaysLeft: 0 };
  }
  if (inTrial) {
    return {
      allowed: true,
      reason: "trial",
      trialDaysLeft: Math.max(0, Math.ceil((trialEnds.getTime() - nowMs) / DAY_MS)),
    };
  }
  return { allowed: false, reason: "free", trialDaysLeft: 0 };
}

/**
 * Human-facing copy. Kept here so main, renderer and email all say the same
 * thing. Cantonese to match the product voice; callers may override.
 */
function describeAccess(access) {
  if (!access) return "";
  if (access.reason === "paid") return "Pro — 無限任務";
  if (access.reason === "trial") return `全能力試用中 — 仲有 ${access.trialDaysLeft} 日`;
  if (access.reason === "free_quota") return `今日仲有 ${access.remaining} 個任務`;
  return "今日任務額度用完";
}

module.exports = {
  DAY_MS,
  FREE_DAILY_DEEP_TASK_LIMIT,
  FULL_TRIAL_DAYS,
  REFERRAL_BONUS_DAYS,
  REFERRAL_YEARLY_CAP,
  PROMO_TRIAL_DAYS,
  PRO_FEATURES,
  PRO_MONTHLY_USD,
  PRO_ANNUAL_USD,
  isEarlyAccess,
  resolveTier,
  evaluateFeature,
  computeTrialEnd,
  extendAccess,
  evaluateAccess,
  describeAccess,
};
