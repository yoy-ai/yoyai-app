/**
 * NightShift — Intake & Guard Rails (pure logic, zero timers, fully testable)
 *
 * ─────────────────────────────────────────────────────────────────────────
 * BOSS DIRECTIVE (2026-10-30, verbatim intent):
 *   "你瞓覺嗰 8 個鐘，變成有產出嘅 8 個鐘。" — user 瞓前一鍵批准，
 *   YOY 通宵跑清楚列明嘅 mission，朝早 Daybreak Report 交貨。
 *   Production feature，唔等 trust build-up。
 * ─────────────────────────────────────────────────────────────────────────
 *
 * Trigger model (T1–T3) evaluated by shouldOffer():
 *   T1 user says goodnight            → offer immediately (explicit)
 *   T2 idle + pending work in window  → offer at most ONCE per night
 *   T3 mid-work handoff (evening)     → offer once, after user stepped away
 *   Quiet hours 00:00–07:00           → NEVER offer (silent mode)
 *   Decline                           → proactive offers muted until morning
 *                                       (explicit goodnight still honoured)
 *
 * Everything here is a pure function of (state, now, opts) so the runtime
 * can wire real triggers without this file knowing about clocks or IPC.
 */

const QUIET_START_HOUR = 0; // 00:00
const QUIET_END_HOUR = 7; // 07:00
const DEFAULT_WINDOW_START_HOUR = 21; // T2/T3 offer window from 21:00
const DEFAULT_WINDOW_END_HOUR = 24; // ...until midnight
const MUTE_KEY = "mutedUntil";

/** Is `date` inside the quiet window (never offer)? */
function isQuietHour(date, opts = {}) {
  const start = Number.isFinite(opts.quietStartHour) ? opts.quietStartHour : QUIET_START_HOUR;
  const end = Number.isFinite(opts.quietEndHour) ? opts.quietEndHour : QUIET_END_HOUR;
  const h = date.getHours();
  if (start <= end) return h >= start && h < end;
  return h >= start || h < end; // wraps midnight
}

/** Night-key for "once per night" idempotency (local date, YYYY-MM-DD). */
function nightKey(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Central anti-nag decision. Returns {offer, reason} — reason is one of:
 *   explicit | idle-window | handoff | quiet-hours | already-offered |
 *   muted | already-armed | nothing-pending | preflight-failed |
 *   outside-window | plan-invalid
 */
function shouldOffer({
  state = {},
  now,
  trigger,
  hasPendingWork = false,
  preflightOk = true,
  opts = {},
}) {
  if (isQuietHour(now, opts)) return { offer: false, reason: "quiet-hours" };
  if (state.activeMissionId) return { offer: false, reason: "already-armed" };

  // Explicit goodnight (T1) is honoured ANY time outside quiet hours —
  // a muted state only silences the PROACTIVE triggers (T2/T3).
  if (trigger === "goodnight") {
    if (!hasPendingWork) return { offer: false, reason: "nothing-pending" };
    if (!preflightOk) return { offer: false, reason: "preflight-failed" };
    return { offer: true, reason: "explicit" };
  }

  const muteUntil = state[MUTE_KEY] ? new Date(state[MUTE_KEY]) : null;
  if (muteUntil && now < muteUntil) return { offer: false, reason: "muted" };

  // Proactive triggers (T2/T3): offer window + once-per-night + preflight.
  const startH = Number.isFinite(opts.windowStartHour)
    ? opts.windowStartHour
    : DEFAULT_WINDOW_START_HOUR;
  const endH = Number.isFinite(opts.windowEndHour)
    ? opts.windowEndHour
    : DEFAULT_WINDOW_END_HOUR;
  const h = now.getHours();
  if (!(h >= startH && h < endH)) return { offer: false, reason: "outside-window" };
  if (state.lastOfferNight === nightKey(now)) {
    return { offer: false, reason: "already-offered" };
  }
  if (!hasPendingWork) return { offer: false, reason: "nothing-pending" };
  if (!preflightOk) return { offer: false, reason: "preflight-failed" };
  return { offer: true, reason: trigger === "handoff" ? "handoff" : "idle-window" };
}

/** Dedupe work items by semanticKey, keep first-seen order. */
function normaliseWorkItems(items) {
  const seen = new Set();
  const out = [];
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || typeof it !== "object") continue;
    const key = it.semanticKey || it.title || String(it);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...it, semanticKey: key });
  }
  return out;
}

/**
 * Convert work items into a dependency-chained AME units[] plan
 * (strict sequential chain: item N depends on item N-1 — overnight runs
 * one thing at a time, completion-triggered).
 */
function buildNightUnits(items) {
  const norm = normaliseWorkItems(items);
  const idOf = (i) => `n${String(i + 1).padStart(3, "0")}-${norm[i].semanticKey}`;
  return norm.map((it, i) => ({
    id: idOf(i),
    title: it.title || it.semanticKey,
    semanticKey: it.semanticKey,
    dependsOn: i === 0 ? [] : [idOf(i - 1)],
    meta: { source: it.source || "intake", ...(it.meta || {}) },
  }));
}

/**
 * Record a decline → mute PROACTIVE offers until tomorrow morning
 * (quiet-hours end). Explicit "goodnight" offers still work anytime.
 */
function recordDecline(state = {}, now, opts = {}) {
  const end = Number.isFinite(opts.quietEndHour) ? opts.quietEndHour : QUIET_END_HOUR;
  const mute = new Date(now);
  mute.setHours(end, 0, 0, 0);
  if (mute <= now) mute.setDate(mute.getDate() + 1); // after 07:00 → tomorrow 07:00
  return { ...state, [MUTE_KEY]: mute.toISOString(), lastOfferNight: nightKey(now) };
}

/** Record that an offer was shown tonight (once-per-night bookkeeping). */
function recordOffer(state = {}, now) {
  return { ...state, lastOfferNight: nightKey(now) };
}

module.exports = {
  QUIET_START_HOUR,
  QUIET_END_HOUR,
  isQuietHour,
  nightKey,
  shouldOffer,
  normaliseWorkItems,
  buildNightUnits,
  recordDecline,
  recordOffer,
};
