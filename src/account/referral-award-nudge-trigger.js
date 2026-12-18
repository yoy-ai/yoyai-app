/**
 * W154 — Referral-award nudge trigger (Launch Bible §6, self-promote placement #4).
 *
 * WHY THIS EXISTS
 * ---------------
 * Bible §6 lists FOUR self-promote placements:
 *   1. the wall                          -> W88/W89/W90 (entitlement-meter.js)
 *   2. right after a successful task     -> W113 (deep-task-nudge-trigger.js)
 *   3. 3 days before the free window ends-> W137 (nudge-scheduler.js)
 *   4. right after receiving an award    -> THIS FILE
 *
 * Placement #4 was the last one with a renderer that could already draw it and
 * a gate that already supplied the fact it needs, but NO production caller:
 *
 *   - `entitlement-nudge.js` selects `award` first (precedence in
 *     `selectPlacement()`), on `now - referralAwardedAt < 1 day`.
 *   - `entitlement-gate.getNudgeContext()` has always returned
 *     `referralAwardedAt` (from `referral.getLastAwardedAt()`).
 *   - `nudge-scheduler.js` DELIBERATELY excludes `referralAwardedAt` from its
 *     signature (its rule 6) because it is scoped to placement #3.
 *
 * So nothing ever pushed a payload carrying a *fresh* `referralAwardedAt`. The
 * single happiest moment in the referral loop — the instant a reward actually
 * lands — stayed silent, which is the one thing §5 forbids.
 *
 * WHY WE HOOK `referral.recordFriendCompletion`
 * --------------------------------------------
 * That is the ONE production signal for "this machine just received (or was
 * refused) a referral award". It is the same function that decides the payout,
 * so the banner and the money can never disagree about whether something
 * happened. Nothing here invents a second notion of "awarded".
 *
 * HARD RULES (each pinned by a test in w154)
 * ------------------------------------------
 *  1. NEVER throws, NEVER blocks. The award path must complete untouched and
 *     its return value must pass through VERBATIM — a referral bug may never
 *     fail the caller that pays the user.
 *  2. NOTHING is decided here. No price, no quota, no trial length, no cap, no
 *     "is this fresh". The payload is `gate.getNudgeContext()` verbatim; the
 *     renderer alone owns "1 day" and every word of copy.
 *  3. NEVER celebrate a refusal. `awarded !== true` (cap, same-IP hold,
 *     self-referral, already-awarded) produces NO banner — a "well done" over a
 *     held award would be a lie, and referral-notifier already speaks honestly.
 *  4. NO PROOF, NO PUSH. If the gate cannot supply `referralAwardedAt`, we skip
 *     rather than fake a timestamp — inventing "you just earned" is exactly the
 *     pricing drift this workstream forbids.
 *  5. Idempotent per referral instance (Symbol flag). A double boot path must
 *     not double-push. A dead `send` degrades to "no banner", never a throw.
 */

const logger = require("../runtime/logger.js");
const { makeNudgeDetach } = require("./nudge-detach-owner.js");

/** Marks a referral manager that already carries the wrapper. */
const ATTACH_FLAG = Symbol.for("yoy.referralAwardNudge.attached");

/** The one channel the renderer listens on (`onEntitlementNudge`). */
const NUDGE_CHANNEL = "entitlement-nudge";

/** Structured, non-throwing failure (keeps call sites branch-free). */
function fail(reason) {
  return { ok: false, attached: false, reason, detach: () => false };
}

/**
 * Attach the placement-#4 nudge emitter to a live referral manager + gate.
 *
 * @param {object} opts
 * @param {object} opts.referral  live ReferralManager (required)
 * @param {object} opts.gate      live EntitlementGate (required, for context)
 * @param {(channel:string, data:object)=>void} opts.send  main-side IPC sender
 * @param {() => number} [opts.clock]
 * @returns {{ok:boolean, attached:boolean, reason:string, detach:Function}}
 */
function attachReferralAwardNudge(opts = {}) {
  const referral = opts.referral;
  const gate = opts.gate;
  const detachNoop = () => false;

  if (!referral || typeof referral.recordFriendCompletion !== "function") {
    return fail("referral_unavailable");
  }
  if (!gate || typeof gate.getNudgeContext !== "function") {
    return fail("gate_unavailable");
  }
  if (referral[ATTACH_FLAG]) {
    return { ok: true, attached: false, reason: "already_attached", detach: detachNoop };
  }
  if (typeof opts.send !== "function") {
    // Not fatal: rewards still pay, the banner simply cannot be pushed.
    return fail("send_unavailable");
  }

  const original = referral.recordFriendCompletion;
  const clock = typeof opts.clock === "function" ? opts.clock : Date.now;
  const send = opts.send;

  function wrappedRecordFriendCompletion(input) {
    // 1. The payout decision FIRST and untouched — identical return contract.
    const result = original.call(referral, input);

    // 2. Rule 3 — only a genuine award earns a celebration.
    try {
      if (!result || result.awarded !== true) return result;
      if (typeof gate.getNudgeContext !== "function") return result;

      const now = input && Number.isFinite(input.now) ? input.now : clock();
      const ctx = gate.getNudgeContext({ now, justCompletedTask: false });
      if (!ctx || typeof ctx !== "object") return result;

      // Rule 4 — no proof of an award timestamp means no banner.
      if (!ctx.referralAwardedAt) {
        logger.warn?.("[ReferralAwardNudge] skipped: gate supplied no referralAwardedAt");
        return result;
      }

      // Explicitly not a completion, so placement #2 can never fire from here.
      const payload = Object.assign({}, ctx, {
        justCompletedTask: false,
        justAwardedReferral: true,
      });

      try {
        send(NUDGE_CHANNEL, payload);
      } catch (e) {
        // Rule 1 — a dead renderer is not an exception on the payout path.
        logger.warn?.(`[ReferralAwardNudge] send failed (ignored): ${e.message}`);
      }
    } catch (e) {
      logger.warn?.(`[ReferralAwardNudge] context skipped: ${e.message}`);
    }

    return result;
  }

  try {
    referral.recordFriendCompletion = wrappedRecordFriendCompletion;
    referral[ATTACH_FLAG] = { detach: null };
  } catch (e) {
    logger.warn?.(`[ReferralAwardNudge] attach failed: ${e.message}`);
    return fail("attach_failed");
  }

  const detach = makeNudgeDetach(referral, ATTACH_FLAG, "recordFriendCompletion", original);

  return { ok: true, attached: true, reason: "attached", detach };
}

module.exports = {
  ATTACH_FLAG,
  NUDGE_CHANNEL,
  attachReferralAwardNudge,
};
