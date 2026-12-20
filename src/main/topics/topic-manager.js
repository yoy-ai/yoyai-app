/**
 * YOY Topic Manager — Backend Core
 *
 * Manages the lifecycle of conversation topics. Each topic has its own
 * chat history, GraduatedSummarizer state, and WARRIOR_WAKEUP snapshot.
 * Global memory (DCI, learning, KB) is shared across all topics.
 *
 * Premium feature — free users get HOME topic only.
 */

const path = require("path");
const boundary = require("../../runtime/util/boundary-fs"); // single owner for non-literal fs (queue row 6.0, #3775 doctrine)
const logger = require("../../runtime/logger");
const { getPath } = require("../../runtime/paths");

// ── Constants ────────────────────────────────────────────────────────────────

const MAX_ACTIVE_TOPICS = 20;
const HOME_TOPIC_ID = "home";
const HOME_TOPIC_NAME = "HOME";

// ── Bounded degraded trail (W1120) ───────────────────────────────────────────
// These catch blocks are genuine best-effort (a failed .tmp unlink must not
// abort the sweep), but they used to leave ZERO forensic trace: a disk that is
// permanently EACCES on the topics dir looked identical to a clean sweep, and a
// backup that could not be deleted looked identical to a successful clear
// (D23-F001: that is exactly how "cleared" messages resurrect on reload).
// Each site may emit at most TRAIL_CAP distinct lines per process, deduped by
// `site:code`. Only err.code / err.name is read — never err.message, which for
// fs errors embeds absolute paths and for JSON errors embeds file fragments.
const TRAIL_CAP = 5;
function trailCode(err) {
  const code = err && (err.code || err.name);
  return typeof code === "string" && code ? code : "unknown";
}
// Judge-only helper: returns the line to log, or null when over budget.
function trailLine(seen, site, err) {
  const key = site + ":" + trailCode(err);
  if (seen.has(key) || seen.size >= TRAIL_CAP) return null;
  seen.add(key);
  return `[Topics] degraded ${site} (${trailCode(err)})`;
}

// ── Topic Manager ────────────────────────────────────────────────────────────

class TopicManager {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.meta = null; // topic index + active topic ID
    this._activeTopicId = HOME_TOPIC_ID;
    this._trailSeen = new Set(); // bounded degraded-trail dedupe
  }

  /** Bounded degraded trail: returns a line to log, or null when over budget. */
  _trail(site, err) {
    return trailLine(this._trailSeen, site, err);
  }

  // ── Initialization ──────────────────────────────────────────────────────

  /**
   * Initialize the topic system. Called once at relay startup.
   * - Creates topics/ directory structure
   * - Migrates existing chat_history.json to topics/home/history.json
   * - Loads or creates meta.json
   */
  async init() {
    const topicsDir = this._topicsDir();

    // Create directory structure
    if (!boundary.exists(topicsDir)) {
      boundary.mkdirp(topicsDir);
      logger.info("[Topics] Created topics directory");
    }

    // u007 crash recovery: sweep orphaned atomic-write temp files left behind
    // by a process that died between writeFileSync(tmp) and renameSync(tmp,file).
    this._sweepOrphanedTmp();

    // Load or create meta.json
    await this._loadMeta();

    // Ensure HOME topic always exists
    await this._ensureHomeTopic();

    // Migrate existing chat history if needed
    await this._migrateHistory();

    // 2026-09-26: one-time backfill of legacy internal-marker blocks
    // ([[INTERNAL-MEMORY-CONTEXT]]) from history / knowledge / link files
    // written before the runtime sanitizers existed. Idempotent.
    try {
      const { runInternalMarkerMigration } = require("../../runtime/internal-marker-migration");
      runInternalMarkerMigration(this.dataDir);
    } catch (e) {
      logger.warn("[Topics] internal-marker migration failed:", e.message);
    }

    logger.info(`[Topics] Initialized — ${this.meta.topics.length} topic(s), active: ${this._activeTopicId}`);
    return this;
  }

  // ── Path Helpers ──────────────────────────────────────────────────────────

  _topicsDir() {
    return getPath("topics", this.dataDir);
  }

  _metaFile() {
    return path.join(this._topicsDir(), "meta.json");
  }

  _topicDir(topicId) {
    return path.join(this._topicsDir(), topicId);
  }

  _historyFile(topicId) {
    return path.join(this._topicDir(topicId), "history.json");
  }

  _oldHistoryFile() {
    return getPath("chatHistory", this.dataDir);
  }

  /**
   * u007 crash recovery — remove orphaned atomic-write temp files
   * (`<file>.tmp.<pid>.<rand>`) left behind when a process died between
   * writeFileSync(tmp) and renameSync(tmp, file). Safe: only unlinks files
   * matching the exact atomic-tmp suffix pattern; never touches real files.
   * Returns the number of temp files removed.
   */
  _sweepOrphanedTmp() {
    let removed = 0;
    let unlinkFailures = 0;
    const scan = (dir) => {
      let entries;
      try {
        entries = boundary.readdir(dir, { withFileTypes: true });
      } catch (_) {
        return;
      }
      for (const ent of entries) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          scan(full);
        } else if (/\.tmp\.\d+\.[a-z0-9]+$/.test(ent.name)) {
          try {
            boundary.remove(full);
            removed++;
          } catch (e) {
            // Non-critical for this sweep (keep scanning), but never silent:
            // a permanently unremovable .tmp is a leak that grows every crash.
            unlinkFailures++;
            const trail = this._trail("sweepOrphanedTmp.unlink", e);
            if (trail) logger.warn(trail);
          }
        }
      }
    };
    scan(this._topicsDir());
    if (removed > 0) logger.info(`[Topics] Swept ${removed} orphaned .tmp file(s) after crash`);
    if (unlinkFailures > 0) {
      logger.warn(`[Topics] ${unlinkFailures} orphaned .tmp file(s) could not be removed`);
    }
    return removed;
  }

  // ── Meta Management ───────────────────────────────────────────────────────

  /**
   * SINGLE OWNER for topic-name coercion (was duplicated in _loadMeta + createTopic).
   * Callers have passed objects (e.g. {name: "X", icon: "..."}) which crash the
   * renderer's _renderTopicList at t.name.toLowerCase(). Never store non-string names.
   * @param {*} name raw name from any caller
   * @param {string} fallback default when unparseable/empty
   * @param {string} trailTag bounded-log tag for the String() failure path
   * @returns {string} a safe non-empty string name
   */
  _coerceTopicName(name, fallback, trailTag) {
    if (typeof name === "string") return name.trim() || fallback;
    if (name && typeof name === "object" && typeof name.name === "string") {
      return name.name.trim() || fallback;
    }
    if (name !== null && name !== undefined) {
      try {
        return String(name).trim() || fallback;
      } catch (e) {
        const trail = this._trail(trailTag, e);
        if (trail) logger.warn(trail);
        return fallback;
      }
    }
    return fallback;
  }

  /**
   * SELF-HEALING: normalize any corrupt topic names (objects/arrays/numbers)
   * that would crash renderer's _renderTopicList (t.name.toLowerCase()).
   * Legacy bug: test harnesses passed {name: X} objects as names.
   * @returns {boolean} true if any topic name was rewritten
   */
  _normalizeTopicNames() {
    if (!Array.isArray(this.meta.topics)) return false;
    let changed = false;
    for (const t of this.meta.topics) {
      if (t && typeof t.name !== "string") {
        t.name = this._coerceTopicName(t.name, "Untitled", "_loadMeta.normalizeName");
        changed = true;
      }
    }
    return changed;
  }

  /**
   * [2026-11-20 Charles] Coerce a parsed meta.json into a shape the rest of the class can trust.
   *
   * Valid JSON is not a valid meta. Anything that parses but lacks `topics` as an array reaches
   * `this.meta.topics.find(...)` in _ensureHomeTopic and throws
   *   "Cannot read properties of undefined (reading 'find')"
   * which aborts topic init entirely — and an uninitialised topic manager silently routes history WRITES to the
   * legacy profile/chat_history.json, which the next boot does not read. That is the "restart shows old
   * conversations" failure, and it is caused by a file, not by a user.
   *
   * Never throws: a bad shape is repaired, recorded, and persisted by the caller.
   * @param {*} parsed raw JSON value
   * @returns {{meta: object, changed: boolean, reason: string}}
   */
  _coerceMetaShape(parsed) {
    const reasons = [];
    let meta;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      reasons.push(`meta was ${Array.isArray(parsed) ? "array" : typeof parsed}`);
      meta = {};
    } else {
      meta = parsed;
    }

    if (!Array.isArray(meta.topics)) {
      reasons.push(`topics was ${meta.topics === undefined ? "missing" : typeof meta.topics}`);
      meta.topics = [];
    }

    // Drop entries that cannot be addressed by id at all (nothing can render or open them).
    const before = meta.topics.length;
    meta.topics = meta.topics.filter((t) => t && typeof t === "object" && typeof t.id === "string" && t.id);
    if (meta.topics.length !== before) reasons.push(`${before - meta.topics.length} topic(s) without a string id dropped`);

    if (typeof meta.activeTopicId !== "string" || !meta.activeTopicId) {
      reasons.push(`activeTopicId was ${meta.activeTopicId === undefined ? "missing" : typeof meta.activeTopicId}`);
      meta.activeTopicId = HOME_TOPIC_ID;
    }

    if (typeof meta.version !== "number") meta.version = 1;
    if (typeof meta.createdAt !== "string") meta.createdAt = new Date().toISOString();

    return { meta, changed: reasons.length > 0, reason: reasons.join("; ") };
  }

  async _loadMeta() {
    const metaFile = this._metaFile();

    if (boundary.exists(metaFile)) {
      try {
        const parsed = JSON.parse(boundary.read(metaFile, "utf8"));
        // [2026-11-20 Charles] STRUCTURAL validation, not just JSON validity.
        // A meta.json that parses but lacks a `topics` array (older schema, hand-edited file, or a writer that
        // omitted the field) crashed _ensureHomeTopic with "Cannot read properties of undefined (reading 'find')".
        // The whole topic system then failed to initialise, which silently sends history writes to the LEGACY
        // profile/chat_history.json — the "restart shows old conversations" bug. Valid JSON is not a valid meta.
        const healed = this._coerceMetaShape(parsed);
        this.meta = healed.meta;
        if (healed.changed) {
          logger.warn("[Topics] Self-healing: meta.json missing/invalid fields — repaired:", healed.reason);
          await this._saveMeta();
        }
        this._activeTopicId = this.meta.activeTopicId || HOME_TOPIC_ID;
        if (this._normalizeTopicNames()) {
          logger.warn("[Topics] Self-healing: normalized corrupt topic name(s) to strings");
          await this._saveMeta();
        }
        return;
      } catch (e) {
        logger.warn("[Topics] Corrupt meta.json — recreating:", e.message);
      }
    }

    // Create fresh meta
    this.meta = {
      activeTopicId: HOME_TOPIC_ID,
      topics: [],
      version: 1,
      createdAt: new Date().toISOString(),
    };
    await this._saveMeta();
  }

  async _saveMeta() {
    const metaFile = this._metaFile();
    try {
      // u007: atomic write (tmp + rename) so a crash mid-write can never
      // leave a truncated/corrupt meta.json.
      this._atomicWriteJSON(metaFile, this.meta);
    } catch (e) {
      logger.error("[Topics] Failed to save meta.json:", e.message);
    }
  }

  // [AME C570] _ensureHomeTopic/_migrateHistory/_reconcileMessageCounts lifted verbatim
  // -> src/main/topics/topic-migration-family.js (applyTopicMigrationFamily)

  listTopics() {
    // Always reconcile counts from real history files so remote/desktop topic
    // lists show truthful message counts (fixes stale/zeroed count bug).
    this._reconcileMessageCounts();
    return [...this.meta.topics].sort((a, b) => {
      // HOME always first
      if (a.isHome) return -1;
      if (b.isHome) return 1;
      // Pinned next
      if (a.pinned && !b.pinned) return -1;
      if (!a.pinned && b.pinned) return 1;
      // Then by lastActivity desc
      return new Date(b.lastActivity) - new Date(a.lastActivity);
    });
  }

  /**
   * Get active topic ID
   */
  getActiveTopicId() {
    return this._activeTopicId;
  }

  /**
   * Get active topic metadata
   */
  getActiveTopic() {
    return this.meta.topics.find((t) => t.id === this._activeTopicId) || null;
  }

  /**
   * Create a new topic
   * @param {string} name - Topic name
   * @returns {object} Created topic
   */
  async createTopic(name) {
    // DATA-INTEGRITY GUARD: single-owner coercion via _coerceTopicName —
    // callers have passed objects (e.g. {name: "X", icon: "..."}) which crash
    // the renderer's _renderTopicList when it calls t.name.toLowerCase().
    const safeName = this._coerceTopicName(name, "New Topic", "createTopic.coerceName");

    // Enforce max topics
    const activeTopics = this.meta.topics.filter((t) => !t.archived);
    if (activeTopics.length >= MAX_ACTIVE_TOPICS) {
      // Auto-archive oldest non-pinned, non-home topic
      const candidates = this.meta.topics
        .filter((t) => !t.isHome && !t.pinned && !t.archived)
        .sort((a, b) => new Date(a.lastActivity) - new Date(b.lastActivity));
      if (candidates.length > 0) {
        candidates[0].archived = true;
        logger.info(`[Topics] Auto-archived "${candidates[0].name}" (max ${MAX_ACTIVE_TOPICS} reached)`);
      }
    }

    const topicId = `topic_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const topic = {
      id: topicId,
      name: safeName,
      createdAt: new Date().toISOString(),
      lastActivity: new Date().toISOString(),
      isHome: false,
      messageCount: 0,
      unreadCount: 0,
      pinned: false,
      archived: false,
    };

    // Create directory
    const topicDir = this._topicDir(topicId);
    boundary.mkdirp(topicDir);

    // Create history file with a friendly greeting — new topics shouldn't feel empty
    const greeting = {
      role: "assistant",
      channel: "ai",
      text: `👋 Welcome to **${safeName}**!\n\nThis is a fresh space for this conversation. I'll remember everything we discuss here — and it stays separate from your other topics so nothing gets mixed up.\n\nJust start typing to begin.`,
      timestamp: Date.now(),
      _greeting: true,
    };
    this._atomicWriteJSON(this._historyFile(topicId), {
      messages: [greeting],
      savedAt: new Date().toISOString(),
    });

    this.meta.topics.push(topic);
    await this._saveMeta();

    logger.info(`[Topics] Created topic "${name}" (${topicId})`);
    return topic;
  }

  /**
   * Switch to a different topic
   * @param {string} topicId - Topic to switch to
   * @returns {object} The topic that was switched to
   */
  async switchTopic(topicId) {
    const topic = this.meta.topics.find((t) => t.id === topicId);
    if (!topic) {
      throw new Error(`Topic not found: ${topicId}`);
    }
    if (topic.archived) {
      throw new Error(`Cannot switch to archived topic: ${topicId}`);
    }

    this._activeTopicId = topicId;
    this.meta.activeTopicId = topicId;
    topic.unreadCount = 0; // Clear unread on switch
    await this._saveMeta();

    logger.info(`[Topics] Switched to "${topic.name}" (${topicId})`);
    return topic;
  }

  /**
   * Find a topic by name and switch to it, or create if it doesn't exist.
   * Used by Telegram /topic <name> command.
   * @param {string} name - Topic name to find or create
   * @returns {object} The topic that was switched to
   */
  async switchOrCreate(name) {
    if (!name?.trim()) {
      throw new Error("Topic name is required");
    }
    name = name.trim();

    // Search for existing topic by name (case-insensitive)
    const existing = this.meta.topics.find((t) => t.name.toLowerCase() === name.toLowerCase() && !t.archived);

    if (existing) {
      // Switch to existing topic
      const switched = await this.switchTopic(existing.id);
      logger.info(`[Topics] switchOrCreate: found existing "${name}" → switched`);
      return switched;
    }

    // Create new topic and switch to it
    const created = await this.createTopic(name);
    const switched = await this.switchTopic(created.id);
    logger.info(`[Topics] switchOrCreate: created new "${name}" → switched`);
    return switched;
  }

  /**
   * Delete a topic (cannot delete HOME)
   * @param {string} topicId - Topic to delete
   */
  /**
   * clearTopicHistory() — deliberately empty a topic's persisted history.
   * Unlike saveTopicHistory([]) — which the EMPTY-WRITE GUARD refuses — this is an
   * EXPLICIT user "Clear Chat" action, so it removes the canonical history file
   * AND its derived .backup.N disaster-recovery copies. Works for HOME too
   * (HOME cannot be deleted, but its history may be cleared).
   * Returns { cleared } — number of messages removed.
   */
  clearTopicHistory(topicId) {
    const id = topicId || this._activeTopicId || HOME_TOPIC_ID;
    const historyFile = this._historyFile(id);
    let cleared = 0;
    let backupFailures = 0;
    try {
      if (boundary.exists(historyFile)) {
        try {
          const cur = JSON.parse(boundary.read(historyFile, "utf8"));
          cleared = Array.isArray(cur.messages) ? cur.messages.length : 0;
        } catch (e) {
          // Corrupt/unreadable file: still remove it (that is the user's intent)
          // but surface it — a corrupt store is a data-loss signal, not a no-op.
          cleared = 0;
          const trail = this._trail("clearTopicHistory.readHistory", e);
          if (trail) logger.warn(trail);
        }
        boundary.remove(historyFile);
      }
      // D23-F001: remove derived disaster-recovery copies so a reload cannot
      // resurrect cleared messages ("刪除後無派生殘留").
      for (const suffix of [".backup.1", ".backup.2", ".backup.3"]) {
        const b = historyFile + suffix;
        if (boundary.exists(b)) {
          try {
            boundary.remove(b);
          } catch (e) {
            // D23-F001: if a .backup.N survives, a reload resurrects "cleared"
            // messages. Removal of the canonical file already happened, so this
            // must not throw — but it MUST be visible.
            backupFailures++;
            const trail = this._trail("clearTopicHistory.backupUnlink", e);
            if (trail) logger.warn(trail);
          }
        }
      }
    } catch (e) {
      logger.warn(`[Topics] clearTopicHistory failed for "${id}": ${e.message}`);
    }
    logger.info(`[Topics] Cleared topic history "${id}" (${cleared} msgs + backups)`);
    if (backupFailures > 0) {
      logger.warn(
        `[Topics] clearTopicHistory left ${backupFailures} backup copy(ies) for "${id}" — reload may resurrect messages`,
      );
    }
    return { cleared };
  }

  async deleteTopic(topicId) {
    if (topicId === HOME_TOPIC_ID) {
      throw new Error("Cannot delete HOME topic");
    }

    const idx = this.meta.topics.findIndex((t) => t.id === topicId);
    if (idx === -1) {
      throw new Error(`Topic not found: ${topicId}`);
    }

    // Remove from meta
    const [removed] = this.meta.topics.splice(idx, 1);
    await this._saveMeta();

    // Delete topic directory
    try {
      const topicDir = this._topicDir(topicId);
      if (boundary.exists(topicDir)) {
        boundary.rm(topicDir, { recursive: true });
      }
    } catch (e) {
      logger.warn(`[Topics] Failed to delete topic directory: ${e.message}`);
    }

    // If active topic was deleted, switch to HOME
    if (this._activeTopicId === topicId) {
      this._activeTopicId = HOME_TOPIC_ID;
      this.meta.activeTopicId = HOME_TOPIC_ID;
      await this._saveMeta();
    }

    logger.info(`[Topics] Deleted topic "${removed.name}" (${topicId})`);
    return removed;
  }

  /**
   * Rename a topic
   * @param {string} topicId - Topic to rename
   * @param {string} newName - New name
   */
  async renameTopic(topicId, newName) {
    const topic = this.meta.topics.find((t) => t.id === topicId);
    if (!topic) {
      throw new Error(`Topic not found: ${topicId}`);
    }
    if (topic.isHome) {
      throw new Error("Cannot rename HOME topic");
    }

    // DATA-INTEGRITY GUARD (win-review MAIN-01): coerce to string — same legacy
    // bug class createTopic/_loadMeta guard against ({name:X} objects crash the
    // renderer's t.name.toLowerCase()). Never store non-string names.
    let safeNewName = "Untitled";
    if (typeof newName === "string") {
      safeNewName = newName.trim() || "Untitled";
    } else if (newName && typeof newName === "object" && typeof newName.name === "string") {
      safeNewName = newName.name.trim() || "Untitled";
    } else if (newName !== null && newName !== undefined) {
      try {
        safeNewName = String(newName).trim() || "Untitled";
      } catch (e) {
        safeNewName = "Untitled";
        const trail = this._trail("renameTopic.coerceName", e);
        if (trail) logger.warn(trail);
      }
    }

    topic.name = safeNewName;
    await this._saveMeta();

    logger.info(`[Topics] Renamed ${topicId} → "${newName}"`);
    return topic;
  }

  /**
   * Archive/restore a topic
   * @param {string} topicId - Topic to archive/restore
   * @param {boolean} archived - true to archive, false to restore
   */
  async archiveTopic(topicId, archived) {
    const topic = this.meta.topics.find((t) => t.id === topicId);
    if (!topic) {
      throw new Error(`Topic not found: ${topicId}`);
    }
    if (topic.isHome) {
      throw new Error("Cannot archive HOME topic");
    }

    topic.archived = archived;
    await this._saveMeta();

    logger.info(`[Topics] ${archived ? "Archived" : "Restored"} "${topic.name}" (${topicId})`);
    return topic;
  }

  /**
   * Pin/unpin a topic
   */
  async pinTopic(topicId, pinned) {
    const topic = this.meta.topics.find((t) => t.id === topicId);
    if (!topic) {
      throw new Error(`Topic not found: ${topicId}`);
    }
    topic.pinned = pinned;
    await this._saveMeta();
    return topic;
  }

  // ── History Operations ───────────────────────────────────────────────────

  /**
   * Update unread count for a topic (when not active)
   * @param {string} topicId - Topic ID
   */
  incrementUnread(topicId) {
    if (topicId === this._activeTopicId) return; // Active topic doesn't get unread
    const topic = this.meta.topics.find((t) => t.id === topicId);
    if (topic) {
      topic.unreadCount = (topic.unreadCount || 0) + 1;
      this._saveMeta();
    }
  }

  /**
   * Get topic-aware WARRIOR_WAKEUP file path
   * @param {string} topicId - Topic ID
   * @returns {string} Path to topic's WARRIOR_WAKEUP.md
   */
  topicWakeupPath(topicId) {
    const id = topicId || this._activeTopicId;
    return path.join(this._topicDir(id), "WARRIOR_WAKEUP.md");
  }

  /**
   * Check if topic WARRIOR_WAKEUP exists
   * @param {string} topicId - Topic ID
   * @returns {boolean}
   */
  hasTopicWakeup(topicId) {
    return boundary.exists(this.topicWakeupPath(topicId));
  }

  /**
   * Get cross-topic index — lightweight summaries of all topics
   * Used by LLM for cross-topic awareness
   * @returns {string} Compact index text
   */

  /**
   * Save GraduatedSummarizer state for a topic (sessionSummary, sessionContext).
   * Called when switching away from a topic.
   * Persists to meta.json so the summarised context survives restarts.
   */
  saveTopicState(topicId, state) {
    const topic = this.meta.topics.find((t) => t.id === topicId);
    if (topic) {
      topic._gsState = state;
      try {
        this._saveMeta();
      } catch (_) {
        /* non-fatal */
      }
    }
  }

  /**
   * Load GraduatedSummarizer state for a topic.
   * Called when switching to a topic.
   */
  loadTopicState(topicId) {
    const topic = this.meta.topics.find((t) => t.id === topicId);
    return topic?._gsState || null;
  }

  getCrossTopicIndex() {
    const topics = this.meta.topics.filter((t) => !t.archived);
    if (topics.length <= 1) return ""; // Only HOME — no index needed

    const lines = topics.map((t) => {
      const lastAct = t.lastActivity ? new Date(t.lastActivity).toLocaleDateString() : "?";
      return `- ${t.name} (${t.messageCount || 0} msgs, last: ${lastAct})${t.id === this._activeTopicId ? " ← ACTIVE" : ""}`;
    });
    return `Active Topics:\n${lines.join("\n")}`;
  }
}

// ── Export ───────────────────────────────────────────────────────────────────

const { applyTopicMigrationFamily } = require("./topic-migration-family");
applyTopicMigrationFamily(TopicManager, { HOME_TOPIC_ID, HOME_TOPIC_NAME });

const { applyTopicHistoryFamily } = require("./topic-history-family");
applyTopicHistoryFamily(TopicManager);

module.exports = { TopicManager };
