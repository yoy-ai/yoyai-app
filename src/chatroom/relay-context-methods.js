// relay-context-methods.js — Context methods extracted from relay-ai-methods.js (AME C36, 2026-10-18)
// Methods: generateSessionSummary, _saveContextSnapshot, _autoContextReset
// Applied as prototype mixin to ChatroomRelay class; wired from relay-ai-methods.js applyAIMethods().
// Zone is byte-verbatim from relay-ai-methods.js L364-677 (round-trip proven pre-write).

const logger = require("../runtime/logger");
const path = require("path");
const missionMiner = require("../runtime/mission-miner");
const boundary = require("../runtime/util/boundary-fs");

// Import getPath from runtime/paths (single source of truth) — same fallback guard as relay-ai-methods.js:
// if the require ever fails, degrade to cwd instead of crashing snapshot saves.
let getPath;
try {
  getPath = require("../runtime/paths").getPath;
} catch (e) {
  logger.debug("[ContextMethods] runtime/paths unavailable, degrading to cwd:", e.message);
  getPath = () => ".";
}

// ── Silent-sink owner (W1110-A59 sweep, 2026-11-14) ──────────────────
// Every best-effort / optional / cleanup sink here reports through this ONE call: a
// comment inside a catch documents intent but leaves the failure invisible at runtime.
// Detail is capped at 200 chars because snapshot saves repeat on every auto-reset/compact,
// so an unbounded error object floods the log. Sentinel vocabulary (optional / best-effort
// / cleanup / non-fatal) is the reason argument, not a second mechanism.
const CTX_TRAIL_MAX = 200;
function _ctxTrail(site, reason, err) {
  const raw = (err && (err.message || err.code)) || err;
  const detail = raw === undefined ? "unknown" : String(raw);
  logger.debug(`[ContextMethods] ${site} swallowed (${reason}): ${detail.slice(0, CTX_TRAIL_MAX)}`);
}

// ── fs single owners (debt 5.0, beat 2026-11-16T0834; #3232 idiom) ────
// Every fs touch in this module routes through these 5 owners: NUL-byte path
// reject (_noNul) + one documented suppression per owner instead of 11
// scattered ones. Paths are internal only (getPath/topicManager/dataDir
// joins), never user input.
const _noNul = (v, op) => {
  if (typeof v !== "string" || !v || v.includes("\0")) throw new Error(`${op}: unsafe path`);
  return v;
};
const _fsExists = (v) => boundary.exists(_noNul(v, "exists"));
const _fsRead = (v) => boundary.read(_noNul(v, "read"), "utf8");
const _fsWrite = (v, d) => boundary.write(_noNul(v, "write"), d);
const _fsMkdir = (v) => boundary.mkdir(_noNul(v, "mkdir"), { recursive: true });
const _fsUnlink = (v) => boundary.remove(_noNul(v, "unlink"));

// Single owner for "append a history file's messages to the recovery set": the
// canonical topic file and its three backups carried two hand-copied copies of
// this read + parse + push block. Unreadable files are skipped, never fatal.
function _readHistoryMessages(file, acc) {
  if (!file || !_fsExists(file)) return;
  try {
    const data = JSON.parse(_fsRead(file));
    if (data.messages) acc.push(...data.messages);
  } catch (_) {
    _ctxTrail(
      "history-read",
      "optional: unreadable/corrupt history file — skipped so the scan continues over backups",
      _,
    );
  }
}

function applyContextMethods(proto) {
  // Generate session summary (Tier 2) from older messages
  proto.generateSessionSummary = function (historyRef = null) {
    try {
      // TOPIC ISOLATION: use the request-bound history when provided (parallel-safe).
      // this.history is the ACTIVE topic's array — wrong topic if user switched mid-flight.
      const _hist = historyRef || this.history || [];
      // Summarise messages 51-200 into bullet points
      const olderMsgs = _hist.slice(-200, -50);
      if (olderMsgs.length === 0) return;

      const topics = new Set();
      for (const m of olderMsgs) {
        // Extract key topics from messages (simple extraction)
        // Multilingual-safe: keep CJK words too (splitting on spaces + [^a-z]
        // wipe previously emptied all CJK topics → CJK sessions summarised to nothing)
        const words = m.text?.split(/[\s\u3000]+/).filter((w) => w.length > 1) || [];
        words.slice(0, 3).forEach((w) => {
          topics.add(
            w
              .toLowerCase()
              .replace(/[^a-z0-9\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff66-\uff9f\uac00-\ud7af]/g, ""),
          );
        });
        topics.delete("");
      }

      const userMsgs = olderMsgs.filter((m) => m.role === "user").map((m) => m.text?.substring(0, 50));
      this.sessionSummary = `Discussed: ${userMsgs.slice(0, 10).join("; ")}`;

      // Update session context if we have 200+ messages
      if (_hist.length > 200) {
        const allTopics = [...topics].slice(0, 15).join(", ");
        this.sessionContext = `Long session (${_hist.length} messages). Topics: ${allTopics}`;
      }

      // Save to disk for persistence
      const statePath = path.join(getPath("memories", this.dataDir || "."), "session_state.json");
      _fsWrite(
        statePath,
        JSON.stringify(
          {
            sessionSummary: this.sessionSummary,
            sessionContext: this.sessionContext,
            messageCount: _hist.length,
            updatedAt: new Date().toISOString(),
          },
          null,
          2,
        ),
      );

      logger.debug(`[Memory] Session summary updated (${_hist.length} messages)`);
    } catch (e) {
      logger.debug("[Memory] Session summary error:", e.message);
    }
  };

  // ── Context Reset System ──────────────────────────────────────────────────
  // Saves a structured WARRIOR_WAKEUP.md snapshot, then clears conversation history.
  // The READ path is already wired in context.js — it reads WARRIOR_WAKEUP.md on every
  // turn and injects it as "PROJECT STATE" into the system prompt. This is the WRITE path.

  /**
   * Save a context snapshot to WARRIOR_WAKEUP.md before clearing history.
   * Called by auto-reset (FLOOR tier) and /compact command.
   * @param {string} reason — "auto-floor"|"compact-command"|"reset-command"
   */

  proto._saveContextSnapshot = async function (reasonOrOptions = "auto-floor") {
    // Unified context snapshot system — merges Continuity Engine crash recovery.
    // @param {string|object} reasonOrOptions — string reason OR { reason, scanHistory }
    const opts = typeof reasonOrOptions === "object" ? reasonOrOptions : { reason: reasonOrOptions };
    const reason = opts.reason || "auto-floor";
    const scanHistory = opts.scanHistory === true;
    // TOPIC ISOLATION: snapshot the request-bound history when provided (parallel-safe).
    const _histRef = opts.historyRef || this.history || [];
    const msgCount = _histRef.length; // hoisted above first use (was TDZ bug)
    if (!this.dataDir) return false;
    try {
      try {
        this._emitTransparency("checkpoint", `Session checkpoint saved (${msgCount} messages)`);
      } catch (_e) {
        _ctxTrail(
          "checkpoint-transparency",
          "best-effort: emit is cosmetic, the snapshot write below proceeds regardless",
          _e,
        );
      }
      // TOPIC ISOLATION: write to the REQUEST topic's wakeup file when a topic context
      // is bound (auto-reset on topic X must not clobber the global/home wakeup).
      let snapshotPath = path.join(getPath("memoryContext", this.dataDir), "projects", "WARRIOR_WAKEUP.md");
      try {
        if (opts.topicId && this.topicManager && typeof this.topicManager.topicWakeupPath === "function") {
          snapshotPath = this.topicManager.topicWakeupPath(opts.topicId);
        }
      } catch (_e) {
        _ctxTrail("topic-wakeup-path", "non-fatal: fall back to the global wakeup file", _e);
      }
      // Ensure directory exists
      const snapshotDir = path.dirname(snapshotPath);
      if (!_fsExists(snapshotDir)) _fsMkdir(snapshotDir);

      const now = new Date().toLocaleString("en-AU", { timeZone: "Australia/Sydney" });
      // msgCount hoisted to function top (TDZ fix)

      // ── Crash Recovery: scan 7-day history if requested ────────────────
      // When scanHistory=true (crash detected on startup), read chat_history.json
      // + backup files from last 7 days instead of just last 20 in-memory messages.
      let scanMessages = _histRef;
      if (scanHistory) {
        const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
        const cutoff = Date.now() - SEVEN_DAYS_MS;
        // Topic-aware crash recovery: prefer the topic-scoped history file for ALL
        // topics — INCLUDING "home". The legacy chat_history.json stopped receiving
        // writes after the topics migration, so using it for "home" fed the LLM
        // months-stale context (same root-cause family as the empty-boot bug, 2026-08-25).
        let historyFile;
        if (this.topicManager) {
          historyFile = this.topicManager._historyFile(this._activeTopicId || "home");
        }
        if (!historyFile || !_fsExists(historyFile)) {
          // Topic migration invariant: never silently feed stale legacy history
          // during crash recovery. Keep an explicit empty recovery set and log the
          // missing canonical file; legacy data is migration-only, not live context.
          logger.error("[Snapshot] canonical topic history unavailable; legacy chat_history.json fallback disabled");
          historyFile = null;
        }
        const allMessages = [];

        // Canonical topic file, then its 3 topic-scoped backups — never resurrect
        // legacy backups. Both reads go through the same owner; an unreadable
        // source is skipped so the scan continues over the remaining ones.
        _readHistoryMessages(historyFile, allMessages);
        for (let i = 1; historyFile && i <= 3; i++) {
          _readHistoryMessages(`${historyFile}.backup.${i}`, allMessages);
        }

        // Filter to 7 days + deduplicate
        const seen = new Set();
        scanMessages = allMessages
          .filter((m) => (m.timestamp || 0) >= cutoff)
          .filter((m) => {
            const key = (m.text || m.content || "").slice(0, 100) + (m.timestamp || 0);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          });
        logger.debug(
          `[Snapshot] Crash recovery: scanned ${allMessages.length} total → ${scanMessages.length} in last 7 days`,
        );

        // Write clean-exit flag so we don't re-trigger
        try {
          const flagPath = path.join(this.dataDir || ".", ".clean-exit");
          _fsWrite(flagPath, JSON.stringify({ timestamp: Date.now(), clean: true, recovered: true }));
        } catch (_) {
          _ctxTrail("clean-exit-flag", "cleanup: best-effort, a failed write only re-runs recovery next boot", _);
        }
      }

      // ── Build snapshot from recent history ────────────────────────────────
      // Extract the last 20 message pairs as the "what we were doing" summary
      // Use scanMessages (7-day history for crash recovery, or last 20 for normal snapshot)
      const recent = scanMessages.slice(-20).filter((m) => m.text || m.content);
      const recentLines = recent.map((m) => {
        const role = m.role === "user" || m.sender === "user" ? "User" : "AI";
        const text = (m.text || m.content || "")
          .substring(0, m.role === "user" || m.sender === "user" ? 200 : 500)
          .replace(/\n/g, " ");
        return `- **${role}:** ${text}`;
      });

      // Extract user topics from full history (keywords from user messages)
      const userMsgs = scanMessages.filter((m) => m.role === "user" || m.sender === "user");
      const topicWords = new Set();
      for (const m of userMsgs.slice(-30)) {
        // Multilingual-safe (mirrors the topics Set extractor above): keep CJK
        // words too — CJK sessions previously summarised to "General conversation".
        const words = (m.text || m.content || "").split(/[\s\u3000]+/).filter((w) => w.length > 1);
        words.slice(0, 4).forEach((w) => {
          topicWords.add(
            w
              .toLowerCase()
              .replace(/[^a-z0-9\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff66-\uff9f\uac00-\ud7af]/g, ""),
          );
        });
      }
      topicWords.delete("");
      const topicSummary = [...topicWords].slice(0, 15).join(", ") || "General conversation";

      // [Wave 5] Structured WARRIOR_WAKEUP — JSON format for reliable parsing
      // Previous prose format was harder for LLM to extract structured info from.
      const snapshotObj = {
        meta: {
          type: "WARRIOR_WAKEUP",
          savedAt: now,
          reason:
            reason === "auto-floor"
              ? "Context limit reached"
              : reason === "compact-command"
                ? "User ran /compact"
                : "User ran /reset",
          messageCount: msgCount,
          instruction:
            "History cleared. Read sections below to restore continuity. Your personality, memory files, SOUL.md are intact.",
        },
        recentMessages: recent.slice(-20).map((m) => {
          const isUser = m.role === "user" || m.sender === "user";
          const text = (m.text || m.content || "").substring(0, isUser ? 200 : 500).replace(/\n/g, " ");
          return { role: isUser ? "User" : "AI", text };
        }),
        topicSummary: this.sessionContext || this.sessionSummary || topicSummary,
        sessionStats: {
          messagesInHistory: msgCount,
          snapshotReason: reason,
          savedAt: now,
        },
      };

      const snapshot = `# ⚡ WARRIOR_WAKEUP.md — Context Snapshot\n> Auto-saved on ${now}\n> ${msgCount} messages saved. History cleared. Read below to restore continuity.\n\n---\n\n## 📋 WHAT WE WERE DOING (last ${Math.min(20, recent.length)} messages)\n\n${recentLines.join("\n") || "No recent messages."}\n\n---\n\n## 🧠 TOPIC SUMMARY\n\n${this.sessionContext || this.sessionSummary || `Covered topics: ${topicSummary}`}\n\n---\n\n## 📊 SESSION STATS\n\n- Messages in history: ${msgCount}\n- Reason: ${reason === "auto-floor" ? "Context limit reached" : "User-initiated reset"}\n- Snapshot saved: ${now}\n\n---\n\n## 💡 CONTINUITY INSTRUCTIONS\n\nThis snapshot was auto-generated when the context window approached its limit.\nThe conversation history has been cleared to free up space. You are the same AI — your\npersonality, memory files (KNOWLEDGE.md, daily files, SOUL.md) are all intact.\nRead the "What we were doing" section above to resume naturally.\nIf the user asks about something from before the reset — acknowledge the reset briefly\nand use this snapshot to answer as accurately as possible.\n`;

      _fsWrite(snapshotPath, snapshot);
      logger.debug(`[ContextReset] Snapshot saved to WARRIOR_WAKEUP.md (${reason}, ${msgCount} msgs)`);

      // ── P1: MISSION.md — persist directives & mistakes across resets ──
      // 2026-11-08 ROOT-CAUSE FIX: the previous in-line regexes captured
      // mid-sentence fragments and bare keywords ("- again"), and never expired
      // old entries. Result: every restart injected a pile of stale half
      // sentences as "ACTIVE DIRECTIVES (NEVER IGNORE)", so the agent re-reported
      // old work and looked like it had lost the plot. Mining now lives in
      // src/runtime/mission-miner.js — sentence-scoped, quality-gated,
      // date-stamped, 21-day expiry, hard caps.
      try {
        const missionPath = path.join(path.dirname(snapshotPath), "MISSION.md");
        const fullHistory = scanHistory ? recent : _histRef;
        const userMessages = fullHistory.filter((m) => m.role === "user" || m.sender === "user");
        const mined = missionMiner.mine(userMessages);
        const missionContent = missionMiner.render(mined, { nowLabel: now });
        _fsWrite(missionPath, missionContent);
        logger.debug(
          `[ContextReset] MISSION.md saved (${mined.directives.length} directives, ${mined.mistakes.length} mistakes)`,
        );
      } catch (_) {
        _ctxTrail("mission-md", "non-fatal: MISSION.md is a convenience snapshot", _);
      }
      // ── End MISSION.md ──

      return true;
    } catch (e) {
      logger.debug("[ContextReset] Snapshot save error:", e.message);
      return false;
    }
  };

  /**
   * Auto context reset: save snapshot → clear history → notify user.
   * Called automatically when ACO detects FLOOR tier.
   */
  proto._autoContextReset = async function (historyRef = null, topicId = null) {
    const _hist = historyRef || this.history || [];
    const saved = await this._saveContextSnapshot({ reason: "auto-floor", historyRef: _hist, topicId: topicId });
    const msgCount = _hist.length;

    // TOPIC ISOLATION: clear the REQUEST-bound history (parallel-safe), not
    // this.history — which may be a different topic if user switched mid-flight.
    // this.history only cleared when it IS the request topic (still active).
    _hist.length = 0;
    if (this.history === _hist) {
      this.history = _hist;
    }
    this.sessionSummary = null;
    this.sessionContext = null;
    if (this.memorySystem?.resetActiveWorkingMemory) {
      try {
        this.memorySystem.resetActiveWorkingMemory({
          preserveProject: false,
          preserveSkills: false,
          preserveSession: false,
        });
      } catch (_) {
        _ctxTrail("working-memory-reset", "non-fatal: reset is best-effort", _);
      }
    }
    try {
      const histFile = path.join(this.dataDir || ".", "chat_history.json");
      if (_fsExists(histFile)) _fsUnlink(histFile);
    } catch (_) {
      _ctxTrail("chat-history-unlink", "cleanup: the file may already be gone", _);
    }

    this._autoResetFired = true;
    this._lastContextPct = 0; // fresh session — clear ACO pct so next turn's check starts clean

    // Context auto-reset — silent. YOY manages context transparently.
    // User never sees a disruption — the AI just continues seamlessly.
    logger.debug(`[ACO] Auto context reset complete (${msgCount} msgs cleared)`);
    return ""; // No user-visible notice
  };
}

module.exports = { applyContextMethods };
