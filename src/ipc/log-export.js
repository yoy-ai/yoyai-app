// log-export.js — one owner for "what does Copy logs hand the user?".
//
// WHY (2026-11-23, OPS test-infra:p3-copy-logs-fixture-fs-mismatch): copy-logs resolved the real sink
// ({dataDir}/system/logs/main.log) inline inside the IPC handler, so the handler could not be driven from a test
// without touching the real machine's data dir. p3-ipc-zero-coverage-call-smoke pointed the workspace at a TMP dir,
// the handler still read the REAL sink (which exists on any machine that has run the app), and the "105-line log →
// last-100 window" leg asserted against someone's actual live log — a fixture/fs mismatch, not a product bug.
//
// Same extraction already used for open-log-file (log-file-target.js): decision is a pure function, the handler is a
// one-line wrapper. The acceptance test drives THIS function with a fake sink path, so no real workspace or data dir
// is read, and the assertions are on read-back values (exact lines), never on intent.

"use strict";

/** Drop trailing blank entries produced by a file that ends in a newline, so "105 lines" means 105. */
function _trimTrailingBlanks(lines) {
  let end = lines.length;
  while (end > 0 && lines[end - 1] === "") end -= 1;
  return lines.slice(0, end);
}

/**
 * @param {{
 *   sinkPath?: string,
 *   sinkExists?: boolean,
 *   legacyExists?: boolean,
 *   legacyRead?: () => string,
 *   sinkRead?: () => string,
 * }} input
 *   sinkRead is optional; when absent the sink is read from sinkPath with native fs. It exists so a test can drive
 *   the whole path with in-memory content and zero disk IO if it ever needs to.
 * @returns {{ok: true, lines: string[], totalLines: number} | {ok: false, error: string}}
 */
function resolveLogExport(input) {
  const sinkPath = (input && input.sinkPath) || "";
  const sinkExists = !!(input && input.sinkExists);
  const legacyExists = !!(input && input.legacyExists);
  const legacyRead = input && input.legacyRead;
  const sinkRead = input && input.sinkRead;

  if (!sinkExists && !legacyExists) return { ok: false, error: "No log file found" };

  let raw = null;
  let readError = "";
  try {
    if (sinkExists) {
      raw = typeof sinkRead === "function" ? sinkRead() : require("fs").readFileSync(sinkPath, "utf8");
    } else if (typeof legacyRead === "function") {
      raw = legacyRead();
    }
  } catch (e) {
    readError = e && e.message ? e.message : String(e);
  }

  if (raw === null || raw === undefined) {
    return { ok: false, error: `Could not read the log file${readError ? ` (${readError})` : ""}` };
  }

  const all = _trimTrailingBlanks(String(raw).split(/\r?\n/));
  if (all.length === 0) return { ok: false, error: "The log file is empty" };

  return { ok: true, lines: all.slice(-100), totalLines: all.length };
}

const _api = { resolveLogExport };
if (typeof module !== "undefined" && module.exports) module.exports = _api;
