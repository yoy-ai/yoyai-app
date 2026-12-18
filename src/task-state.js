/**
 * task-state.js — YOY Task State Tracker v1.1
 *
 * Tracks the lifecycle of multi-step AI tasks within a conversation turn.
 * Provides structured visibility into: what was requested, attempted, and verified.
 *
 * Issues addressed:
 *   #17 — Prototype needs better internal state awareness
 *   #20 — Missing user-facing completion status
 *   v1.1 — Tier 1 Part D: crash-resilient checkpoints.
 *     Every mutation now atomically persists a checkpoint to
 *     {dataDir}/system/turn-checkpoint.json. On boot, recoverCrashedTurn()
 *     detects a mid-flight "running" task whose checkpoint is newer than
 *     the process start, and surfaces it to the user (via callback) with a
 *     one-shot "re-run?" question. NEVER auto-replays tool side effects.
 *
 * States:
 *   pending    → task received, not yet started
 *   running    → at least one step in progress
 *   success    → all steps completed and verified
 *   partial    → some steps succeeded, others failed
 *   failed     → all attempted steps failed
 *   blocked    → security / permission blocked execution
 */

const fs = require("fs");
const { getPath } = require("./runtime/paths.js");
const { writeJsonAtomicSync } = require("./runtime/util/atomic-write"); // batch146: atomic checkpoint write
const path = require("path");
// [W1110-A87] settle-once visibility guard for checkpoint write failures.
// A dropped checkpoint write is not cosmetic: the stale "running" marker is
// exactly what recoverCrashedTurn() turns into a FALSE crash-recovery prompt
// on the next boot (batch146 cured the retry half; the silent catch still hid
// even total failure once retries exhausted). One warn per app session —
// _writeCheckpoint() fires on every start/recordStep/complete/clear, so an
// unguarded warn would flood the log on a persistently sick disk.
const _cpWriteWarned = new Set();
const { AsyncLocalStorage } = require("async_hooks");

// ── Outcome codes (Issue #20) ──────────────────────────────────────────────
const OUTCOME = {
  DRAFTED: "drafted", // content created in chat only, no file
  SAVED: "saved", // file saved to disk and verified
  ATTACHED: "attached", // file sent to chat / phone
  ATTEMPTED: "attempted", // execution started, result unknown
  PARTIAL: "partial", // some steps succeeded, others failed
  FAILED: "failed", // execution failed, no output
  BLOCKED: "blocked", // security blocked execution
};

const CHECKPOINT_FILE = "turn-checkpoint.json";
const MAX_STEPS_IN_CHECKPOINT = 40; // keep the checkpoint small
const MAX_RETAINED_TASKS = 50; // cap in-memory task history (long-session leak guard)

class TaskStateTracker {
  constructor() {
    this._tasks = new Map(); // taskId → TaskState
    this._active = null; // current active taskId
    this._dataDir = ""; // set via init(); empty = memory-only (legacy behaviour)
    this._als = new AsyncLocalStorage(); // v1.2: async-context turn binding
    this._bootTime = Date.now();
  }

  // ── v1.1: wire persistence root (call once at app boot) ────────────────
  init(dataDir) {
    this._dataDir = dataDir || "";
  }

  // ── v1.2: async-context turn binding ──────────────────────────────────
  // Nested-ness must be decided by the ASYNC CONTEXT, not by a shared
  // instance counter. A cascade retry inherits the parent's context and
  // reuses the same task; a genuinely concurrent turn (e.g. a scheduled
  // task firing while a user message is in flight) gets its own context
  // and therefore its own task — instead of being merged into the other.
  /** Run fn bound to a turn task id; nested async work inherits it. */
  runTurn(taskId, fn) {
    return this._als.run({ taskId }, fn);
  }

  /**
   * Turn task id bound to the CURRENT async context, or null.
   * Only a LIVE (still-running) task counts: a callback registered during a
   * finished turn (a debounce timer, a late promise chain) inherits that
   * turn's async context, and must NOT make a later turn look "nested".
   */
  currentTurnId() {
    const store = this._als.getStore();
    if (!store || !store.taskId) return null;
    const t = this._tasks.get(store.taskId);
    return t && t.state === "running" ? store.taskId : null;
  }

  /** The task this unit of work belongs to: async context first, then last-started. */
  getActiveId() {
    // A stale/missing scoped turn is not an unscoped legacy caller.
    // Never attribute its late result to a different, newer turn.
    if (this._als.getStore()) return this.currentTurnId();
    if (this._active && this._tasks.has(this._active)) return this._active;
    return null;
  }

  // ── v1.1: atomic checkpoint write (best-effort, never throws) ──────────
  _writeCheckpoint() {
    if (!this._dataDir) return; // memory-only mode — legacy behaviour intact
    try {
      const dir = getPath("systemDir", this._dataDir);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, CHECKPOINT_FILE);
      const _activeId = this.getActiveId();
      const _tracked = _activeId ? this._tasks.get(_activeId) : null;
      // Concurrency-safe: with parallel topics the single tracked task may have
      // already finished. Fall back to the most recently started task still in
      // "running" state so a crash is never missed while another turn is live.
      const active =
        _tracked && _tracked.state === "running"
          ? _tracked
          : [...this._tasks.values()].filter((t) => t.state === "running").pop() || null;
      const payload = active
        ? {
            taskId: active.id,
            requestedOutcome: active.requestedOutcome || null,
            state: active.state,
            startedAt: active.startedAt,
            stepsAttempted: (active.stepsAttempted || []).slice(-MAX_STEPS_IN_CHECKPOINT),
            unresolvedCount: (active.unresolved || []).length,
            savedAt: Date.now(),
          }
        : { taskId: null, savedAt: Date.now() }; // clear marker
      // batch146: shared atomic util (unique tmp + rename with bounded
      // EPERM/EACCES/EBUSY backoff, same scheme atomic-write.js uses for every
      // other hot state file). The old inline pair had NO Windows rename retry:
      // one AV/indexer EPERM dropped the checkpoint update AND left the scratch
      // tmp behind (silent catch below). A stale "running" checkpoint then feeds
      // recoverCrashedTurn() a false crash-recovery prompt on next boot.
      writeJsonAtomicSync(file, payload, 0); // spacing 0 = byte-parity with old JSON.stringify(payload)
    } catch (err) {
      // checkpointing must never break task execution — but a persistently
      // failing checkpoint write must be VISIBLE, not swallowed: the stale
      // "running" marker produces a false crash-recovery prompt on next boot.
      // Settle-once per error code so the hot path (every recordStep/start/
      // complete) warns once per failure class, not once per mutation.
      const key = `checkpoint-write:${(err && (err.code || err.message)) || "unknown"}`;
      if (!_cpWriteWarned.has(key)) {
        _cpWriteWarned.add(key);
        console.warn(`[task-state] checkpoint write failed (${key}) — crash recovery on next boot may be stale`);
      }
    }
  }

  // ── v1.1: boot-time crash detection ────────────────────────────────────
  /**
   * Detect a task that was mid-flight when the process died.
   * Returns the checkpoint payload (with .crashed = true) or null.
   * The caller decides how to surface it. This NEVER replays steps.
   */
  recoverCrashedTurn() {
    if (!this._dataDir) return null;
    try {
      const file = path.join(getPath("systemDir", this._dataDir), CHECKPOINT_FILE);
      if (!fs.existsSync(file)) return null;
      const cp = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!cp || !cp.taskId || cp.state !== "running") return null;
      // Only a checkpoint written BEFORE this boot counts as "crashed mid-turn".
      if (!cp.savedAt || cp.savedAt >= this._bootTime) return null;
      cp.crashed = true;
      return cp;
    } catch (_) {
      return null;
    }
  }

  // ── v1.1: clear checkpoint (after user answers, or task completes) ──────
  clearCheckpoint() {
    if (!this._dataDir) return;
    try {
      const file = path.join(getPath("systemDir", this._dataDir), CHECKPOINT_FILE);
      if (fs.existsSync(file)) fs.unlinkSync(file);
    } catch (_) {
      /* best-effort */
    }
  }

  // ── Start a new task ────────────────────────────────────────────────────
  start(taskId, requestedOutcome) {
    const state = {
      id: taskId,
      requestedOutcome,
      state: "running",
      stepsAttempted: [],
      unresolved: [],
      startedAt: Date.now(),
      completedAt: null,
      finalOutcome: null,
    };
    this._tasks.set(taskId, state);
    this._active = taskId;
    this._writeCheckpoint(); // v1.1
    return state;
  }

  // ── Record a tool step ──────────────────────────────────────────────────
  recordStep(taskId, toolName, args, result) {
    const task = this._tasks.get(taskId);
    if (!task || task.state !== "running") return;

    // FIX 2026-09-17: the old code did JSON.stringify(args).substring(0,300)
    // then JSON.parse() the TRUNCATED text — a guaranteed SyntaxError for any
    // args >300 chars. That exception escaped recordStep into executeTool, so
    // SUCCESSFUL tool calls were reported as TOOL FAILED (the LLM then redid
    // the work — the "redo loop"). Telemetry must never throw. Keep the
    // checkpoint small the CORRECT way: per-field preview caps, always valid.
    const step = {
      tool: toolName,
      args: (function _safeArgs() {
        try {
          if (!args || typeof args !== "object") return args == null ? {} : { value: String(args).substring(0, 120) };
          const out = {};
          for (const k of Object.keys(args)) {
            const v = args[k];
            if (typeof v === "string") out[k] = v.length > 120 ? v.substring(0, 120) + "\u2026" : v;
            else {
              try { JSON.stringify(v); out[k] = v; }
              catch (_) { /* non-fatal: telemetry only — one unserializable arg gets a placeholder; checkpoint integrity never depends on args */ out[k] = "[unserializable]"; }
            }
          }
          return out;
        } catch (_) { return {}; } // non-fatal: telemetry only — args snapshot is diagnostic; taskId/state/savedAt drive crash detection
      })(),
      success: !!result?.success,
      blocked: !!result?.blocked,
      outcome:
        result?.outcome || (result?.success ? OUTCOME.SAVED : result?.blocked ? OUTCOME.BLOCKED : OUTCOME.FAILED),
      error: result?.error?.substring(0, 200) || null,
      path: result?.path || null,
      ts: Date.now(),
    };

    // Checkpoint write is also telemetry — a failure here must never surface
    // as a tool failure. Wrap the bookkeeping separately from the step build.
    try {
      task.stepsAttempted.push(step);

      if (!step.success && !step.blocked && step.error) {
        task.unresolved.push({ tool: toolName, error: step.error });
      }

      this._writeCheckpoint(); // v1.1
    } catch (_) { /* non-fatal: telemetry only */ }
  }

  // ── Complete a task ─────────────────────────────────────────────────────
  complete(taskId) {
    const task = this._tasks.get(taskId);
    if (!task) return null;

    const steps = task.stepsAttempted;
    const successes = steps.filter((s) => s.success).length;
    const failures = steps.filter((s) => !s.success && !s.blocked).length;
    const blocked = steps.filter((s) => s.blocked).length;

    if (blocked > 0 && successes === 0) task.state = "blocked";
    else if (successes > 0 && failures === 0) task.state = "success";
    else if (successes > 0 && failures > 0) task.state = "partial";
    else if (failures > 0) task.state = "failed";
    else task.state = "success"; // no steps = trivial success

    task.completedAt = Date.now();
    task.finalOutcome = this._summariseOutcome(task);

    if (this._active === taskId) this._active = null;
    this._pruneTasks(); // long-session guard: bounded in-memory history
    this._writeCheckpoint(); // v1.1 — writes the "clear" marker (no active task)
    return task;
  }

  // ── Bounded history: drop oldest completed tasks (never the active one) ──
  _pruneTasks() {
    if (this._tasks.size <= MAX_RETAINED_TASKS) return;
    const completed = [...this._tasks.values()]
      .filter((t) => t.state !== "running" && t.id !== this.getActiveId())
      .sort((a, b) => (a.completedAt || a.startedAt || 0) - (b.completedAt || b.startedAt || 0));
    const excess = this._tasks.size - MAX_RETAINED_TASKS;
    for (let i = 0; i < excess && i < completed.length; i++) this._tasks.delete(completed[i].id);
  }

  // ── Get current active task ─────────────────────────────────────────────
  getActive() {
    const id = this.getActiveId();
    return id ? this._tasks.get(id) : null;
  }

  get(taskId) {
    return this._tasks.get(taskId);
  }

  // ── Human-readable completion summary (Issue #20) ──────────────────────
  _summariseOutcome(task) {
    const steps = task.stepsAttempted;
    if (steps.length === 0) return null;

    const saved = steps.filter((s) => s.success && s.path).map((s) => s.path);
    const attached = steps.filter((s) => s.outcome === OUTCOME.ATTACHED);
    const failed = steps.filter((s) => !s.success && !s.blocked);
    const blocked = steps.filter((s) => s.blocked);

    const parts = [];
    if (saved.length) parts.push(`✅ Saved: ${saved.map((p) => require("path").basename(p)).join(", ")}`);
    if (attached.length) parts.push(`📤 Sent to chat: ${attached.length} file(s)`);
    if (failed.length) parts.push(`❌ Failed: ${failed.map((s) => s.tool).join(", ")}`);
    if (blocked.length) parts.push(`🔒 Blocked: ${blocked.map((s) => s.tool).join(", ")}`);

    return parts.join(" | ") || null;
  }

  // ── Format status for AI response (Issue #20) ──────────────────────────
  formatStatusForUser(taskId) {
    const task = this._tasks.get(taskId);
    if (!task) return null;

    const statusIcon =
      {
        running: "🔄",
        success: "✅",
        partial: "⚠️",
        failed: "❌",
        blocked: "🔒",
      }[task.state] || "❓";

    const lines = [`${statusIcon} **Task status: ${task.state.toUpperCase()}**`];

    if (task.finalOutcome) lines.push(task.finalOutcome);

    if (task.unresolved.length > 0) {
      lines.push("");
      lines.push("**Unresolved blockers:**");
      for (const b of task.unresolved) {
        lines.push(`- ${b.tool}: ${b.error}`);
      }
    }

    return lines.join("\n");
  }
}

// Singleton for use across the runtime
const tracker = new TaskStateTracker();

module.exports = { tracker, TaskStateTracker };
