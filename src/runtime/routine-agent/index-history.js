// index-history.js — [u273] execution-history/health family lifted byte-verbatim
// from routine-agent/index.js zone L697-L764 (original zone sha1 08b0dbc9ae1b5142cd28826b70d9b2afe156e48c;
// transform = dedent 2 spaces + "function " prefix on the two method heads).
// Do not hand-edit: regenerate via surgery-u273-seam1.cjs if the source zone changes.

/**
 * Phase 3: Get execution history for all tasks or a specific task.
 */
function getExecutionHistory(taskId = null, limit = 20) {
  try {
    var fs = require("fs");
    var pathMod = require("path");
    var historyPath = pathMod.join(process.env.HOME || process.env.USERPROFILE || "/tmp", ".yoy-execution-log.json");
    var history = [];
    try {
      history = JSON.parse(fs.readFileSync(historyPath, "utf8"));
    } catch (_) {
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    }

    if (taskId) {
      history = history.filter((h) => h.taskId === taskId);
    }
    return history.slice(-limit);
  } catch (e) {
    return [];
  }
}

/**
 * Phase 3: Get health report for all scheduled tasks.
 */
function getHealthReport() {
  if (!this._ready) return { error: "RoutineAgent not initialized" };

  var tasks = this._scheduler.store.getTasks?.() || [];
  var now = Date.now();
  var report = {
    totalTasks: tasks.length,
    activeTasks: tasks.filter((t) => t.active !== false).length,
    stalledTasks: [],
    neverFired: [],
    healthy: [],
    executionHistory: this.getExecutionHistory(null, 5),
  };

  tasks.forEach((task) => {
    // Check for stalled (should have fired but didn't)
    if (task.active !== false && task.nextFireAt && task.nextFireAt < now - 3600000) {
      report.stalledTasks.push({
        id: task.id,
        message: task.message,
        nextFireAt: new Date(task.nextFireAt).toISOString(),
        stalledBy: Math.round((now - task.nextFireAt) / 60000) + " minutes",
      });
    } else if (task.active !== false && (!task.fireCount || task.fireCount === 0)) {
      report.neverFired.push({
        id: task.id,
        message: task.message,
        createdAt: task.createdAt ? new Date(task.createdAt).toISOString() : "unknown",
      });
    } else if (task.active !== false) {
      report.healthy.push({
        id: task.id,
        message: task.message,
        fireCount: task.fireCount || 0,
        lastFiredAt: task.lastFiredAt ? new Date(task.lastFiredAt).toISOString() : "never",
      });
    }
  });

  return report;
}

module.exports = { getExecutionHistory, getHealthReport };
