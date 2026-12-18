"use strict";
/**
 * Stuck-stop hint builder — [#960 finding 4, 2026-11-08] silent-stop honesty fix.
 *
 * WHY: when the stuck-loop guard exhausts its 2 nudges and stops the run, the
 * user only saw the reply cut off with zero explanation — the same "silent
 * stall" disease as P3-91 (Charles 2026-10-31 guard-stack audit, item #4:
 * "3× 相同 fingerprint 停 turn 冇錯，但用戶只見到回覆斷咗冇解釋").
 *
 * PURE by construction (mirrors ./truncation-hint.js [AME C345]): no logger,
 * no mutation, no I/O, no require. The caller owns the `fullText` assignment.
 * Idempotent: the /same operation repeating/ guard means a double application
 * (e.g. a retry that re-enters delivery) can never stack two suffixes.
 *
 * @param {{ fullText: string, _stoppedByStuckLoop: boolean, _fullTextIsError: boolean }} p
 * @returns {string|null} hinted text, or null when no hint applies
 */
const STUCK_STOP_HINT_SUFFIX =
  '\n\n⚠️ *(偵測到同一個操作連續重複 3 次冇進展，已停低避免燒 token — 話我知係咪換個方法，我即刻繼續。 / Detected the same operation repeating 3 times with no progress, so I stopped to avoid burning tokens — tell me if you want a different approach and I will continue.)*';

function buildStuckStopHint({ fullText, _stoppedByStuckLoop, _fullTextIsError }) {
  if (!_stoppedByStuckLoop || _fullTextIsError) return null;
  if (/same operation repeating/.test(fullText || "")) return null; // idempotent
  if (fullText && fullText.trim()) return fullText + STUCK_STOP_HINT_SUFFIX;
  return STUCK_STOP_HINT_SUFFIX.trim(); // stopped before any text: the hint IS the reply
}

module.exports = { buildStuckStopHint, STUCK_STOP_HINT_SUFFIX };
