const logger = require('../logger.js');
/**
 * TaskQueue — Multi-step task continuity across restarts
 * Persists task state so "continue from step 3" works even after reboot.
 *
 * Task lifecycle: PENDING → RUNNING → PAUSED | DONE | FAILED
 */

const uuidv4 = () => Date.now().toString(36) + Math.random().toString(36).slice(2);

class TaskQueue {
  constructor(taskStore) {
    this.store = taskStore;
  }

  /**
   * Create a new multi-step task
   */
  create({ name, description, steps = [], source = "user", context = {} }) {
    const task = {
      id: uuidv4(),
      name: name || description?.slice(0, 60) || "Unnamed task",
      description: description || "",
      steps, // array of { stepNum, description, status, result }
      currentStep: 0,
      status: "PENDING",
      source,
      context, // user-provided context (files, settings etc)
      createdAt: Date.now(),
      updatedAt: Date.now(),
      completedAt: null,
      error: null,
    };
    this.store.addToQueue(task);
    logger.debug(`[TaskQueue] Created task: "${task.name}" (${task.id.slice(0, 8)})`);
    return task;
  }

  /**
   * Get all tasks with optional status filter
   */
  list(status = null) {
    const all = this.store.getQueue();
    return status ? all.filter((t) => t.status === status) : all;
  }

  /**
   * Get a specific task by id
   */
  get(id) {
    return this.store.getQueue().find((t) => t.id === id);
  }

  /**
   * Advance task to next step
   */
  advanceStep(id, stepResult = null) {
    const all = this.store.getQueue();
    const task = all.find((t) => t.id === id);
    if (!task) return null;

    if (stepResult)
      task.steps[task.currentStep] = { ...task.steps[task.currentStep], status: "done", result: stepResult };
    task.currentStep++;
    task.updatedAt = Date.now();

    if (task.currentStep >= task.steps.length) {
      task.status = "DONE";
      task.completedAt = Date.now();
      logger.debug(`[TaskQueue] Task completed: "${task.name}"`);
    } else {
      task.status = "RUNNING";
    }

    // D20-F001: atomic in-place persist (no remove+add gap -> no task loss).
    this.store.updateInQueue(id, task);
    return task;
  }

  /**
   * Pause a task (can resume later)
   */
  pause(id, reason = "") {
    const task = this.get(id);
    if (!task) return null;
    task.status = "PAUSED";
    task.updatedAt = Date.now();
    if (reason) task.pauseReason = reason;
    // D20-F001: atomic in-place persist (no remove+add gap -> no task loss).
    this.store.updateInQueue(id, task);
    return task;
  }

  /**
   * Mark task as failed
   */
  fail(id, error = "") {
    const task = this.get(id);
    if (!task) return null;
    task.status = "FAILED";
    task.error = error;
    task.updatedAt = Date.now();
    // D20-F001: atomic in-place persist (no remove+add gap -> no task loss).
    this.store.updateInQueue(id, task);
    return task;
  }

  /**
   * Remove completed/failed tasks older than N days
   */
  cleanup(daysOld = 7) {
    const cutoff = Date.now() - daysOld * 24 * 60 * 60 * 1000;
    const all = this.store.getQueue();
    const stale = all.filter((t) => ["DONE", "FAILED"].includes(t.status) && t.updatedAt < cutoff);
    for (const t of stale) this.store.removeFromQueue(t.id);
    if (stale.length) logger.debug(`[TaskQueue] Cleaned up ${stale.length} old tasks`);
  }

  /**
   * Format task status as human-readable string
   */
  formatStatus(task) {
    const stepInfo = task.steps.length ? ` (step ${task.currentStep + 1}/${task.steps.length})` : "";
    return `📋 **${task.name}** — ${task.status}${stepInfo}`;
  }
}

module.exports = { TaskQueue };
