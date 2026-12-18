/**
 * YOY — ACTIVATION PAYLOAD COERCION  (single owner)
 * =================================================
 * `toCount` and `pick` were copy-pasted between activation-gate.js (the §10
 * rule) and activation-funnel-source.js (its data source). Two copies of the
 * same tolerant parse is the history-writer bug waiting to happen: the day one
 * copy learns to handle "1,204" and the other does not, the funnel and the gate
 * disagree about the SAME payload and the launch decision silently flips.
 *
 * One owner. Behaviour is exactly the copy both callers already ran:
 *   toCount — null/undefined/NaN/negative/blank -> 0 (never NaN, never throws)
 *   pick    — first own-property that is present; 0 is a real value and wins
 */

/** Tolerant integer parse. Anything unusable becomes 0 rather than NaN. */
function toCount(value) {
  if (value === null || value === undefined) return 0;
  const n = typeof value === "number" ? value : Number(String(value).replace(/[,\s]/g, ""));
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

/** First alias that is actually present in the payload (0 is a real value). */
function pick(raw, keys) {
  if (!raw || typeof raw !== "object") return undefined;
  for (const k of keys) {
    if (Object.hasOwn(raw, k) && raw[k] !== undefined) return raw[k];
  }
  return undefined;
}

module.exports = { toCount, pick };
