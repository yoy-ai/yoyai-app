"use strict";
// AME u648: topics bridge family carved byte-verbatim from yoy-link-device-methods.js.

const chatroomFs = require("./chatroom-fs");
const logger = require("../runtime/logger.js");

// [W338 2026-11-07] Resolve desktop agent personality name for the phone header.
// config.json (dataDir) agentName/name/profileName → env YOY_AGENT_NAME → "YOY".
function _w338AgentName(handler) {
  try {
    const fs = require("fs");
    const path = require("path");
    const cfgPath = path.join((handler && handler.dataDir) || ".", "config.json");
    const cfg = JSON.parse(chatroomFs.readFileSync(cfgPath, "utf8"));
    return String(cfg.agentName || cfg.name || cfg.profileName || process.env.YOY_AGENT_NAME || "YOY");
  } catch (_) {
    return String(process.env.YOY_AGENT_NAME || "YOY");
  }
}

// ── [W1 2026-09-20 TOPICS-BRIDGE] Topic-control owners — one owner per action.
// Contract: each owner returns true when the command mutated the topic list
// (dispatcher then pushes a fresh snapshot), false when the command was
// invalid/ignored (no snapshot reply — identical to the pre-split switch).
async function _tcbSwitch(self, relay, cmd, token) {
  if (!cmd.topicId) return false;
  // Only desktop state changes; phone follows via snapshot reply
  await relay.switchToTopic(cmd.topicId);
  // [W4 2026-09-20 TOPIC-SCOPED-HISTORY] Remember which topic THIS phone
  // is viewing, then push that topic's history so the phone's chat pane
  // shows the right conversation — not the global buffer.
  const _dev = self.registeredDevices.find((d) => d.token === token);
  const _ds = self._getDeviceState(_dev ? _dev.id : token);
  _ds.phoneActiveTopicId = cmd.topicId;
  setTimeout(() => {
    self._pushHistoryToDevice(token);
    self._pushTopicsSnapshot(token);
  }, 250);
  return true;
}

async function _tcbCreate(relay, cmd) {
  const name = (cmd.name || "").trim().slice(0, 60);
  if (!name) return false;
  const _created = await relay.createNewTopic(name);
  const _newId = _created?.topic?.id;
  // createTopic does NOT auto-activate — switch explicitly so phone
  // and desktop stay in lockstep on the fresh topic
  if (_newId) {
    await relay.switchToTopic(_newId);
  }
  return true;
}

async function _tcbRename(relay, cmd) {
  if (!cmd.topicId || !cmd.newName) return false;
  await relay.renameTopicById(cmd.topicId, String(cmd.newName).trim().slice(0, 60));
  return true;
}

async function _tcbDelete(relay, cmd) {
  if (!cmd.topicId || cmd.topicId === "home") return false; // HOME is permanent
  await relay.deleteTopicById(cmd.topicId);
  return true;
}

async function _tcbPin(relay, cmd) {
  if (!cmd.topicId) return false;
  await relay.pinTopicById(cmd.topicId, cmd.pinned !== false);
  return true;
}

async function _tcbArchive(relay, cmd) {
  if (!cmd.topicId || cmd.topicId === "home") return false;
  await relay.archiveTopicById(cmd.topicId, cmd.archived !== false);
  return true;
}

const _TOPIC_CONTROL_OWNERS = {
  switch: _tcbSwitch,
  create: _tcbCreate,
  rename: _tcbRename,
  delete: _tcbDelete,
  pin: _tcbPin,
  archive: _tcbArchive,
};

function applyYoyLinkTopicsBridge(YOYLinkHandler) {
  // ── [W1 2026-09-20 TOPICS-BRIDGE] Phone Topics Data Bridge ───────────────

  /**
   * Push the current topics snapshot to a phone room as a yoyControl envelope.
   * Carried inside a chat-shaped {type:'message',text:'<json>'} POST because the
   * relay rewraps /api/send bodies and strips non-chat control types (proven
   * live 2026-09-19). Phone unwraps in handleIncoming and renders the topic bar.
   * Safe no-op when the topics system is unavailable (topicManager === null).
   */
  YOYLinkHandler.prototype._pushTopicsSnapshot = function(targetToken) {
    try {
      const relay = this.relay;
      if (!relay || !relay.topicManager || typeof relay.getTopicsList !== "function") return;
      const list = relay.getTopicsList() || [];
      if (list.length === 0) return;
      const snapshot = {
        yoyControl: true,
        v: 2,
        type: "topics_snapshot",
        ts: Date.now(),
        agentName: _w338AgentName(this), // [W338] phone header shows personality name
        active: relay._activeTopicId || list[0]?.id || "home",
        topics: list.map((t) => ({
          id: t.id,
          name: t.name,
          count: t.messageCount ?? 0,
          isHome: !!t.isHome,
          pinned: !!t.pinned,
          archived: !!t.archived,
          lastActivity: t.lastActivity || null,
        })),
      };
      const envelope = JSON.stringify({ text: JSON.stringify(snapshot) });
      const targets = targetToken
        ? [targetToken]
        : (this.registeredDevices || []).map((d) => d.token);
      for (const roomToken of targets) {
        fetch(`https://relay.yoyai.io/api/send/${roomToken}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: envelope,
          signal: AbortSignal.timeout(6000),
        }).catch((e) => {
          logger.debug("[YOY Link] topics_snapshot POST error:", e.message);
        });
      }
      logger.debug(
        `[YOY Link] topics_snapshot → ${targets.length} room(s) | active=${snapshot.active} | ${snapshot.topics.length} topic(s)`,
      );
      // Track last broadcast active topic — phone messages route here via topicId
      this.phoneActiveTopicId = snapshot.active;
    } catch (e) {
      logger.debug("[YOY Link] topics_snapshot build error (non-fatal):", e.message);
    }
  }

  /**
   * Handle a topic control command from the phone.
   * shape: { yoyControl:true, topic_control:{ action, topicId?, name?, newName?, pinned?, archived? } }
   * Replies always go back as a fresh topics_snapshot — single source of truth,
   * no per-command ack protocol needed. Dispatch is table-driven; per-action
   * behaviour lives in the _tcb* owners above (single-owner rule).
   */
  YOYLinkHandler.prototype._handlePhoneTopicControl = async function(cmd, token) {
    try {
      const relay = this.relay;
      if (!relay || !relay.topicManager) {
        logger.debug("[YOY Link] topic_control ignored — topics system unavailable");
        return;
      }
      const action = String(cmd.action || "").toLowerCase();
      logger.debug(
        `[YOY Link] topic_control from ${token.substring(0, 6)}...: ${action}${cmd.topicId ? " → " + cmd.topicId : ""}`,
      );

      const owner = _TOPIC_CONTROL_OWNERS[action];
      if (!owner) {
        logger.debug("[YOY Link] topic_control unknown action:", action);
        return;
      }
      const mutated = await owner(this, relay, cmd, token);
      if (!mutated) return;
      // Single reply pattern: always push a fresh snapshot after any mutation
      setTimeout(() => this._pushTopicsSnapshot(token), 200);
    } catch (e) {
      logger.debug("[YOY Link] topic_control error (non-fatal):", e.message);
    }
  }
}

module.exports = { applyYoyLinkTopicsBridge };
