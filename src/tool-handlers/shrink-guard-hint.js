/**
 * shrink-guard-hint.js — [P3-189 2026-11-02] the advice a blocked whole-file write hands back.
 *
 * Two guards refuse a whole-file write whose payload is under 50% of the file on
 * disk: edit_file content mode (tool-handlers/executor-code-intel-family.js) and
 * write_source_file (tool-handlers/source-file-tools.js). Both used to point at a
 * mode the model cannot see:
 *
 *   "use edit_file with oldText/newText to replace the section"
 *        edit_file's advertised schema (runtime/sdk/tool-defs-documents.js) exposes
 *        filePath + content ONLY, so the retry re-sends the same section and
 *        re-fires the guard — a guaranteed white turn.
 *
 *   "use oldText/newText patch mode instead"
 *        direction right, tool never named, so the model guesses.
 *
 * The tool whose schema really takes oldText/newText is patch_source_file
 * (runtime/sdk/tool-defs-knowledge.js — all four fields required). This hint names
 * it, says how many chars would have been deleted, and warns that
 * write_source_file shares the same 50% guard (so it is not an escape hatch).
 *
 * Fleet evidence at fix time: 10 blocked writes / 3 days across both minis +
 * this Mac, every one of them an edit_file call carrying a SECTION as `content`.
 */

const PATCH_SHAPE = "patch_source_file { filePath, oldText, newText, reason }";

/**
 * @param {object} opts
 * @param {number} opts.existingChars size of the file currently on disk
 * @param {number} opts.incomingChars size of the content the model just sent
 * @param {string} [opts.toolName]    which guard fired — "edit_file" | "write_source_file"
 * @returns {string} error text, kept under ~700 chars
 */
function shrinkGuardHint({ existingChars, incomingChars, toolName = "edit_file" } = {}) {
  const have = Number(existingChars);
  const next = Number(incomingChars);
  const lost = Number.isFinite(have) && Number.isFinite(next) ? have - next : "the rest of";
  const retry =
    toolName === "write_source_file"
      ? "Re-sending write_source_file the same way reproduces this error."
      : "Re-sending edit_file the same way reproduces this error — its schema takes filePath + content only.";
  return (
    `🛑 Shrink guard: file has ${existingChars} chars but new content is only ${incomingChars} chars (<50%). ` +
    `\`content\` REPLACES the whole file, so the ${lost} chars you did not send would be deleted — ` +
    `this almost always means you sent ONE SECTION instead of the whole file. ` +
    `To replace one section use ${PATCH_SHAPE} (oldText = the exact current text). ` +
    `${retry} ` +
    `To really shorten the file, remove the sections with patch_source_file in separate calls (write_source_file has this same 50% guard).`
  );
}

module.exports = { shrinkGuardHint, PATCH_SHAPE };
