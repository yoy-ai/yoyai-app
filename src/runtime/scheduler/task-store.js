/**
 * TaskStore — Persistent task storage
 * Saves/loads scheduled tasks to %APPDATA%/yoyai/data/profile/tasks/system/scheduled.json
 * All tasks survive app restarts.
 *
 * Phase 1 fixes (Apr 2026):
 *   - Legacy path migration (tasks/scheduled.json → canonical path)
 *   - Fingerprint assertion (never save a task without a fingerprint)
 *   - Task limit enforcement (max 20 active tasks)
 *   - Task expiry (auto-remove tasks older than 30 days with no fires)
 */

const path = require("path");
const fs = require("fs");
const logger = require("../logger.js");
const { getPath } = require("../paths"); // canonical path map

const MAX_TASKS = 20;
const MAX_MONITORS = 20;
const MAX_QUEUE = 50;

class TaskStore {
  constructor(dataDir) {
    this.dataDir = dataDir || require("../paths").getPath("tasks");
    this.filePath = getPath("scheduled", this.dataDir);
    this._ensureDir();
    this._migrateLegacyPath();
  }

  _ensureDir() {
    try {
      // Ensure both dataDir AND the parent dir of filePath exist
      // filePath = dataDir + "system/scheduled.json" — system/ subdirectory must be created
      if (!fs.existsSync(this.dataDir)) fs.mkdirSync(this.dataDir, { recursive: true });
      // Ensure the parent directory of filePath exists (e.g. system/ subdirectory)
      const fileDir = path.dirname(this.filePath);
      if (!fs.existsSync(fileDir)) fs.mkdirSync(fileDir, { recursive: true });
    } catch (e) {
      // 2026-09-15: was debug => a task store that cannot create its dir silently
      // loses every scheduled task. Lift to warn so the failure is observable.
      logger.warn("[TaskStore] Dir error (tasks may not persist):", e.message);
    }
  }

  /**
   * Migrate legacy tasks/scheduled.json → canonical profile/tasks/system/scheduled.json
   * Runs once — renames the old file after successful migration.
   */
  _migrateLegacyPath() {
    try {
      // Legacy path: <dataDir>/../../tasks/scheduled.json (two levels up from profile/tasks)
      // For instance builds: <dataRoot>/tasks/scheduled.json
      const parts = this.dataDir.replace(/\/+$/, "").split(path.sep);
      // Go up until we find the instance root (e.g. ~/YOY/Brian)
      const legacyBase = parts.slice(0, -2).join(path.sep); // remove profile/tasks
      const legacyPath = path.join(legacyBase, "tasks", "scheduled.json");

      if (!fs.existsSync(legacyPath)) return;

      const currentData = this.load();
      let legacyData;
      try {
        legacyData = JSON.parse(fs.readFileSync(legacyPath, "utf8"));
      } catch (e) {
        return; // Can't read legacy — skip
      }

      const legacyTasks = legacyData.tasks || [];
      if (legacyTasks.length === 0) {
        // Empty legacy file — just rename it
        fs.renameSync(legacyPath, legacyPath + ".migrated");
        return;
      }

      // Merge: add legacy tasks that don't already exist (by ID)
      // Apply fingerprint guard + dedup during migration
      const existingIds = new Set((currentData.tasks || []).map((t) => t.id));
      const existingFps = new Set(
        (currentData.tasks || []).filter((t) => t.fingerprint && t.fingerprint !== "NONE").map((t) => t.fingerprint),
      );
      let merged = 0;
      let skipped = 0;
      for (const task of legacyTasks) {
        if (existingIds.has(task.id)) {
          skipped++;
          continue;
        }
        // Generate fingerprint if missing
        if (!task.fingerprint || task.fingerprint === "NONE") {
          task.fingerprint = this._generateFingerprint(task.message || "", task.type || "once");
        }
        // Skip if duplicate by fingerprint
        if (existingFps.has(task.fingerprint)) {
          skipped++;
          continue;
        }
        existingFps.add(task.fingerprint);
        currentData.tasks.push(task);
        merged++;
      }

      if (merged > 0) {
        this.save(currentData);
        logger.debug(
          `[TaskStore] Migrated ${merged} tasks from legacy path (${skipped} duplicates skipped): ${legacyPath}`,
        );
      } else if (skipped > 0) {
        logger.debug(`[TaskStore] Legacy migration: ${skipped} duplicates skipped, nothing to merge`);
      }

      // Rename legacy file to prevent re-migration
      fs.renameSync(legacyPath, legacyPath + ".migrated");
      logger.debug("[TaskStore] Legacy file renamed to .migrated");
    } catch (e) {
      logger.debug("[TaskStore] Legacy migration error (non-fatal):", e.message);
    }
  }

  load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
        // 2026-10-26: format normalisation (root cause of silent chain death).
        // Older writers and the AME arm script persist a BARE ARRAY, but every CRUD
        // path below assumes { tasks, monitors, queue }. Without this, data.tasks is
        // undefined → scheduler sees 0 tasks → armed cycles never fire and the chain
        // dies silently for hours (observed 10:15→21:03, 11h dead).
        if (Array.isArray(raw)) return { tasks: raw, monitors: [], queue: [] };
        if (!raw || typeof raw !== "object") return { tasks: [], monitors: [], queue: [] };
        if (!Array.isArray(raw.tasks)) raw.tasks = [];
        if (!Array.isArray(raw.monitors)) raw.monitors = [];
        if (!Array.isArray(raw.queue)) raw.queue = [];
        // 2026-10-26: field-type coercion (root cause of 'Invalid time value' crash).
        // A writer (AME C376 arm script) persisted fireAt/createdAt as numeric STRINGS;
        // new Date('1792969701374') throws Invalid time value, killing every
        // manage_schedule call. Coerce numeric-string timestamps on load.
        for (const t of raw.tasks) {
          if (t && typeof t === "object") {
            for (const k of ["fireAt", "createdAt", "firedAt", "nextRunAt"]) {
              if (typeof t[k] === "string" && t[k].trim() !== "" && !Number.isNaN(Number(t[k]))) {
                t[k] = Number(t[k]);
              }
            }
          }
        }
        return raw;
      }
    } catch (e) {
      // 2026-09-15: was debug => a corrupt/locked task file made every scheduled task
      // vanish with no trace. Lift to warn.
      logger.warn("[TaskStore] Load error (scheduled tasks unavailable):", e.message);
    }
    return { tasks: [], monitors: [], queue: [] };
  }

  save(data) {
    try {
      // 2026-10-17: atomic write (temp+rename) — a non-atomic writeFileSync truncates
      // the scheduler state to 0 bytes before writing; a concurrent reader (the scheduler
      // fires tasks in parallel) could read a partial file → corruption / lost tasks.
      require("../util/atomic-write").writeJsonAtomicSync(this.filePath, data);
    } catch (e) {
      logger.warn("[TaskStore] Save error:", e.message);
    }
  }

  addTask(task) {
    // Guard: fingerprint must be set (prevents zombie tasks with NONE)
    if (!task.fingerprint || task.fingerprint === "NONE") {
      console.warn("[TaskStore] Rejecting task without valid fingerprint:", (task.message || "").slice(0, 40));
      return null;
    }

    const data = this.load();

    // Guard: task limit
    const activeTasks = data.tasks.filter((t) => t.status !== "DONE");
    if (activeTasks.length >= MAX_TASKS) {
      console.warn(`[TaskStore] Task limit reached (${MAX_TASKS}). Rejecting:`, (task.message || "").slice(0, 40));
      return null;
    }

    data.tasks.push(task);
    this.save(data);
    return task;
  }

  removeTask(id) {
    const data = this.load();
    data.tasks = data.tasks.filter((t) => t.id !== id);
    this.save(data);
  }

  updateTask(id, patch) {
    const data = this.load();
    const idx = data.tasks.findIndex((t) => t.id === id);
    if (idx >= 0) {
      data.tasks[idx] = { ...data.tasks[idx], ...patch };
      this.save(data);
    }
  }

  getTasks() {
    return this.load().tasks;
  }
  getMonitors() {
    return this.load().monitors;
  }
  getQueue() {
    return this.load().queue;
  }

  addMonitor(monitor) {
    const data = this.load();
    // D20-F002: enforce a cap (mirrors addTask) — previously unbounded growth.
    if ((data.monitors || []).length >= MAX_MONITORS) {
      console.warn(`[TaskStore] Monitor limit reached (${MAX_MONITORS}). Rejecting.`);
      return null;
    }
    data.monitors.push(monitor);
    this.save(data);
    return monitor;
  }

  removeMonitor(id) {
    const data = this.load();
    data.monitors = data.monitors.filter((m) => m.id !== id);
    this.save(data);
  }

  addToQueue(item) {
    const data = this.load();
    // D20-F002: enforce a cap (mirrors addTask) — previously unbounded growth.
    if ((data.queue || []).length >= MAX_QUEUE) {
      console.warn(`[TaskStore] Queue limit reached (${MAX_QUEUE}). Rejecting.`);
      return null;
    }
    data.queue.push(item);
    this.save(data);
    return item;
  }

  removeFromQueue(id) {
    const data = this.load();
    data.queue = data.queue.filter((q) => q.id !== id);
    this.save(data);
  }

  /**
   * D20-F001: Atomic in-place update of a queued item.
   * Avoids the remove()->add() window where a crash between the two calls
   * permanently loses the task (removed from disk but never re-added).
   */
  updateInQueue(id, patch) {
    const data = this.load();
    const idx = (data.queue || []).findIndex((q) => q.id === id);
    if (idx < 0) return null;
    data.queue[idx] = { ...data.queue[idx], ...patch };
    this.save(data);
    return data.queue[idx];
  }

  /**
   * Generate a fingerprint for dedup based on message content + type.
   * Simplified version of Scheduler._fingerprint() for use during migration.
   */
  _generateFingerprint(message, type) {
    /*
     * SECURITY NOTE (T2-BC wave-16): eslint security/detect-unsafe-regex flags
     * the 2 schedule-prefix strips below (L272, L273). Both are MEASURED
     * LINEAR.
     *
     * Why they are linear, structurally:
     *  - The optional `(at\s+)?` group starts with the mandatory literal `at`,
     *    so it is not enterable on whitespace, and the following `\d{1,2}` is
     *    disjoint from `\s`. Each repetition has a single feasible split.
     *  - `(:\d{2})?` is colon-anchored (fixed width 2) and `(am|pm)?` is
     *    literal-anchored; neither can absorb an arbitrary run.
     *
     * Measured (adversarial shapes x 8/16/32/64/128/256KB, best-of-9,
     * doubling-size ratio; linear == 2.0):
     *    L272 "every"+N spaces+"!": 1.97, 2.00, 1.89, 2.00, 1.91
     *    L272 "daily 1 " repeated:  1.89, 2.00, 2.01, 2.00, 1.94
     *    L273 "1 " repeated:        1.94, 1.97, 2.00, 2.13, 1.75
     *    absolute: 0.68ms at 256KB (L272), 1.00ms at 256KB (L273)
     *  -> flat per-byte, no super-linear behaviour.
     *
     * Scoped disable only; rule stays on repo-wide.
     */
    const normalized = (message || "")
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, "")
      // Strip schedule prefixes — "daily at 9am", "every week", etc.
      // eslint-disable-next-line security/detect-unsafe-regex -- measured linear x2.00 per doubling to 256KB; optional group literal-anchored on `at`. See SECURITY NOTE above
      .replace(/\b(daily|weekly|every)\s+(at\s+)?\d{1,2}(:\d{2})?\s*(am|pm)?\b/g, "")
      // eslint-disable-next-line security/detect-unsafe-regex -- measured linear x2.00 per doubling to 256KB; colon/literal-anchored optionals. See SECURITY NOTE above
      .replace(/\b(at\s+)?\d{1,2}(:\d{2})?\s*(am|pm)\b/g, "")
      // Strip ALL common filler + action words + location qualifiers that cause false uniqueness
      .replace(/\b(the|a|an|current|latest|please|and|on|for|of|to|check|alert|notify|if|it|is|drops?|me|user)\b/gi, "")
      .replace(/\s+/g, " ")
      .trim();
    // Take first 6 significant words (core meaning) — strips trailing noise
    const words = normalized.split(" ").filter((w) => w.length > 1);
    const core = words.slice(0, 6).join(" ");
    // Simple hash
    let hash = 0;
    for (let i = 0; i < core.length; i++) {
      hash = ((hash << 5) - hash + core.charCodeAt(i)) | 0;
    }
    return `${type}:${hash}`;
  }

  /**
   * [W1115] Collapse a duplicate fingerprint onto the surviving task.
   * Extracted verbatim from cleanupStale(): its inline branch stack measured
   * cognitive complexity 32 against the 30 limit. Pure move, no behaviour change.
   * Keeps the [W1114] rule — the task that actually ran is the one worth keeping.
   */
  _collapseDuplicate(cleaned, task) {
    const prevIdx = cleaned.findIndex((t) => t.fingerprint === task.fingerprint);
    const prev = prevIdx >= 0 ? cleaned[prevIdx] : null;
    const ran = (t) => Number(t.fireCount) || 0;
    if (prev && ran(task) > ran(prev)) cleaned[prevIdx] = task;
  }

  /**
   * [W1115] Expired = never fired AND created more than 30 days ago.
   * Extracted verbatim from cleanupStale() (same pure-move rationale).
   */
  _isExpired(task) {
    const age = Date.now() - (task.createdAt || 0);
    return task.fireCount === 0 && age > 30 * 24 * 60 * 60 * 1000;
  }

  /**
   * [W1115] Enforce MAX_TASKS by VALUE, never by position ([W1114]).
   * Extracted verbatim from cleanupStale(); returns how many tasks were dropped.
   */
  _enforceTaskLimit(cleaned) {
    if (cleaned.length <= MAX_TASKS) return 0;
    const live = (t) => Number(t.intervalMs) > 0 || (t.fireCount || 0) > 0;
    const excess = cleaned.length - MAX_TASKS;
    const drop = new Set();
    for (const t of cleaned.filter((x) => !live(x))) {
      if (drop.size >= excess) break;
      drop.add(t);
    }
    if (drop.size < excess) {
      for (const t of cleaned.filter(live)) {
        if (drop.size >= excess) break;
        drop.add(t);
      }
    }
    const kept = cleaned.filter((t) => !drop.has(t));
    const dropped = cleaned.length - kept.length;
    cleaned.length = 0;
    cleaned.push(...kept);
    return dropped;
  }

  /**
   * Startup cleanup — remove tasks with missing/invalid fingerprints,
   * deduplicate by fingerprint, enforce task limit.
   * Called once during scheduler startup.
   */
  cleanupStale() {
    const data = this.load();
    if (!data.tasks || data.tasks.length === 0) return { removed: 0, deduped: 0 };

    let removed = 0;
    let deduped = 0;
    const seen = new Set();
    const cleaned = [];

    for (const task of data.tasks) {
      // Generate fingerprint if missing
      if (!task.fingerprint || task.fingerprint === "NONE") {
        task.fingerprint = this._generateFingerprint(task.message || "", task.type || "once");
      }

      // Dedup by fingerprint — [W1114]: keep the task that actually runs.
      if (seen.has(task.fingerprint)) {
        this._collapseDuplicate(cleaned, task);
        deduped++;
        continue;
      }
      seen.add(task.fingerprint);

      // Remove expired tasks (never fired, created > 30 days ago)
      if (this._isExpired(task)) {
        removed++;
        continue;
      }

      cleaned.push(task);
    }

    // Enforce task limit by value, never by position ([W1114] — see _enforceTaskLimit).
    removed += this._enforceTaskLimit(cleaned);

    if (removed > 0 || deduped > 0) {
      data.tasks = cleaned;
      this.save(data);
      logger.debug(
        `[TaskStore] Cleanup: removed ${removed} expired, ${deduped} duplicates. ${cleaned.length} remaining.`,
      );
    }

    return { removed, deduped, remaining: cleaned.length };
  }
}

module.exports = { TaskStore };
