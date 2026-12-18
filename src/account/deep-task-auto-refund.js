/**
 * YOY Developer: Deep Task auto-refund (W119)
 *
 * WHY THIS EXISTS
 * Launch Bible v1.0 §4 locks one promise: **"YOY's own error → auto-refund 1."**
 * Trust > revenue. Charging a user a Deep Task for OUR crash is the single most
 * expensive thing this product can do.
 *
 * Until now that promise was structurally unkeepable, and nobody could see it:
 *   - `DeepTaskCounter.refund()` and `refundCapped()` were correct.
 *   - `EntitlementGate.refund()` / `.refundCapped()` were correct.
 *   - An IPC channel `entitlement-refund-capped` was exposed to the renderer.
 *   - `ToolExecutor.refundDeepTask()` existed on the main-process object…
 *     …and had ZERO callers. Dead code.
 *
 * So a refund could only ever happen if the RENDERER noticed a failure and
 * chose to ask for one. The main process — the thing that actually knows a turn
 * died — never settled the bill. On a failed task the user silently lost 1 of
 * their 5 daily Deep Tasks. §4 was a lie in the only path that matters.
 *
 * WHAT THIS MODULE IS
 * The missing settlement step. Given a failed turn it decides whether the
 * failure was ours, refunds through the existing gate (never inventing pricing
 * logic), and ALWAYS returns a human notice so the UI can speak (Bible §5:
 * never go silent).
 *
 * DESIGN RULES
 *   1. Display/settlement only — no pricing arithmetic lives here. The counter
 *      stays the single source of truth for quota.
 *   2. Fail-open and never-throw: a broken refund must never break a turn or
 *      mask the original error.
 *   3. Never double-refund: the counter already guards `u.refunded`, and we
 *      stop at the first successful refund attempt.
 *   4. Cap-aware: a unit closed by the 20-min/150-action cap cannot be reached
 *      by `refund()` (it only touches open units), so we fall through to
 *      `refundCapped()` — otherwise the promise dies exactly when it matters.
 *   5. Explicit user aborts are NOT refunded — the user chose to stop.
 */

const logger = require("../runtime/logger.js");

/** Failures we must never treat as our fault. */
const USER_ABORT_CODES = new Set(["USER_ABORT", "ABORT_ERR", "ABORTED", "USER_CANCELLED", "USER_CANCELED"]);

const USER_ABORT_RE =
  /stopped by user|aborted by user|user (?:cancel|abort|stop)|cancel+ed by (?:the )?user|task stopped by user/i;

/**
 * Classify a failed turn.
 *
 * Default is deliberately `yoy_error` (refundable): a turn that throws is, in
 * practice, our failure — model/provider crash, tool crash, unhandled path.
 * The codebase's own stance is "trust > revenue", so an ambiguous failure
 * favours the user. We carve out only what is provably not ours.
 *
 * @returns {{kind: "user_abort"|"user_error"|"yoy_error", refundable: boolean, reason: string}}
 */
function classifyFailure(error) {
  if (!error) return { kind: "yoy_error", refundable: true, reason: "unknown_failure" };

  const code = typeof error.code === "string" ? error.code.toUpperCase() : "";
  const name = typeof error.name === "string" ? error.name : "";
  const message = typeof error.message === "string" ? error.message : "";

  // (a) The user pressed Stop. Not our error, and they did burn the work.
  if (
    error.userAborted === true ||
    error.userCancelled === true ||
    error.userCanceled === true ||
    USER_ABORT_CODES.has(code) ||
    (name === "AbortError" && error.cause !== "timeout" && !/timeout|timed out/i.test(message)) ||
    USER_ABORT_RE.test(message)
  ) {
    return { kind: "user_abort", refundable: false, reason: "user_abort" };
  }

  // (b) Explicitly flagged as the caller's own mistake.
  if (error.userError === true) {
    return { kind: "user_error", refundable: false, reason: "user_error" };
  }

  // (c) Everything else: our problem, our cost.
  return {
    kind: "yoy_error",
    refundable: true,
    reason: code ? `yoy_error:${code}` : name ? `yoy_error:${name}` : "yoy_error",
  };
}

/**
 * Resolve a gate from whatever the caller has: a gate itself, or a
 * ToolExecutor exposing `_getEntitlementGate()` (the real main-process shape).
 * Returns null when nothing usable is present (fail-open).
 */
function resolveGate(target) {
  if (!target) return null;
  try {
    if (typeof target.refund === "function" || typeof target.refundCapped === "function") {
      return target;
    }
    if (typeof target._getEntitlementGate === "function") {
      const gate = target._getEntitlementGate();
      return gate || null;
    }
    if (typeof target.getEntitlementGate === "function") {
      const gate = target.getEntitlementGate();
      return gate || null;
    }
  } catch (e) {
    logger.warn?.(`[DeepTaskAutoRefund] gate resolve failed: ${e.message}`);
  }
  return null;
}

/** Human notice. Bible §5: never silent, always actionable, never a raw error. */
function buildRefundNotice(result) {
  const refunded = result && Number.isFinite(result.refunded) ? result.refunded : 0;
  const kind = result?.kind;

  if (refunded > 0) {
    return "呢個任務係我出錯，已經退返 1 個 Deep Task 額度你，唔會白扣。要我再試一次就話我知。";
  }
  if (kind === "user_abort") {
    return "你叫停咗呢個任務，所以照計咗 1 個 Deep Task（工作已經開始過）。想繼續就再同我講。";
  }
  if (kind === "user_error") {
    return "呢個任務收咗 1 個 Deep Task。如果你覺得唔應該扣，話我知，我幫你查。";
  }
  return "呢個任務冇成功，但我退唔到額度（記錄唔喺今日嘅用量入面）。唔會白扣你第二次。";
}

/**
 * Settle a failed Deep Task turn.
 *
 * Never throws. Returns a plain result the caller can log, surface, or ignore.
 *
 * @param {object} target gate or ToolExecutor
 * @param {{taskKey?: string, error?: Error, now?: number, notice?: boolean}} opts
 * @returns {{refunded: number, used: number|null, kind: string, reason: string,
 *            attempted: boolean, notice: string}}
 */
function settleFailedTurn(target, opts = {}) {
  const safe = {
    refunded: 0,
    used: null,
    kind: "yoy_error",
    reason: "unknown_failure",
    attempted: false,
    notice: "",
  };

  let classified;
  try {
    classified = classifyFailure(opts.error);
  } catch (e) {
    // Degrade to refundable (trust > revenue) — but the classifier crashing is
    // itself a defect worth hearing about, not swallowing (Bible §5).
    logger.warn?.(`[DeepTaskAutoRefund] classifyFailure crashed, degrading to refundable: ${e.message}`);
    classified = { kind: "yoy_error", refundable: true, reason: "classify_failed" };
  }
  safe.kind = classified.kind;
  safe.reason = classified.reason;

  if (!classified.refundable) {
    if (opts.notice !== false) safe.notice = buildRefundNotice(safe);
    return safe;
  }

  const gate = resolveGate(target);
  if (!gate) {
    if (opts.notice !== false) safe.notice = buildRefundNotice(safe);
    return safe;
  }

  const taskKey = opts.taskKey;
  const reason = "yoy_error";

  // 1) An OPEN unit — the normal case. This is the honest refund path.
  try {
    if (typeof gate.refund === "function") {
      safe.attempted = true;
      const r = gate.refund(taskKey, reason);
      if (r && Number.isFinite(r.refunded)) {
        safe.refunded = r.refunded;
        safe.used = Number.isFinite(r.used) ? r.used : null;
      }
    }
  } catch (e) {
    logger.warn?.(`[DeepTaskAutoRefund] refund failed: ${e.message}`);
  }

  // 2) A unit the 20-min / 150-action cap already closed. `refund()` cannot
  //    reach it, so without this step §4 dies exactly when a task times out.
  if (safe.refunded === 0) {
    try {
      if (typeof gate.refundCapped === "function") {
        safe.attempted = true;
        const r = gate.refundCapped(taskKey, "yoy_error");
        if (r && Number.isFinite(r.refunded)) {
          safe.refunded = r.refunded;
          safe.used = Number.isFinite(r.used) ? r.used : null;
        }
      }
    } catch (e) {
      logger.warn?.(`[DeepTaskAutoRefund] refundCapped failed: ${e.message}`);
    }
  }

  if (safe.refunded > 0) {
    logger.info?.(`[DeepTaskAutoRefund] refunded ${safe.refunded} deep task(s): ${safe.reason}`);
  }

  if (opts.notice !== false) safe.notice = buildRefundNotice(safe);
  return safe;
}

/**
 * Run a turn; if it throws, settle the bill then re-throw the ORIGINAL error.
 *
 * This is the seam `Agent.run()` uses. The original error is always preserved —
 * a settlement problem must never change what the user/caller sees.
 *
 * @param {object} target gate or ToolExecutor
 * @param {Function} fn async turn body
 * @param {{taskKey?: string, now?: number, onSettled?: Function}} opts
 */
async function withAutoRefund(target, fn, opts = {}) {
  try {
    return await fn();
  } catch (error) {
    let settlement = null;
    try {
      settlement = settleFailedTurn(target, {
        taskKey: opts.taskKey,
        error,
        now: opts.now,
      });
      if (typeof opts.onSettled === "function") {
        try {
          opts.onSettled(settlement, error);
        } catch (e) {
          // An observer must never break the rethrow — but a broken notice /
          // telemetry hook must be heard, not silently dropped (Bible §5).
          logger.warn?.(`[DeepTaskAutoRefund] onSettled observer failed: ${e.message}`);
        }
      }
    } catch (e) {
      // Fail-open: settlement problems are not the user's problem — but if this
      // ever fires, the §4 refund promise just died invisibly (user paid, no
      // refund, no notice). That must be heard (Bible §5), never silent.
      logger.warn?.(`[DeepTaskAutoRefund] settlement failed, refund NOT delivered: ${e.message}`);
    }
    try {
      if (error && typeof error === "object" && settlement && settlement.refunded > 0) {
        // Visible to outer layers/UI without changing control flow.
        error.deepTaskRefund = {
          refunded: settlement.refunded,
          used: settlement.used,
          notice: settlement.notice,
        };
      }
    } catch (_e) {
      /* frozen error object — ignore */
      console.warn(`[DeepTaskAutoRefund] error annotate skipped: ${String(_e?.message).slice(0, 100)}`);
    }
    throw error;
  }
}

module.exports = {
  classifyFailure,
  resolveGate,
  buildRefundNotice,
  settleFailedTurn,
  withAutoRefund,
};
