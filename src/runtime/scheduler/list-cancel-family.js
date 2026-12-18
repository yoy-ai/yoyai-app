// scheduler/list-cancel-family.js — [AME C560] list/cancel family
//
// LIST/CANCEL band of scheduler/index.js lifted out verbatim: listAll / formatList /
// cancelTask. cancelTask errors on unknown IDs and cancels monitors too (AME C5,
// 2026-10-17 — removeMonitor() was orphaned). Timer teardown has a single owner,
// cancelTimerFor (was a copy-pasted clearTimeout block in two branches).
//
// Deps contract (r121/C55x idiom): ZERO module-scope captures, ZERO apply-time deps.
// Call-time resolution: this.store/.monitor/.queue/._timers; this.listAll() (here);
// logger (lazy require("../logger.js"), C520 idiom, cancelTask only, sole consumer).
//
// ctx in:  TaskScheduler (class reference)
// ctx out: prototype methods — list snapshot, human-readable listing, task/monitor cancel.
function applyListCancelFamily(TaskScheduler) {
  // single owner for timer teardown (was duplicated in both cancelTask branches)
  const cancelTimerFor = function (id) {
    if (this._timers.has(id)) {
      clearTimeout(this._timers.get(id));
      this._timers.delete(id);
    }
    if (this._armWallDue) this._armWallDue.delete(id);
  };

  TaskScheduler.prototype.listAll = function () {
    const tasks = this.store.getTasks();
    const monitors = this.monitor.list();
    const queue = this.queue.list();
    return { tasks, monitors, queue };
  };

  TaskScheduler.prototype.formatList = function () {
    const { tasks, monitors, queue } = this.listAll();
    const lines = [];
    if (tasks.length)
      lines.push(
        "**Scheduled tasks (" +
          tasks.length +
          "):**\n" +
          tasks
            .map(
              (t) =>
                "• " +
                t.message +
                " — " +
                (t.type === "one-shot"
                  ? "fires at " + new Date(t.fireAt).toLocaleTimeString()
                  : t.nextFireAt
                    ? "recurring - next " + new Date(t.nextFireAt).toLocaleString()
                    : "recurring"),
            )
            .join("\n"),
      );
    if (monitors.length)
      lines.push(
        "**Monitors (" +
          monitors.length +
          "):**\n" +
          monitors.map((m) => "• " + m.name + " — every " + m.intervalMin + "min").join("\n"),
      );
    if (queue.length)
      lines.push(
        "**Task queue (" + queue.length + "):**\n" + queue.map((q) => "• " + q.name + " — " + q.status).join("\n"),
      );
    return lines.length ? lines.join("\n\n") : "No scheduled tasks.";
  };

  TaskScheduler.prototype.cancelTask = function (id) {
    const logger = require("../logger.js"); // [AME C560] lazy call-time require (C520 idiom)
    const existing = this.store.getTasks().find((t) => t.id === id);
    if (!existing) {
      const monitor = (this.store.getMonitors() || []).find((m) => m.id === id);
      if (monitor) {
        cancelTimerFor.call(this, id);
        this.store.removeMonitor(id);
        logger.debug("[Scheduler] Cancelled monitor: " + id);
        return { success: true, kind: "monitor" };
      }
      logger.warn("[Scheduler] Cancel failed — task not found: " + id);
      return { success: false, error: "Task not found: " + id };
    }
    cancelTimerFor.call(this, id);
    this.store.removeTask(id);
    logger.debug("[Scheduler] Cancelled task: " + id);
    return { success: true };
  };
}

module.exports = { applyListCancelFamily };
