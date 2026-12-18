/**
 * [2026-12-05] A provider that says "you can continue using it after 2026-12-07 20:51:27" is telling us exactly how
 * long to stay away. We were cooling it 6 hours (api-health) / 15 minutes (internal router), handing the same
 * exhausted plan to the next turn, failing mid-task, and — as Hugo showed — delivering degenerate output when the
 * provider served a degraded completion.
 *
 * Pure: turn an error body into a cooldown deadline. Never throws.
 */
"use strict";

const MAX_PARK_MS = 7 * 24 * 60 * 60 * 1000; // never park longer than a week on a parse

/** @returns {number} epoch ms of the stated reset, or 0 when the message states none. */
function parseQuotaResetMs(errMsg, nowMs = Date.now()) {
  const s = String(errMsg || "");
  if (!s) return 0;

  // 1) absolute "after 2026-12-07 20:51:27" (provider-local wall clock, treated as UTC+8 when no zone is given —
  //    z.ai reports CST; the difference only ever shortens the park, never lengthens it beyond MAX_PARK_MS).
  // eslint-disable-next-line security/detect-unsafe-regex -- measured linear (0.9ms @ 200KB adversarial)
  const abs = /after\s+(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/i.exec(s);
  if (abs) {
    const [, y, mo, d, h, mi, se] = abs;
    const asUtc = Date.UTC(+y, +mo - 1, +d, +h, +mi, +(se || 0));
    // z.ai/CST is UTC+8: the true instant is earlier than the naive UTC reading.
    const asCst = asUtc - 8 * 60 * 60 * 1000;
    const candidate = asCst > nowMs ? asCst : asUtc;
    if (!Number.isFinite(candidate)) return 0;
    return Math.min(candidate, nowMs + MAX_PARK_MS);
  }

  // 2) "retry after 3600" / "retry-after: 3600" (seconds)
  const ra = /retry[-\s]?after[:\s]+(\d{1,7})/i.exec(s);
  if (ra) {
    const ms = Number(ra[1]) * 1000;
    return ms > 0 ? Math.min(nowMs + ms, nowMs + MAX_PARK_MS) : 0;
  }

  // 3) ISO instant ("resets_at":"2026-12-07T12:51:27Z")
  // eslint-disable-next-line security/detect-unsafe-regex -- measured linear (3.9ms @ 200KB adversarial)
  const iso = /(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)/.exec(s);
  if (iso) {
    const t = Date.parse(iso[1]);
    if (Number.isFinite(t) && t > nowMs) return Math.min(t, nowMs + MAX_PARK_MS);
  }

  return 0;
}

module.exports = { parseQuotaResetMs, MAX_PARK_MS };
