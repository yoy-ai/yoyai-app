// relay-pm-catchfamily.js — C66 (2026-11-18, debt row 5.0 CC knife)
// _processMessage catch-band carved BYTE-VERBATIM from relay.js catch block
// (pre-cut L570-L592 @ ee9482bbb). Same guard order, same strings, same returns.
// Two single-responsibility seams:
//   _pmCatchAbortGuard(e, requestTopicId) -> boolean  (true = expected abort, suppress)
//   _pmCatchHumanizeMsg(e)                -> string   (v1.5.86 human-friendly ladder)
// Deps contract: zero module-scope requires. Both read only their arguments plus
// this._missionKilled / this._missionKilledByTopic. No behaviour change: the ladder
// still falls through to "Technical details:" when no marker matches.
//
// ROW #53 FIX (2026-11-22, David): the third guard condition regex-tested the
// error MESSAGE for /abort|smart.?merge/i. Provider timeouts (AbortSignal.timeout)
// reject with name "TimeoutError" and message "The operation was aborted due to
// timeout" — the bare word "abort" matched, so real provider failures were
// classified as expected aborts and SUPPRESSED: user message saved, no assistant
// reply, no error anywhere (attachment turns = biggest payloads = prime victims).
// Fix is name-based: only a genuine AbortError (DOMException) or an explicit
// YOY-authored "smart-merge" marker counts as a deliberate abort; TimeoutError
// now falls through to the humanize ladder and SURFACES to the user. Same class,
// same commit: _pmCatchHumanizeMsg now recognises TimeoutError so the surfaced
// message names the actual failure instead of generic "Technical details:".
// Deliberate user-stop/smart-merge paths are unaffected — they set
// _missionKilled / _missionKilledByTopic (checked first, unchanged) and P3-241
// abort-event.js carries the reason on the event, not the message.

function applyPmCatchFamilyMethods(proto) {
  // SMART-MERGE FIX: old turn killed for merge/stop — never broadcast its error.
  // ROW #53: deliberate-abort detection is now NAME-based (AbortError) plus the
  // explicit smart-merge marker; a timeout's message word "abort" no longer
  // suppresses the turn. Regression lane: src/tests/unit/row53-abort-guard-timeout-surface.test.js
  proto._pmCatchAbortGuard = function (e, requestTopicId) {
    const errName = (e && e.name) || "";
    const deliberateAbort =
      errName === "AbortError" || /smart.?merge/i.test((e && e.message) || String(e));
    return !!(
      this._missionKilled ||
      (this._missionKilledByTopic && this._missionKilledByTopic.has(requestTopicId)) ||
      deliberateAbort
    );
  };

  // v1.5.86: Human-friendly error for unhandled exceptions.
  // ROW #53 (same class, same commit): TimeoutError now reaches this ladder
  // (guard no longer swallows it) — name it as a provider timeout instead of
  // burying the user in "Technical details: The operation was aborted…".
  proto._pmCatchHumanizeMsg = function (e) {
    const msg = e.message || "";
    let errMsg = "Sorry, something went wrong. ";
    if ((e.name || "") === "TimeoutError" || /timeout/i.test(msg))
      errMsg = "⏱️ The AI provider timed out before responding — please try again.";
    else if (msg.includes("fetch")) errMsg += "Network issue - check your internet connection.";
    else if (msg.includes("JSON")) errMsg += "Received an unexpected response from the AI provider.";
    else if (msg.includes("memory") || msg.includes("heap"))
      errMsg += "Running low on memory. Try closing other apps.";
    else errMsg += `Technical details: ${msg || String(e)}`;
    return errMsg;
  };
}

module.exports = { applyPmCatchFamilyMethods };
