/**
 * Workspace Output Watcher
 * ─────────────────────────────────────────────────────────────────────────
 * ROOT-CAUSE FIX (2026-09-18): Files generated via shell_exec (python-docx,
 * matplotlib, ffmpeg, etc.) bypassed the chatroom rich-card pipeline entirely
 * — the file landed on disk, but the user never saw a file card in chat.
 *
 * Only these paths push cards today:
 *   - tool-generated files via ToolExecutor._notifyFileSaved (save_file,
 *     create_document, screenshot, PDF tools …)
 *   - attachments arriving via relay Phase-3
 *
 * This watcher closes the gap: it watches the workspace zones where shell-
 * generated deliverables land and pushes any NEW file through the exact same
 * pipeline (_notifyFileSaved → onFileSaved → rich-card-ready IPC), so EVERY
 * deliverable reaches the chatroom regardless of how it was created.
 *
 * Design (follows file-agent/watcher.js patterns):
 *  - Node fs.watch recursive (macOS/Windows), zero dependencies
 *  - 2.5s debounce per batch (shell scripts write multiple files)
 *  - Dedup: (path + mtime + size) — never double-pushes; also skips files
 *    already delivered by _notifyFileSaved within the last 60s
 *  - Quiet window: files older than 90s at watch-start are ignored (boot
 *    scan would otherwise replay the entire history on every restart)
 *  - Skips temp/hidden/lock artifacts; max size 50MB (matches relay cap)
 *  - Never throws into the caller — watcher errors are logged only
 */

const fs = require("fs");
const path = require("path");
const { getPath } = require("../runtime/paths");
let logger;
try {
  logger = require("../runtime/logger");
} catch (e) {
  // [W1109] module-logger not resolvable in this sandbox context — console
  // is the documented fallback; say so once instead of dying silently.
  console.debug(`[WorkspaceWatcher] runtime/logger unavailable (${e?.message || e}) — using console`);
  logger = console;
}

const DEBOUNCE_MS = 2500;
const MIN_AGE_MS = 90 * 1000; // ignore files older than this at start
const MAX_FILE_BYTES = 50 * 1024 * 1024;
// [D37-F001] Lower bound. A 0-byte artifact on disk means a writer crashed or
// was killed mid-write (python-docx / matplotlib / ffmpeg). Pushing it would
// send the user a broken rich card and upload an empty document to Telegram —
// the only gate is here (main.js onFile has no empty check).
const MIN_FILE_BYTES = 1;
const RECENT_PUSH_TTL_MS = 60 * 1000;
const SKIP_RE =
  /(^\.|~$|~\$|\.tmp$|\.part$|\.crdownload$|\.swp$|\.DS_Store$|\.pyc$|__pycache__|\.git[\/\\]|node_modules|Thumbs\.db|desktop\.ini)/i;

// Deliverable extensions worth a chat card (images + docs + media + archives)
const CARD_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".svg",
  ".bmp",
  ".docx",
  ".doc",
  ".pdf",
  ".xlsx",
  ".xls",
  ".csv",
  ".pptx",
  ".ppt",
  ".odt",
  ".ods",
  ".odp",
  ".rtf",
  ".md",
  ".html",
  ".xml",
  ".json",
  ".yaml",
  ".yml",
  ".mp3",
  ".wav",
  ".m4a",
  ".ogg",
  ".flac",
  ".mp4",
  ".mov",
  ".webm",
  ".mkv",
  ".zip",
  ".tar",
  ".gz",
  ".drawio",
  ".svg",
]);

class WorkspaceOutputWatcher {
  constructor(options = {}) {
    this._watchers = [];
    this._pending = new Map(); // path → {mtime, size}
    this._timer = null;
    this._startedAt = 0;
    this._recentPushes = new Map(); // "path::size" → ts (mirror of executor dedup)
    this._started = false;
    this._getExecutor = options.getExecutor || (() => null);
    this._dataDir = options.dataDir || null;
    // [2026-10-02] FIX: main.js passes `onFile` (chatroom-first push pipeline)
    // but this class never stored it — the whole 2026-09-27 chatroom-first
    // hardening in main.js was dead code. Store + prefer onFile, fall back to
    // executor path so both wiring styles work.
    this._onFile = typeof options.onFile === "function" ? options.onFile : null;
  }

  /** Start watching workspace output zones. Idempotent. */
  start() {
    if (this._started) return;
    this._startedAt = Date.now();
    this._started = true;

    const zones = [];
    const zoneNames = [
      "media",
      "generated", // v1.6.1 FIX (H2): charts/diagrams land in workspace/generated — was unwatched, shell charts never reached the chat pipeline
      "generatedAudio",
      "generatedVideo",
      "media",
      "userWorks",
      "inboxDated",
      "inboxNotes",
      "inboxData",
      "researchReports",
      "research",
      "output",
    ];
    for (const z of zoneNames) {
      try {
        const p = getPath(z, this._dataDir);
        if (p && !zones.includes(p)) zones.push(p);
      } catch (e) {
        // [W1109] zone not defined in this build — skip, but leave a trace.
        logger.debug(`[WorkspaceWatcher] zone "${z}" unavailable: ${e?.message || e}`);
      }
    }

    for (const zone of zones) {
      try {
        if (!fs.existsSync(zone)) fs.mkdirSync(zone, { recursive: true });
        const w = fs.watch(zone, { recursive: true, persistent: false }, (event, filename) => {
          if (!filename) return;
          this._onEvent(zone, filename);
        });
        w.on("error", (e) => logger.debug(`[WorkspaceWatcher] watch error ${zone}: ${e.message}`));
        this._watchers.push({ zone, w });
      } catch (e) {
        logger.debug(`[WorkspaceWatcher] cannot watch ${zone}: ${e.message}`);
      }
    }

    // Delayed initial sweep: catch files written during app boot (shell scripts
    // finishing right as the window opens) but ONLY fresh ones (MIN_AGE filter
    // prevents replaying history on every restart).
    // [DEEP-203] Track the boot-sweep timer: untracked, it survived stop() and
    // pushed files into chat after shutdown, and could fire into a cleared zone list.
    this._sweepTimer = setTimeout(() => {
      try {
        this._sweepZones(zones);
      } catch (e) {
        // [W1109] A dead boot sweep means shell deliverables written during
        // app start silently never reach the chat — surface it, don't bury it.
        logger.warn(`[WorkspaceWatcher] boot sweep failed: ${e?.message || e}`);
      }
    }, 15000);

    logger.debug(
      `[WorkspaceWatcher] 👁️ Watching ${this._watchers.length} workspace zones for shell-generated deliverables`,
    );
  }

  stop() {
    clearTimeout(this._timer);
    clearTimeout(this._sweepTimer); // [DEEP-203] cancel a pending boot sweep
    for (const { w } of this._watchers) {
      try {
        w.close();
      } catch (e) {
        // [W1109] close() on an already-dead FSWatcher can throw EPERM/ESRCH —
        // shutdown must still complete; leave a trace.
        logger.debug(`[WorkspaceWatcher] watcher close failed: ${e?.message || e}`);
      }
    }
    this._watchers = [];
    this._pending.clear();
    this._started = false;
    logger.debug("[WorkspaceWatcher] stopped");
  }

  _onEvent(zone, filename) {
    const full = path.join(zone, filename);
    if (SKIP_RE.test(full)) return;
    const ext = path.extname(full).toLowerCase();
    if (!CARD_EXTS.has(ext)) return;
    fs.stat(full, (err, st) => {
      if (err || !st.isFile()) return;
      if (st.size < MIN_FILE_BYTES) return; // D37-F001: empty writer artifact
      if (st.size > MAX_FILE_BYTES) return;
      // Boot-window guard: skip pre-existing files
      if (st.mtimeMs < this._startedAt - MIN_AGE_MS) return;
      this._pending.set(full, { mtime: st.mtimeMs, size: st.size });
      clearTimeout(this._timer);
      // [DEEP-203] _flush() is async and fire-and-forget here; an unhandled
      // rejection would escape this timer callback (the class contract promises
      // watcher errors are logged only).
      this._timer = setTimeout(() => {
        this._flush().catch((e) =>
          logger.debug(`[WorkspaceWatcher] debounce flush failed: ${e.message}`),
        );
      }, DEBOUNCE_MS);
    });
  }

  _sweepZones(zones) {
    for (const zone of zones) {
      let entries = [];
      try {
        entries = fs.readdirSync(zone, { withFileTypes: true });
      } catch (e) {
        // [W1109] unreadable/removed zone — skip it, but leave a trace so a
        // broken ACL isn't indistinguishable from "no files".
        logger.debug(`[WorkspaceWatcher] sweep readdir failed ${zone}: ${e?.message || e}`);
        continue;
      }
      for (const ent of entries) {
        if (!ent.isFile()) continue;
        const full = path.join(zone, ent.name);
        if (SKIP_RE.test(full)) continue;
        const ext = path.extname(full).toLowerCase();
        if (!CARD_EXTS.has(ext)) continue;
        try {
          const st = fs.statSync(full);
          if (st.size < MIN_FILE_BYTES) continue; // D37-F001: empty writer artifact
          if (st.size > MAX_FILE_BYTES) continue;
          if (st.mtimeMs < this._startedAt - MIN_AGE_MS) continue;
          this._pending.set(full, { mtime: st.mtimeMs, size: st.size });
        } catch (e) {
          // [W1109] vanished between readdir and stat, or unreadable — skip
          // this entry with a trace (a permanent EACCES here otherwise looks
          // identical to "nothing to push").
          logger.debug(`[WorkspaceWatcher] sweep stat failed ${full}: ${e?.message || e}`);
        }
      }
    }
    if (this._pending.size) {
      this._flush().catch((e) =>
        logger.debug(`[WorkspaceWatcher] sweep flush failed: ${e.message}`),
      );
    }
  }

  async _flush() {
    if (!this._pending.size) return;
    const items = [...this._pending.entries()];
    this._pending.clear();

    const executor = this._getExecutor();
    if (!executor || typeof executor._notifyFileSaved !== "function") {
      logger.debug(`[WorkspaceWatcher] ${items.length} file(s) seen but no executor — skipping push`);
      return;
    }

    const now = Date.now();
    for (const [filePath, meta] of items) {
      // Double-push guard vs _notifyFileSaved's own dedup (15s) — wider TTL here
      const key = `${filePath}::${meta.size}`;
      const last = this._recentPushes.get(key);
      if (last && now - last < RECENT_PUSH_TTL_MS) continue;
      this._recentPushes.set(key, now);
      if (this._recentPushes.size > 200) {
        for (const [k, t] of this._recentPushes) {
          if (now - t > RECENT_PUSH_TTL_MS) this._recentPushes.delete(k);
        }
      }

      const fileName = path.basename(filePath);
      try {
        // [P3-171] internal work artifacts (missions/AME, journals, tests,
        // logs, state) never become chat cards — Boss 2026-11-01 22:45.
        if (require("./delivery-guard").isInternalArtifact(filePath)) {
          logger.debug(`[WorkspaceWatcher] internal artifact NOT pushed → chat: ${fileName}`);
          continue;
        }
        logger.debug(`[WorkspaceWatcher] 📤 pushing shell-generated file → chat: ${fileName}`);
        // [2026-10-02] FIX: prefer main.js onFile (chatroom-first pipeline:
        // rich-card-ready + Telegram document). Fall back to the legacy
        // executor path when onFile was not wired.
        if (this._onFile) {
          await this._onFile(filePath);
        } else {
          await executor._notifyFileSaved(filePath, fileName);
        }
      } catch (e) {
        logger.debug(`[WorkspaceWatcher] push failed ${fileName}: ${e.message}`);
      }
    }
  }

  get watchedZones() {
    return this._watchers.map((x) => x.zone);
  }
  get isRunning() {
    return this._started;
  }
}

module.exports = { WorkspaceOutputWatcher };
