/**
 * relay-lane-text.js (2026-12-11, A4 read-verify-m4a, ledger row 1605)
 *
 * One owner for the text the YAR lanes (run zone + fallback) are handed.
 *
 * Why this exists: relay.js runs _pmHistoryIntake BEFORE the attachment
 * pre-processor. Intake binds ctx._cleanedUserText from the bare question and
 * pushes THAT to history (correct — history must keep what the user typed).
 * The pre-processor later rewrites messageData.text to
 *   "--- name (transcript) --- <transcript>\n\n[User asks]: <question>"
 * and empties messageData.attachments. The YAR lanes used to read the stale
 * ctx._cleanedUserText, so the model was asked the bare question with no
 * transcript (measured on the fixed build, L5-L8).
 *
 * What this does NOT change: history, the desktop/Telegram broadcast, the
 * replay guard and the gate chain all still see the intake text — they run
 * before the pre-processor and are untouched.
 *
 * Pure module: no relay state, no I/O, no logging. The sanitize step is the
 * same two operations relay-pm-history.js applies, so the prompt and history
 * stay consistent for any text the pre-processor did not rewrite.
 */
"use strict";

const { stripToolMarkup, hasToolMarkup } = require("./sanitize-tool-markup");

/**
 * @param {string} intakeText       ctx._cleanedUserText as bound by _pmHistoryIntake
 * @param {object} messageData      the (possibly pre-processed) message data
 * @param {object} [msgEntry]       the history entry intake pushed (intake's own text)
 * @returns {string} the text the YAR lanes should be given
 */
function deriveLaneTextAfterPreprocess(intakeText, messageData, msgEntry) {
  const intakeRaw = typeof intakeText === "string" ? intakeText : "";

  // The text the pre-processor started from = what intake recorded in history.
  // (A caller may have passed a trimmed intakeText; the entry is the source of truth.)
  const beforeRaw = msgEntry && typeof msgEntry.text === "string" ? msgEntry.text : intakeRaw;
  const before = beforeRaw.trim();
  const afterRaw = typeof messageData?.text === "string" ? messageData.text : "";
  const after = afterRaw.trim();

  // Pre-processing rewrote nothing -> keep the intake binding exactly (identity-preserving).
  if (after === before || afterRaw === "") return intakeRaw;

  // The pre-processor appended/replaced text. Apply intake's own sanitizers so
  // a transcript can never smuggle a __YOY_THINK__ prefix or tool markup upstream.
  let lane = afterRaw.replace(/^__YOY_THINK__\s*/i, "").trim();
  if (hasToolMarkup(lane)) lane = stripToolMarkup(lane);
  return lane;
}

module.exports = { deriveLaneTextAfterPreprocess };
