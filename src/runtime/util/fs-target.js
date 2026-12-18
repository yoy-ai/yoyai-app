/**
 * fs-target.js — single owner for the "is this a usable fs path target?" guard.
 *
 * WHY THIS EXISTS (2026-11-19 21:49 beat, measured not assumed)
 * ------------------------------------------------------------
 * An AST census of src/ (function bodies normalised, comments stripped, cross-file
 * compared) found this guard copy-pasted BYTE-IDENTICALLY into five modules:
 *
 *   src/chatroom/telegram-poll-lock.js       (7 call sites)
 *   src/ipc/ffmpeg-resolver.js               (3 call sites)
 *   src/mcp/plugin-manifest.js               (6 call sites)
 *   src/mcp/plugin-slot-manager.js           (6 call sites)
 *   src/tool-handlers/creative-python-tools.js (5 call sites)
 *
 * Five copies of a REJECT rule is the failure mode this debt class exists to
 * kill: the rule is a security-adjacent precondition (empty / non-string / NUL
 * byte in a path), and five copies may drift one at a time. Four of them could
 * keep throwing while the fifth quietly started returning, and nothing in the
 * suite would notice — a per-file regex "pin" on one file says nothing about
 * the other four. One owner means there is exactly one place the decision is
 * made and one place a future change has to argue with.
 *
 * BEHAVIOUR IS DELIBERATELY UNCHANGED
 * ----------------------------------
 * Same accepted inputs, same rejection set, same thrown message verbatim, same
 * Error type, same return of the original reference (not a normalised copy).
 * This is a dedup, not a fix: nothing here may start logging, swallowing, or
 * normalising, because that would be a silent behaviour change smuggled in as
 * a refactor.
 *
 * @param {*} p candidate path
 * @returns {*} the same reference, when it is a usable target
 * @throws {Error} on non-string / empty / NUL-containing targets
 */
function _fsTarget(p) {
  if (typeof p !== "string" || p.length === 0 || p.includes("\0")) {
    throw new Error("fs-single-owner: invalid path target");
  }
  return p;
}

module.exports = { _fsTarget };
