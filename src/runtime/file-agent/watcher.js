/**
 * FileAgent FolderWatcher
 * ─────────────────────────────────────────────────────────────────────────────
 * Watches registered knowledge folders for new/changed files.
 * Triggers incremental re-scan on a 3-second debounce after file events.
 *
 * Uses Node.js built-in fs.watch (no chokidar dependency).
 * Recursive watching supported on macOS + Windows.
 * Falls back to non-recursive on Linux (kernel limitation).
 */

const fs = require("fs");
const path = require("path");
const logger = require('../logger.js');
const boundary = require("../util/boundary-fs");

const DEBOUNCE_MS = 3000; // wait 3s after last event before scanning
const SKIP_PATTERNS = /^\.|~$|\.tmp$|\.part$|desktop\.ini|Thumbs\.db/i;
const MAX_AUTO_INGEST_BATCH = 20; // max files per auto-ingest batch — prevents flood crashes

class FolderWatcher {
  constructor() {
    this._watchers = new Map(); // folderPath → FSWatcher
    this._timer = null; // debounce timer
    this._deleteTimer = null; // separate debounce for deletes
    this._onNewFiles = null; // callback(changedPaths[]) → triggers ingestion
    this._onDeleteFiles = null; // callback(deletedPaths[]) → triggers KB cleanup
    this._pending = new Set(); // paths changed since last flush
    this._pendingDeletes = new Set(); // paths deleted since last flush
    this._ready = false;
  }

  /**
   * Start watching. Call once FileAgent is initialized.
   * @param {function} onNewFiles — async (paths[]) callback, called with debounced changes
   * @param {function} [onDeleteFiles] — async (paths[]) callback, called with debounced deletes
   */
  start(onNewFiles, onDeleteFiles) {
    this._onNewFiles = onNewFiles;
    this._onDeleteFiles = onDeleteFiles || null;
    this._ready = true;
    logger.debug("[FolderWatcher] ✅ Ready");
  }

  /**
   * Add a folder to watch (idempotent — safe to call multiple times).
   * @param {string} folderPath
   */
  watch(folderPath) {
    if (!this._ready || !folderPath) return;
    if (this._watchers.has(folderPath)) return; // already watching
    if (!boundary.exists(folderPath)) {
      try {
        boundary.mkdirp(folderPath);
      } catch (_) {
        return;
      }
    }

    try {
      // fs.watch({ recursive: true }) is macOS/Windows-only; on Linux it throws —
      // degrade to non-recursive (documented fallback) instead of failing the watcher.
      const canRecursive = process.platform !== "linux";
      const watcher = boundary.watch(folderPath, { recursive: canRecursive, persistent: false }, (event, filename) => {
        if (!filename) return;
        if (SKIP_PATTERNS.test(filename)) return;

        const fullPath = path.join(folderPath, filename);

        // ASYNC handler — fs.promises never blocks the main loop, even on
        // cloud mounts where every stat is a network round-trip (2026-08-19
        // freeze fix: this was sync existsSync + statSync before).
        const handleEvent = async () => {
          try {
            // Detect delete: 'rename' event + file no longer exists = delete
            if (event === "rename") {
              let exists = true;
              try {
                await fs.promises.access(fullPath);
              } catch (_) {
                exists = false;
              }
              if (!exists) {
                // File was deleted or moved away
                this._pendingDeletes.add(fullPath);
                this._scheduleDeleteFlush();
                return;
              }
            }

            // File exists — queue for ingestion (async stat, no loop block)
            const st = await boundary.promises.stat(fullPath);
            if (st.isFile()) {
              this._pending.add(fullPath);
              this._scheduleFlush();
            }
          } catch(_){if(global.YOY_DEBUG)console.warn('[catch]',_?.message?_.message:String(_).slice(0,80))}
        };
        handleEvent();
      });

      watcher.on("error", (e) => {
        logger.debug(`[FolderWatcher] Watcher error for ${folderPath}: ${e.message}`);
        this._watchers.delete(folderPath);
      });

      this._watchers.set(folderPath, watcher);
      logger.debug(`[FolderWatcher] 👁️  Watching: ${folderPath}`);
    } catch (e) {
      logger.debug(`[FolderWatcher] Cannot watch ${folderPath}: ${e.message}`);
    }
  }

  /**
   * Stop watching a folder.
   */
  unwatch(folderPath) {
    const w = this._watchers.get(folderPath);
    if (w) {
      try {
        w.close();
      } catch(_){if(global.YOY_DEBUG)console.warn('[catch]',_?.message?_.message:String(_).slice(0,80))}
    }
    this._watchers.delete(folderPath);
    logger.debug(`[FolderWatcher] 🔕 Stopped watching: ${folderPath}`);
  }

  /**
   * Stop all watchers.
   */
  stop() {
    clearTimeout(this._timer);
    clearTimeout(this._deleteTimer);
    for (const [, w] of this._watchers) {
      try {
        w.close();
      } catch(_){if(global.YOY_DEBUG)console.warn('[catch]',_?.message?_.message:String(_).slice(0,80))}
    }
    this._watchers.clear();
    this._pending.clear();
    this._pendingDeletes.clear();
    this._ready = false;
    logger.debug("[FolderWatcher] Stopped all watchers");
  }

  // ── Internal ────────────────────────────────────────────────────────────────

  _scheduleFlush() {
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this._flush(), DEBOUNCE_MS);
  }

  _scheduleDeleteFlush() {
    clearTimeout(this._deleteTimer);
    this._deleteTimer = setTimeout(() => this._flushDeletes(), DEBOUNCE_MS);
  }

  async _flush() {
    if (!this._pending.size || !this._onNewFiles) return;

    const paths = [...this._pending];
    this._pending.clear();

    // Throttle: only send MAX_AUTO_INGEST_BATCH at a time, re-queue the rest
    if (paths.length > MAX_AUTO_INGEST_BATCH) {
      const batch = paths.slice(0, MAX_AUTO_INGEST_BATCH);
      const overflow = paths.slice(MAX_AUTO_INGEST_BATCH);
      // Re-queue overflow — will be picked up on next flush cycle
      for (const p of overflow) this._pending.add(p);
      logger.debug(
        `[FolderWatcher] 🔔 Throttled: processing ${batch.length}/${paths.length} files (${overflow.length} queued for next cycle)`,
      );
      try {
        await this._onNewFiles(batch);
      } catch (e) {
        console.error("[FolderWatcher] Ingestion callback error:", e.message);
      }
      // Schedule next cycle for overflow
      if (this._pending.size > 0) this._scheduleFlush();
      return;
    }

    logger.debug(`[FolderWatcher] 🔔 ${paths.length} new/changed file(s) — triggering ingestion`);
    try {
      await this._onNewFiles(paths);
    } catch (e) {
      console.error("[FolderWatcher] Ingestion callback error:", e.message);
    }
  }

  async _flushDeletes() {
    if (!this._pendingDeletes.size || !this._onDeleteFiles) return;

    const paths = [...this._pendingDeletes];
    this._pendingDeletes.clear();

    logger.debug(`[FolderWatcher] 🗑️  ${paths.length} file(s) deleted — triggering KB cleanup`);
    try {
      await this._onDeleteFiles(paths);
    } catch (e) {
      console.error("[FolderWatcher] Delete callback error:", e.message);
    }
  }

  get watchedFolders() {
    return [...this._watchers.keys()];
  }
}

const folderWatcher = new FolderWatcher();
module.exports = { folderWatcher, FolderWatcher };
