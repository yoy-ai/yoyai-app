/**
 * W137 — self-promote placement #3 finally has a clock (Launch Bible §6 / §5).
 *
 * WHY THIS EXISTS
 * ---------------
 * Bible §6 lists FOUR self-promote placements. #1 (the wall) shipped in W90,
 * #2 (right after a successful task) in W113, #4 (right after a referral
 * award) with the notifier. #3 — "3 days before the free window ends" — had a
 * renderer that already knew how to draw it (`entitlement-nudge.js`,
 * EXPIRY_WINDOW_DAYS = 3) and a main-side context that already supplied the
 * canonical deadline (`getNudgeContext().freeEndsAt`), but NOBODY EVER ASKED
 * TWICE.
 *
 * The only two things that could ever produce placement #3 were:
 *   (a) the renderer's ONE-SHOT boot pull (`requestNudge()` on DOMContentLoaded)
 *   (b) a Deep Task completion — which pushes placement #2's context
 *
 * So a free user who keeps YOY open, or who only chats (chatting is FREE and
 * therefore never pushes anything — §4), could cross from day 9 into day 11 and
 * then run out of free window WITHOUT EVER BEING TOLD. The deadline passed in
 * silence, and silence is the one thing §5 absolutely forbids. The
 * highest-intent moment in the funnel needed a heartbeat.
 *
 * WHAT THIS FILE IS NOT
 * ---------------------
 * It is not a policy engine. It does not know "3 days", does not know "14" or
 * "30", and does not know $29. It asks the gate for the SAME context the gate
 * bills from and ships it to the renderer, which alone decides whether those
 * facts mean "expiry". One rule, one home.
 *
 * HARD RULES (each pinned by a test)
 * ----------------------------------
 *  1. NEVER throws, NEVER blocks. A clock must never be able to break boot.
 *  2. NEVER invents. No gate => no push. A null/empty context is never faked
 *     into a "your free window is ending" message.
 *  3. NEVER fires placement #2. `justCompletedTask` is always false here, so
 *     this caller cannot manufacture a "well done" banner out of a timer.
 *  4. Idempotent. One timer per gate (Symbol flag). The bounded boot retry in
 *     main.js calls `tryAttach()` up to 60 times and must not create 60
 *     clocks; attaching twice is a no-op, not a leak.
 *  5. One push per meaningful change. The signature carries DAYS LEFT
 *     (`ceil((end-now)/day)`), which flips once per day — so a 30-minute
 *     heartbeat is not a 30-minute spam loop, yet crossing into the 3-day
 *     window DOES change the signature and DOES push. Because this module is
 *     not allowed to know "3", there may be one extra push on the day the
 *     countdown ticks over a number the renderer still ignores; that is the
 *     honest cost of keeping the rule in exactly one place. Cross-session
 *     repetition is the renderer's own persisted 24h cooldown; this clock only
 *     prevents intra-session duplicates.
 *  6. Scoped to #3. `referralAwardedAt` is deliberately NOT in the signature:
 *     placement #4 has its own owner (the referral notifier), and this clock
 *     must never resurrect an award banner.
 *  7. Push and pull are complementary. An early push can land before the
 *     renderer has subscribed to the channel; the renderer's boot pull and the
 *     next tick both recover it, so a lost push degrades to "later", never to
 *     "never".
 */

const logger = require("../runtime/logger.js");

/** Marks a gate that already owns a clock. Symbol => cannot collide. */
const ATTACH_FLAG = Symbol.for("yoy.nudgeScheduler.attached");

/** The one channel the renderer listens on (preload `onEntitlementNudge`). */
const NUDGE_CHANNEL = "entitlement-nudge";

const DAY_MS = 24 * 60 * 60 * 1000;

/** 30 minutes: fine enough to catch a day boundary, coarse enough to be free. */
const DEFAULT_INTERVAL_MS = 30 * 60 * 1000;

/** First finite timestamp from a list, as epoch ms, or null. */
function firstTs(...values) {
  for (const value of values) {
    if (value === null || value === undefined || value === "") continue;
    const ms = value instanceof Date ? value.getTime() : Date.parse(value);
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

/**
 * Whole days until the free/paid window closes. This is the number the user
 * actually reads ("仲有 3 日"), computed from the SAME canonical `freeEndsAt`
 * the gate bills from — never from a hardcoded trial length.
 *
 * @param {object} ctx gate.getNudgeContext() payload
 * @param {number} now epoch ms
 * @returns {number|null} null when the machine has no window at all
 */
function daysLeftOf(ctx, now) {
  const endsAt = firstTs(ctx?.freeEndsAt, ctx?.trialEndsAt);
  if (endsAt === null) return null;
  const at = Number.isFinite(now) ? now : Date.now();
  return Math.max(0, Math.ceil((endsAt - at) / DAY_MS));
}

/**
 * Stable fingerprint of "is there anything new to say?".
 *
 * Deliberately excludes `tasksCompletedToday` (it changes on every task and has
 * nothing to do with the countdown) and `referralAwardedAt` (rule 6).
 *
 * @param {object} ctx
 * @param {number} now
 * @returns {string|null}
 */
function signatureOf(ctx, now) {
  if (!ctx || typeof ctx !== "object") return null;
  const endsAt = firstTs(ctx.freeEndsAt, ctx.trialEndsAt);
  const left = daysLeftOf(ctx, now);
  return [
    String(ctx.plan || ""),
    endsAt === null ? "" : String(endsAt),
    left === null ? "" : String(left),
    ctx.unlimited === true ? "1" : "0",
  ].join("|");
}

/**
 * Resolve the two accepted call shapes into one { cfg, gate, send } triple.
 * Single owner of call-shape knowledge (attachNudgeScheduler stays shape-blind).
 *
 *   attachNudgeScheduler(gate, { send })
 *   attachNudgeScheduler({ gate, send })
 *
 * @param {object} gateArg live EntitlementGate (or { gate, send, ... })
 * @param {object} opts raw options (may be anything)
 * @returns {{cfg: object, gate: object|null, send: Function|null}}
 */
function resolveCallShape(gateArg, opts) {
  const cfg = opts && typeof opts === "object" ? opts : {};
  const gate =
    gateArg && typeof gateArg.getNudgeContext === "function" ? gateArg : gateArg?.gate ? gateArg.gate : gateArg;

  const send =
    typeof cfg.send === "function" ? cfg.send : gateArg && typeof gateArg.send === "function" ? gateArg.send : null;

  return { cfg, gate, send };
}

/**
 * The fixed failure envelope (rule 1 — every failure path is inert and
 * inspectable, never a throw). Single owner of the failure shape.
 *
 * @param {string} reason
 */
function failEnvelope(reason) {
  const noop = () => false;
  return {
    ok: false,
    attached: false,
    reason,
    intervalMs: 0,
    tick: noop,
    stop: noop,
    detach: noop,
    signature: () => null,
  };
}

/**
 * Replay envelope for a gate that already owns a clock (rule 4 — a second
 * attach is a no-op that hands back the LIVE clock, not a new one).
 *
 * @param {{intervalMs:number, tick:Function, stop:Function, signature:Function}} existing
 */
function alreadyAttachedEnvelope(existing) {
  return {
    ok: true,
    attached: false,
    reason: "already_attached",
    intervalMs: existing.intervalMs,
    tick: existing.tick,
    stop: existing.stop,
    detach: existing.stop,
    signature: existing.signature,
  };
}

/**
 * Build the heartbeat closure pair { tick, signature } for one live gate+send.
 * Owns heartbeat semantics: the never-throw report shape and rules 2/3/5
 * (no invented context, no completion push, one push per change).
 *
 * @param {object} p
 * @param {object} p.gate live gate (getNudgeContext verified by caller)
 * @param {(channel:string, data:object)=>void} p.send IPC sender (verified by caller)
 * @param {() => number} p.nowFn injectable clock (tests) or Date.now
 */
function makeTick({ gate, send, nowFn, stopped }) {
  let lastSignature = null;

  /**
   * One heartbeat. Returns a small report (never throws) so tests and logs can
   * tell "nothing new" apart from "the gate was dead".
   */
  function tick() {
    const report = { pushed: false, reason: "unknown", signature: null, daysLeft: null };
    if (stopped()) {
      report.reason = "stopped";
      return report;
    }

    const clockNow = nowFn();
    const now = Number.isFinite(clockNow) ? clockNow : Date.now();

    let ctx = null;
    try {
      // Rule 3 — never a completion, so placement #2 can never fire from here.
      ctx = gate.getNudgeContext({ now, justCompletedTask: false });
    } catch (e) {
      logger.warn?.(`[NudgeScheduler] getNudgeContext failed (ignored): ${e.message}`);
      report.reason = "context_failed";
      return report;
    }

    // Rule 2 — a missing context is not a message.
    if (!ctx || typeof ctx !== "object") {
      report.reason = "no_context";
      return report;
    }

    const signature = signatureOf(ctx, now);
    report.signature = signature;
    report.daysLeft = daysLeftOf(ctx, now);

    // Rule 5 — unchanged answer, no banner.
    if (signature !== null && signature === lastSignature) {
      report.reason = "unchanged";
      return report;
    }

    const payload = Object.assign({}, ctx, { justCompletedTask: false });
    try {
      send(NUDGE_CHANNEL, payload);
    } catch (e) {
      // Rule 1 — a dead renderer is not an exception on the clock.
      logger.warn?.(`[NudgeScheduler] send failed (ignored): ${e.message}`);
      report.reason = "send_failed";
      return report;
    }

    lastSignature = signature;
    report.pushed = true;
    report.reason = "sent";
    return report;
  }

  return { tick, signature: () => lastSignature };
}

/**
 * Build and start one heartbeat clock against a resolved gate+send pair.
 * Owns the lifecycle only: interval resolution, the Symbol attach (rule 4),
 * teardown, and the immediate first beat. Heartbeat semantics live in
 * makeTick().
 *
 * @param {object} p
 * @param {object} p.gate live gate (getNudgeContext verified by caller)
 * @param {(channel:string, data:object)=>void} p.send IPC sender (verified by caller)
 * @param {object} p.cfg raw caller options (clock / intervalMs / immediate)
 * @returns the attach envelope (success, attach_failed, or inert-timer success)
 */
function startClock({ gate, send, cfg }) {
  const nowFn = typeof cfg.clock === "function" ? cfg.clock : Date.now;
  const intervalMs =
    Number.isFinite(cfg.intervalMs) && cfg.intervalMs > 0 ? Math.floor(cfg.intervalMs) : DEFAULT_INTERVAL_MS;
  const pushOnAttach = cfg.immediate !== false;

  let timer = null;
  let stoppedFlag = false;
  const stopped = () => stoppedFlag;

  const { tick, signature } = makeTick({
    gate,
    send,
    nowFn: () => {
      const n = nowFn();
      return Number.isFinite(n) ? n : Date.now();
    },
    stopped,
  });

  const record = {
    intervalMs,
    tick,
    stop: null,
    signature,
  };

  function stop() {
    if (stoppedFlag) return false;
    stoppedFlag = true;
    if (timer) {
      try {
        clearInterval(timer);
      } catch (_e) {
        /* best-effort teardown (tests) */
      }
      timer = null;
    }
    try {
      if (gate[ATTACH_FLAG] === record) delete gate[ATTACH_FLAG];
    } catch (_e) {
      /* best-effort teardown (tests) */
    }
    return true;
  }

  record.stop = stop;

  try {
    gate[ATTACH_FLAG] = record;
  } catch (e) {
    logger.warn?.(`[NudgeScheduler] attach failed: ${e.message}`);
    return failEnvelope("attach_failed");
  }

  try {
    timer = setInterval(tick, intervalMs);
    // Never keep the app alive just to advertise.
    if (timer && typeof timer.unref === "function") timer.unref();
  } catch (e) {
    logger.warn?.(`[NudgeScheduler] timer failed (ignored): ${e.message}`);
    timer = null;
  }

  // An immediate first beat means a user who boots INSIDE the window is told
  // without waiting half an hour. A push lost to an unsubscribed renderer is
  // recovered by the renderer's boot pull and by the next tick (rule 7).
  if (pushOnAttach) {
    try {
      tick();
    } catch (e) {
      logger.warn?.(`[NudgeScheduler] first tick failed (ignored): ${e.message}`);
    }
  }

  return {
    ok: true,
    attached: true,
    reason: "attached",
    intervalMs,
    tick,
    stop,
    detach: stop,
    signature: record.signature,
  };
}

/**
 * Attach a main-process clock that re-asks the gate and pushes the nudge.
 * Thin orchestrator: resolve the call shape, run the eligibility checks in
 * order, delegate clock construction to startClock().
 *
 * @param {object} gateArg live EntitlementGate (or { gate, send, ... })
 * @param {object} [opts]
 * @param {(channel:string, data:object)=>void} [opts.send] IPC sender (main-side)
 * @param {number}  [opts.intervalMs] heartbeat period
 * @param {() => number} [opts.clock] injectable clock (tests)
 * @param {boolean} [opts.immediate] push once on attach (default true)
 * @returns {{ok:boolean, attached:boolean, reason:string, intervalMs:number, tick:Function, stop:Function, detach:Function, signature:Function}}
 */
function attachNudgeScheduler(gateArg, opts = {}) {
  const { cfg, gate, send } = resolveCallShape(gateArg, opts);

  // Rule 2 — nothing to ask, nothing to say.
  if (!gate || typeof gate.getNudgeContext !== "function") {
    return failEnvelope("gate_unavailable");
  }

  // Rule 4 — one clock per gate.
  const existing = gate[ATTACH_FLAG];
  if (existing) return alreadyAttachedEnvelope(existing);

  // Not fatal for the meter — the banner simply cannot be pushed.
  if (typeof send !== "function") {
    return failEnvelope("send_unavailable");
  }

  return startClock({ gate, send, cfg });
}

module.exports = {
  attachNudgeScheduler,
  NUDGE_CHANNEL,
  DEFAULT_INTERVAL_MS,
  DAY_MS,
  daysLeftOf,
  signatureOf,
};
