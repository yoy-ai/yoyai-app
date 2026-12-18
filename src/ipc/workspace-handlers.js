// ── Workspace + Scheduled Tasks IPC Handlers ─────────────────────────────────
// Extracted from main.js — Wave 3 Monolith Extraction

const { scopedFs } = require("../runtime/util/scoped-fs");
const { writeFileAtomicSync } = require("../runtime/util/atomic-write");
const { getPath } = require("../runtime/paths");

/**
 * Where the support-worker registry lives. HQ fleets keep it beside the ops scripts (outside any instance's data
 * dir); an installed app has it under its own data dir. Extracted so the IPC handler stays a one-line wrapper —
 * the inline version of this pushed the handler over the cognitive-complexity budget (2026-11-17).
 */
function _supportRegistryPath() {
  const path = require("path");
  const os = require("os");
  const boundaryFs = require("../runtime/util/boundary-fs");
  const { getDataDir } = require("../runtime/paths");
  const candidates = [
    process.env.YOY_SUPPORT_REGISTRY,
    path.join(getDataDir(), "support", "registry.json"),
    path.join(os.homedir(), "YOY", "ops", "support", "registry.json"),
  ].filter(Boolean);
  return candidates.find((p) => boundaryFs.exists(p)) || candidates[1];
}

/**
 * Ops-published snapshot of remote workers. The IPC handler cannot ssh, so without this every worker on another
 * machine reports "remote" with no counts and the Team panel shows nothing about the real fleet.
 */
function _subagentStatusPath() {
  const path = require("path");
  const os = require("os");
  return process.env.YOY_SUBAGENT_STATUS || path.join(os.homedir(), "YOY", "ops", "support", "subagent-status.json");
}

module.exports = function registerWorkspaceHandlers(ipcMain, deps) {
  const { WORKSPACE_DIR } = deps;
  // Single owner for the log-file IO (debt 5.0, 2026-11-16): scoped-fs owns the
  // containment; every path below is a literal under WORKSPACE_DIR.
  const wsFs = scopedFs(WORKSPACE_DIR);

  // ── Workspace/File utility ─────────────────────────────────────────────
  ipcMain.handle("open-data-path", () => {
    const { shell } = require("electron");
    shell.openPath(WORKSPACE_DIR);
    return { success: true };
  });

  ipcMain.handle("open-log-file", async () => {
    const { shell } = require("electron");
    const path = require("path");
    // [A6 diagnostics-export 2026-11-23] Same zero-writer class as copy-logs:
    // this used to lazily create an EMPTY logs/yoy.log under the workspace — a
    // file nothing ever writes — so "Open Log File" showed a forever-empty log.
    // Open the real sink ({dataDir}/system/logs/main.log) instead; create it
    // (empty) only if it does not exist yet so the shell.openPath still has a
    // target on a fresh install.
    // [2026-11-24 01:2x code review of #4517] deps.logSinkDir exists for the same reason copy-logs has
    // deps.logSinkPath: this line used to be `getPath("logs")` unconditionally, so a fixture that injected only
    // { WORKSPACE_DIR } was answered from the REAL data dir and the call CREATED
    // {homedir}/Library/Application Support/YOY AI/system/logs/main.log on the machine running the tests — a test
    // writing into live app data. Measured, not inferred: with HOME pointed at a temp dir and no YOY_DATA_DIR, the
    // pre-fix handler created the file under HOME and ignored the injected WORKSPACE_DIR entirely.
    const sinkDir = deps.logSinkDir || getPath("logs");
    const logFile = path.join(sinkDir, "main.log");
    const ffs = require("fs");
    const { resolveLogTarget } = require("./log-file-target");
    let sinkError = "";
    try {
      ffs.mkdirSync(sinkDir, { recursive: true });
      if (!ffs.existsSync(logFile)) writeFileAtomicSync(logFile, "");
    } catch (e) {
      sinkError = e && (e.code || e.message) ? `${e.code || ""} ${e.message || ""}`.trim() : String(e);
    }
    // [2026-11-23 13:50] The old catch block MANUFACTURED an empty WORKSPACE_DIR/logs/yoy.log and opened it with
    // success:true. Nothing writes that file, so the user was shown a blank log and reasonably concluded their logs
    // were gone — the error-branch replay of #4436.
    // [2026-11-23 15:05] #4476 still opened that file whenever it merely EXISTED. It exists ONLY as the artifact of the
    // old bug (grep: readers plus the catch that created it empty — no writer in the app produces yoy.log), so the
    // "back-compat" branch handed the user the very same blank log on a read-only data dir. Refuse instead — always.
    const target = resolveLogTarget({ sinkDir, sinkError });
    if (!target.ok) {
      return { success: false, error: target.error, dataDir: sinkDir };
    }
    // Electron's openPath RESOLVES with an error string instead of rejecting; counting that as success would tell the
    // user "opened" while nothing appeared on screen.
    const openError = await shell.openPath(logFile);
    if (openError) {
      return { success: false, error: `Could not open ${logFile}: ${openError}`, dataDir: sinkDir };
    }
    return { success: true, path: logFile };
  });

  ipcMain.handle("copy-logs", async () => {
    const path = require("path");
    const ffs = require("fs");
    // [A6 diagnostics-export 2026-11-23 / OPS p3-copy-logs-fixture-fs-mismatch 2026-11-23] The decision of WHICH file
    // answers this call (real sink {dataDir}/system/logs/main.log first, legacy workspace logs/yoy.log as back-compat)
    // and the last-100-line window now live in the pure owner ./log-export.js — same extraction as open-log-file's
    // log-file-target.js. Reason: resolving the sink inline meant a test could point WORKSPACE_DIR at TMP and still be
    // answered from the real machine's log, so the p3 smoke leg asserted against whatever happened to be on disk.
    // deps.logSinkPath exists for exactly that: the test injects a fake sink and no real file is read.
    const { resolveLogExport } = require("./log-export");
    const sinkFile = deps.logSinkPath || path.join(getPath("logs"), "main.log");
    const res = resolveLogExport({
      sinkPath: sinkFile,
      sinkExists: ffs.existsSync(sinkFile),
      legacyExists: wsFs.exists("logs/yoy.log"),
      legacyRead: () => wsFs.readText("logs/yoy.log"),
    });
    // Failure payload carries NO `content` field — the renderer used to clipboard that error string and toast success
    // (false-success class, ledger row 70 DEFECT 2).
    if (!res.ok) return { success: false, error: res.error };
    // [2026-11-23 10:52 code review] REDACT BEFORE ANYTHING LEAVES THE APP. main.log carries provider errors that echo
    // the request, keys included. This handler wrote raw last-100 lines to the clipboard and returned them in
    // `content`, so the normal support flow — "send us your logs" -> Copy -> paste into a chat — posted the user's
    // API keys into a chat log.
    const { redactSecrets } = require("../runtime/support-log-redact");
    const last100 = redactSecrets(res.lines.join("\n"));
    // [2026-11-23 00:49] A sink that EXISTS but is empty answered {success:true, content:""}: the button said "copied"
    // and the clipboard stayed blank. An empty log is reported as a fact the user can act on.
    if (!last100.trim()) return { success: false, error: "The log file is empty" };
    const { clipboard } = require("electron");
    clipboard.writeText(last100);
    return { success: true, content: last100, lineCount: res.totalLines };
  });

  ipcMain.handle("get-data-path", () => WORKSPACE_DIR);

  // ── Support team (read-only) ─────────────────────────────────
  // [T2-BS 2026-11-16] The Team panel needs one question answered: what is each support agent doing?
  // Read-only on purpose — no task is written, no lease is minted, no worker is started. If anything
  // goes wrong the panel must still render, so this returns an empty team with a reason instead of
  // throwing into the renderer (an uncaught rejection here leaves the UI silently blank).
  ipcMain.handle("list-support-agents", async () => {
    try {
      const { buildTeamView } = require("../runtime/sdk/support-agents-view");
      return buildTeamView({ registryPath: _supportRegistryPath(), statusPath: _subagentStatusPath() });
    } catch (e) {
      console.error("[Main] list-support-agents error:", e.message);
      return {
        agents: [],
        counts: { total: 0, working: 0, idle: 0, unknown: 0, openTasks: 0 },
        registry: null,
        error: e.message,
      };
    }
  });

  // ── Scheduled Tasks ────────────────────────────────────────────────────
  ipcMain.handle("list-scheduled-tasks", async () => {
    try {
      const { routineAgent } = require("../runtime/routine-agent");
      if (!routineAgent) return [];
      const result = routineAgent.listTasks("all");
      const tasks = (result.tasks || []).map((t) => ({
        id: t.id,
        message: t.message || "Scheduled task",
        schedule: t.intervalMs
          ? t.timeOfDay
            ? `Daily at ${t.timeOfDay}`
            : `Every ${Math.round(t.intervalMs / 60000)} min`
          : t.fireAt
            ? `Once at ${new Date(t.fireAt).toLocaleString()}`
            : "Once",
        status: t.status === "DONE" ? "done" : t.active === false ? "paused" : "active",
        nextRun: t.fireAt || t.nextFireAt || null,
        type: t.type || "once",
        fireCount: t.fireCount || 0,
        createdAt: t.createdAt || null,
      }));
      return tasks;
    } catch (e) {
      console.error("[Main] list-scheduled-tasks error:", e.message);
      return [];
    }
  });

  ipcMain.handle("unschedule-task", async (_, { jobId }) => {
    try {
      const { routineAgent } = require("../runtime/routine-agent");
      if (!routineAgent) return { success: false, error: "RoutineAgent not available" };
      const result = routineAgent.cancelTask(jobId);
      return result || { success: false, error: "Task not found" };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });
};
