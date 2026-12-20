/**
 * [AME C570] Topic migration family — verbatim lift from topic-manager.js L196-376.
 * Methods: _ensureHomeTopic / _migrateHistory / _reconcileMessageCounts.
 * Deltas (documented): 3 signature lines + 3 closer lines -> proto assignments;
 * debt beat 2026-11-16: _reconcileMessageCounts is orchestration-only now —
 * per-topic rules extracted to _reconcileTopicCounts (single owner), ts
 * derivation to _deriveRealTs (single owner), silent catch -> bounded (<=3)
 * failure trail via logger.warn. Behaviour byte-for-byte unchanged.
 * Interior lines byte-identical to HEAD. Deps: fs/path/logger (module require);
 * HOME_TOPIC_ID / HOME_TOPIC_NAME injected via deps (single source of truth in host).
 */
const fs = require("fs");
const path = require("path");
const logger = require("../../runtime/logger");

function applyTopicMigrationFamily(TopicManager, deps) {
  const { HOME_TOPIC_ID, HOME_TOPIC_NAME } = deps;
  const proto = TopicManager.prototype;
  proto._ensureHomeTopic = async function () {
    const home = this.meta.topics.find((t) => t.id === HOME_TOPIC_ID);
    if (!home) {
      this.meta.topics.unshift({
        id: HOME_TOPIC_ID,
        name: HOME_TOPIC_NAME,
        createdAt: new Date().toISOString(),
        lastActivity: new Date().toISOString(),
        isHome: true,
        messageCount: 0,
        unreadCount: 0,
        pinned: true,
      });
      // Ensure directory
      const homeDir = this._topicDir(HOME_TOPIC_ID);
      if (!fs.existsSync(homeDir)) {
        fs.mkdirSync(homeDir, { recursive: true });
      }
      await this._saveMeta();
    }
  };

  // ── Migration ──────────────────────────────────────────────────────────────

  /**
   * Migrate existing chat_history.json to topics/home/history.json
   * Only runs once — skipped if home/history.json already exists.
   */
  proto._migrateHistory = async function () {
    const homeHistoryFile = this._historyFile(HOME_TOPIC_ID);
    const oldFile = this._oldHistoryFile();

    const readDisk = (f) => {
      try {
        return JSON.parse(fs.readFileSync(f, "utf8")) || {};
      } catch (_) {
        return null;
      }
    };
    const msgsOf = (d) => (d && Array.isArray(d.messages) ? d.messages : []);
    const keyOf = (m) =>
      String((m && (m.role || m.type)) || "?") +
      "|" +
      (Number(m && m.timestamp) || 0) +
      "|" +
      String((m && (m.text || m.content)) || "").slice(0, 120);
    const maxTs = (ms) =>
      ms.reduce((mx, m) => {
        const t = Number(m && m.timestamp) || 0;
        return t > mx ? t : mx;
      }, 0);

    const homeDisk = fs.existsSync(homeHistoryFile) ? readDisk(homeHistoryFile) : null;
    const legacyDisk = fs.existsSync(oldFile) ? readDisk(oldFile) : null;

    // ── No legacy file: nothing to migrate, only reconcile the meta count ──
    if (!legacyDisk) {
      const homeMsgs = msgsOf(homeDisk);
      const home = this.meta.topics.find((t) => t.id === HOME_TOPIC_ID);
      if (home && homeMsgs.length && home.messageCount !== homeMsgs.length) {
        home.messageCount = homeMsgs.length;
        await this._saveMeta();
      }
      return;
    }

    // ── Retire the legacy snapshot so this branch can never re-fire ────────
    const retireLegacy = (why) => {
      try {
        const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 13);
        const dest = oldFile + ".migrated-" + stamp;
        if (fs.existsSync(dest)) return;
        fs.copyFileSync(oldFile, dest);
        fs.unlinkSync(oldFile);
        logger.info(`[Topics] Legacy chat_history.json retired (${why}) -> ${path.basename(dest)}`);
      } catch (e) {
        logger.warn("[Topics] Legacy retire failed: " + e.message);
      }
    };

    const homeMsgs = msgsOf(homeDisk);
    const legacyMsgs = msgsOf(legacyDisk);
    const homeMax = maxTs(homeMsgs);
    const legacyMax = maxTs(legacyMsgs);

    // ── STALE-SNAPSHOT GUARD (2026-11-08 root cause) ──────────────────────
    // The legacy profile/chat_history.json froze on 2026-08-01 and was never
    // retired ("old file kept as backup"). The old guard compared message
    // COUNTS only, so whenever the live topic file was briefly missing, short,
    // or unreadable, it wrote the stale snapshot straight OVER it — destroying
    // every message after Aug 1 (observed grace: Aug 2 → Nov 7 wiped).
    // Rule: a snapshot older than the live file may NEVER contribute content.
    if (homeDisk && homeMax > 0 && legacyMax > 0 && legacyMax < homeMax) {
      logger.warn(
        `[Topics] Legacy snapshot is STALE (legacy ${new Date(legacyMax).toISOString()} < home ${new Date(
          homeMax,
        ).toISOString()}) — refusing to migrate; retiring it.`,
      );
      retireLegacy("stale");
      return;
    }

    // ── UNION merge: never replace, never shrink, never reorder by count ──
    const seen = new Set(homeMsgs.map(keyOf));
    const added = [];
    for (const m of legacyMsgs) {
      const k = keyOf(m);
      if (seen.has(k)) continue;
      seen.add(k);
      added.push(m);
    }
    const union = homeMsgs
      .concat(added)
      .sort((a, b) => (Number(a && a.timestamp) || 0) - (Number(b && b.timestamp) || 0));

    if (added.length > 0 || !homeDisk) {
      const homeDir = this._topicDir(HOME_TOPIC_ID);
      if (!fs.existsSync(homeDir)) {
        fs.mkdirSync(homeDir, { recursive: true });
      }
      const payload = JSON.stringify(
        Object.assign({}, homeDisk || {}, {
          messages: union,
          savedAt: new Date().toISOString(),
        }),
        null,
        2,
      );
      this._atomicWriteRaw(homeHistoryFile, payload);
      logger.info(
        `[Topics] Legacy migration UNION — home(${homeMsgs.length}) + legacy-new(${added.length}) = ${union.length} messages (nothing replaced)`,
      );
    } else {
      logger.info(
        `[Topics] Legacy migration skipped — legacy(${legacyMsgs.length}) adds 0 new messages to home(${homeMsgs.length})`,
      );
    }

    const home = this.meta.topics.find((t) => t.id === HOME_TOPIC_ID);
    if (home) {
      home.messageCount = union.length;
      home.lastActivity = new Date().toISOString();
    }
    await this._saveMeta();

    // Retiring is the missing step that made this re-run on EVERY boot.
    retireLegacy("migrated");
  };

  // ── CRUD Operations ───────────────────────────────────────────────────────

  /**
   * List all topics (sorted: HOME first, then pinned, then by lastActivity)
   */
  /**
   * Reconcile each topic's messageCount from its actual on-disk history file.
   * Ensures the displayed count is always truthful regardless of whether the
   * last write went through saveHistory() (which never updates meta) or
   * saveTopicHistory() (which does). Persists corrected counts back to meta.
   */
  /**
   * Derive the REAL last-activity timestamp (ms epoch) for a topic from its
   * history payload: savedAt is written on every save; fall back to the last
   * message ts, normalising seconds vs milliseconds. Single owner for the
   * s<->ms + fallback dance (was inlined in _reconcileMessageCounts).
   */
  proto._deriveRealTs = function (data, real) {
    let realTs = data.savedAt ? new Date(data.savedAt).getTime() : 0;
    if (!realTs || Number.isNaN(realTs)) {
      const lastMsg = real > 0 ? data.messages[real - 1] : undefined;
      const msgTs = lastMsg && (lastMsg.timestamp || lastMsg.ts);
      realTs = typeof msgTs === "number" ? (msgTs > 1e12 ? msgTs : msgTs * 1000) : 0;
    }
    return realTs || 0;
  };

  /**
   * Reconcile ONE topic's messageCount/lastActivity against its on-disk
   * history file. Returns true when meta was corrected; a missing history
   * file zeroes a stale non-zero count. Single owner for the per-topic
   * reconciliation rules (was inlined in _reconcileMessageCounts).
   */
  proto._reconcileTopicCounts = function (t) {
    try {
      const hf = this._historyFile(t.id);
      if (!fs.existsSync(hf)) {
        if (t.messageCount) {
          t.messageCount = 0;
          return true;
        }
        return false;
      }
      const data = JSON.parse(fs.readFileSync(hf, "utf8"));
      const real = Array.isArray(data.messages) ? data.messages.length : 0;
      let changed = false;
      if ((t.messageCount || 0) !== real) {
        t.messageCount = real;
        changed = true;
      }
      // ── lastActivity reconciliation (2026-08-23) ───────────────────────
      // relay.saveHistory() writes the history file DIRECTLY (fast path) and
      // never touches meta.lastActivity — so topics stayed frozen at their
      // createdAt date (wrong sidebar ordering, no "recent" signal) even while
      // receiving 100+ messages. Derive the REAL ts via the single owner:
      const realTs = real > 0 ? this._deriveRealTs(data, real) : 0;
      if (realTs) {
        const curTs = t.lastActivity ? new Date(t.lastActivity).getTime() : 0;
        if (realTs > curTs) {
          t.lastActivity = new Date(realTs).toISOString();
          changed = true;
        }
      }
      return changed;
    } catch (err) {
      // non-fatal by design — bounded trail: first 3 failures logged, then silent
      this._reconcileFailures = (this._reconcileFailures || 0) + 1;
      if (this._reconcileFailures <= 3) {
        logger.warn(
          `[topic-migration] reconcile read failed (${this._reconcileFailures}/3): ${err && err.message}`
        );
      }
      return false;
    }
  };

  /**
   * Reconcile each topic's messageCount from its actual on-disk history file.
   * Ensures the displayed count is always truthful regardless of whether the
   * last write went through saveHistory() (which never updates meta) or
   * saveTopicHistory() (which does). Persists corrected counts back to meta.
   * Orchestration only — per-topic rules live in _reconcileTopicCounts.
   */
  proto._reconcileMessageCounts = function () {
    let changed = false;
    for (const t of this.meta.topics) {
      if (this._reconcileTopicCounts(t)) changed = true;
    }
    if (changed) this._saveMeta();
  };
}

module.exports = { applyTopicMigrationFamily };
