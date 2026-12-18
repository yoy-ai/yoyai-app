// relay-scheduled-logging.js — scheduler diag/exec logging family, extracted from
// relay-scheduled-tasks.js (AME C630, Lane 1). Band is byte-verbatim from the donor
// git blob; deps injected explicitly — the family never captures caller locals.

function makeSchedLoggers(deps = {}) {
  const path = deps.path || require("path");
  const fs = deps.fs || require("fs");

// ── Diagnostic logger — writes to ~/.yoy-scheduler-diag.log ──
const _diagPath = path.join(require("os").homedir(), ".yoy-scheduler-diag.log");
// [AME batch136 port 2026-11-01] Bounded rotation for scheduler diag/exec logs.
// Disease: NO cap anywhere — measured live 2.4MB diag + 782KB exec, grown by every
// scheduler fire forever. House rotate-at-size pattern (crash-log.js): 1MB cap,
// one .old generation => hard 2-file ceiling per log. Best-effort, never throws.
const _SCHED_LOG_ROTATE_BYTES = 1024 * 1024;

// [AME 2026-11-09 21:40] The writer used to die in total silence. When appendFileSync
// fails (ENOSPC, EACCES, ~/.yoy-scheduler-diag.log replaced by a directory, home on a
// read-only mount) the scheduler keeps firing with NO audit trail and zero trace of
// why — the exact "silent death" class this family exists to record. Reporting rules,
// learned from the relay-scheduled-postrun tick:
//   • report the failure CODE only — never err.message (it carries absolute paths and
//     channel tokens, D26-F001);
//   • warn once per code (a fire every minute must not become a stderr storm);
//   • hard cap on distinct codes so a pathological fs cannot grow the set forever;
//   • never throw, never recurse through diag/execLog (that would deadlock the cap).
const _SCHED_LOG_FAILURE_CODE_CAP = 8;
const _schedLogFailureCounts = new Map();
let _schedLogCodesReported = 0;
let _schedLogGuardFailures = 0; // the reporter itself failing — counted, never thrown

function logError(code, err) {
  try {
    const key = String(code || "sched_log_unknown").slice(0, 48);
    const seen = (_schedLogFailureCounts.get(key) || 0) + 1;
    _schedLogFailureCounts.set(key, seen);
    if (seen > 1) return; // warn-once per code
    if (_schedLogCodesReported >= _SCHED_LOG_FAILURE_CODE_CAP) return;
    _schedLogCodesReported += 1;
    const name = (err && err.name ? String(err.name) : "Error").slice(0, 40);
    const errCode = err && (err.code || err.errno)
      ? String(err.code || err.errno).slice(0, 40)
      : "n/a";
    if (typeof process !== "undefined" && process.stderr) {
      process.stderr.write(`[sched-log] ${key} ${name} code=${errCode}\n`);
    }
  } catch (_) {
    _schedLogGuardFailures += 1;
  }
}

// Absent file is the normal first-fire state, not a failure — but ONLY that.
function _isMissing(err) {
  const code = err && (err.code || err.errno);
  return code === "ENOENT" || code === "ENOTDIR" || code === -2;
}

function _rotateSchedLogIfLarge(file) {
  let size = 0;
  try {
    size = fs.statSync(file).size;
  } catch (err) {
    if (!_isMissing(err)) logError("sched_log_rotate_stat", err);
    return;
  }
  if (!(size > _SCHED_LOG_ROTATE_BYTES)) return;
  try { fs.unlinkSync(file + ".old"); }
  catch (err) { if (!_isMissing(err)) logError("sched_log_rotate_unlink", err); }
  try { fs.renameSync(file, file + ".old"); }
  catch (err) { logError("sched_log_rotate_rename", err); }
}

// ── Execution logger — writes to ~/.yoy-scheduler-exec.log ──
const _execPath = path.join(require("os").homedir(), ".yoy-scheduler-exec.log");

// Single owner for both appends (was 2 byte-identical 9-line bodies edited in lockstep):
// rotate → append with ts → attribute failure to the CALLER's code (diag vs exec).
function _appendSchedLog(file, code, msg) {
  try {
    const ts = new Date().toISOString();
    _rotateSchedLogIfLarge(file);
    fs.appendFileSync(file, `[${ts}] ${msg}\n`);
  } catch (err) {
    logError(code, err);
  }
}
const _diag = (msg) => _appendSchedLog(_diagPath, "sched_diag_append", msg);
const _execLog = (msg) => _appendSchedLog(_execPath, "sched_exec_append", msg);

// Read-only introspection for pin tests / diagnostics: which codes failed, how often.
function __schedLogFailureReport() {
  return {
    counts: Object.fromEntries(_schedLogFailureCounts),
    codesReported: _schedLogCodesReported,
    guardFailures: _schedLogGuardFailures,
    codeCap: _SCHED_LOG_FAILURE_CODE_CAP,
  };
}

  return { diag: _diag, execLog: _execLog, __schedLogFailureReport };
}

module.exports = { makeSchedLoggers };
