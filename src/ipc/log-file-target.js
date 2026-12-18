// log-file-target.js — one owner for "which log file should the diagnostics button open, and is that a real answer?".
//
// WHY (2026-11-23 13:47, found by the fleet check; error-branch replay of #4436): open-log-file's happy path opens the
// REAL sink ({dataDir}/system/logs/main.log). Its catch block — taken when the data dir is not writable — fell back to
// WORKSPACE_DIR/logs/yoy.log, CREATED that file empty, opened it, and returned {success:true}. Nothing in the app writes
// yoy.log, so the user is shown a blank file and reasonably concludes their logs are gone. Extracted as a pure function
// so the decision can be tested without electron.
//
// [2026-11-23 15:05, code review of #4476] #4476 stopped MANUFACTURING yoy.log but kept opening it whenever it merely
// EXISTED ("back-compat"). That is the same defect behind one more condition: yoy.log exists ONLY because the old code
// created it empty — `grep -rn "yoy.log" src/` finds readers and that old catch, and NOT ONE writer. So on any install
// that ever ran the old build the file is present and blank, and a read-only data dir again handed the user an empty
// log with {success:true} and no error. The decision is therefore binary: the real sink, or an honest refusal that
// names the folder to fix. There is no third answer, and a legacy file can never be evidence of real logs.

"use strict";

/**
 * @param {{sinkDir: string, sinkError?: string, legacyExists?: boolean}} input
 *   legacyExists is accepted only so old callers keep working; it is deliberately ignored — see WHY above.
 * @returns {{ok: true, legacy: false} | {ok: false, error: string}}
 */
function resolveLogTarget(input) {
  const sinkDir = input && input.sinkDir ? String(input.sinkDir) : "";
  const sinkError = (input && input.sinkError) || "";

  if (!sinkDir) {
    return { ok: false, error: "The log folder path is unknown, so there is no log to open." };
  }
  if (!sinkError) {
    return { ok: true, legacy: false };
  }
  return {
    ok: false,
    error:
      `Could not open the log: the data folder is not writable (${sinkError}). ` +
      `Fix permissions on ${sinkDir} and try again — no log file was created.`,
  };
}

const _api = { resolveLogTarget };
if (typeof module !== "undefined" && module.exports) module.exports = _api;
