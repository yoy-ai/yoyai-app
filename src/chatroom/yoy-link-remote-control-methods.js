// yoy-link-remote-control-methods.js - [W292] phone remote controls (stop + api key)
// Created 2026-10-29. Why a separate mixin: the first attempt edited
// yoy-link-device-methods.js inline and breached the r38 byte-verbatim pin
// (40,960B red line + position-wise guard). Same lesson as W290 media-ack:
// new behavior goes in its own prototype-wiring mixin, chatroom house style
// (cf. yoy-link-media-methods.js).
//
// Two phone controls:
//   ⏹ stop_control    — phone toolbar Stop button. Calls relay.abortCurrentMission()
//                        (kills AI run, child processes, AutoLoop), replies stop_ack.
//   🔑 apikey_control — ☰ menu → API Keys page. "list" → masked snapshot;
//                        "next" → rotate (same logic as /nextkey in
//                        relay-slash-commands.js L417), replies apikey_snapshot.
//
// Hook: decorator around YOYLinkHandler.prototype._handleDeviceMessage —
// intercepts control frames BEFORE the pinned dispatcher runs; anything else
// falls through untouched. Zero edits inside the pinned zone.

const chatroomFs = require("./chatroom-fs");
const fs = require("fs");
const logger = require("../runtime/logger.js");
const PriorityList = require("../shared/priority-list-resolver.js"); // single owner for priorityList read/write

// ── A133 observability ───────────────────────────────────────────────
// Module-scope on purpose: a per-instance counter resets on every control
// frame, so it would either warn every single time (log spam) or never.
// Both of these are the phone's only feedback channel — if they fail, the
// phone UI sits on "working…" and the user cannot tell "YOY is busy" from
// "the ack never arrived".
let ackPostFailures = 0;    // stop_ack / apikey_snapshot never reached the phone
let abortAwaitFailures = 0; // abortCurrentMission() promise rejected

function applyYoyLinkRemoteControlMethods(YOYLinkHandler, deps = {}) {
  const _req = (n) => () => {
    throw new Error("yoy-link-remote-control-methods: deps." + n + " required");
  };
  const getPath = deps.getPath || _req("getPath");
  const relayFactory = deps.relayFactory || null; // optional getter for the live relay

  // ── helpers ──────────────────────────────────────────────────────────
  function _postToDevice(token, obj) {
    try {
      const envelope = JSON.stringify({ text: JSON.stringify(obj) });
      fetch(`https://relay.yoyai.io/api/send/${token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: envelope,
        signal: AbortSignal.timeout(6000),
      }).catch(() => {
        ackPostFailures += 1;
        if (ackPostFailures === 1) {
          console.warn(
            "[YOY Link] control ack POST failed — the phone will not see this reply (count=" +
              ackPostFailures +
              "; counted only, further failures stay quiet)"
          );
        }
      });
    } catch (_) {
      ackPostFailures += 1;
      if (ackPostFailures === 1) {
        console.warn(
          "[YOY Link] control ack could not be built or sent — the phone will not see this reply (count=" +
            ackPostFailures +
            "; counted only)"
        );
      }
    }
  }

  function _readConfig(self) {
    try {
      const configPath = getPath("config", (self && self.dataDir) || ".");
      return chatroomFs.existsSync(configPath) ? JSON.parse(chatroomFs.readFileSync(configPath, "utf8")) : {};
    } catch (e) {
      return {};
    }
  }

  function _currentIdx(keys, cfg) {
    const priorityList = (cfg.routing && cfg.routing.priorityList) || [];
    if (priorityList.length > 0 && keys.length > 0) {
      // [2026-12-07 Grace] entry 0 is read with the LIST's format (global index vs provider ordinal).
      // A digits-only parse picked the wrong key whenever the provider's keys did not start at index 0.
      const hit = PriorityList.resolveFirst(priorityList, keys);
      if (hit.index >= 0 && hit.key) return hit.index;
      const name = PriorityList.providerName(priorityList[0]);
      const m = keys.findIndex((k) => k.provider === name);
      return m >= 0 ? m : 0;
    }
    return 0;
  }

  function _buildSnapshot(cfg) {
    const keys = cfg.apiKeys || [];
    const currentIdx = _currentIdx(keys, cfg);
    return {
      yoyControl: true,
      v: 1,
      type: "apikey_snapshot",
      ts: Date.now(),
      activeIdx: currentIdx,
      keys: keys.map((k, i) => ({
        idx: i,
        provider: k.provider || "unknown",
        model: k.model || k.defaultModel || "",
        masked: k.key ? String(k.key).slice(0, 6) + "…" + String(k.key).slice(-4) : "(none)",
        active: i === currentIdx,
      })),
    };
  }

  // ── ⏹ stop ───────────────────────────────────────────────────────────
  YOYLinkHandler.prototype._handleStopControl = async function (cmd, token) {
    let stopped = false;
    let detail = "";
    try {
      const relay = (typeof relayFactory === "function" && relayFactory()) || this.relay;
      if (relay && typeof relay.abortCurrentMission === "function") {
        const r = relay.abortCurrentMission();
        if (r && typeof r.then === "function") {
          try {
            await r;
          } catch (_) {
            abortAwaitFailures += 1;
            if (abortAwaitFailures === 1) {
              console.warn(
                "[YOY Link] abortCurrentMission() rejected — stop was still acked, but the run may not be fully torn down (count=" +
                  abortAwaitFailures +
                  "; counted only)"
              );
            }
          }
        }
        stopped = true;
        detail = "mission-aborted";
      } else if (relay && relay.yar && typeof relay.yar.abort === "function") {
        relay.yar.abort("user-stop-phone");
        stopped = true;
        detail = "yar-abort";
      } else {
        detail = "no-abort-path";
      }
      logger.debug(`[YOY Link] stop_control ${token.substring(0, 6)}... → ${stopped} (${detail})`);
    } catch (e) {
      detail = "error:" + e.message;
      logger.debug("[YOY Link] stop_control error:", e.message);
    }
    _postToDevice(token, { yoyControl: true, v: 1, type: "stop_ack", ts: Date.now(), stopped, detail });
  };

  // ── 🔑 api key list / rotate ──────────────────────────────────────────
  YOYLinkHandler.prototype._handleApiKeyControl = async function (cmd, token) {
    try {
      const action = String((cmd && cmd.action) || "list").toLowerCase();
      const cfg = _readConfig(this);
      const keys = cfg.apiKeys || [];

      if (action === "next" && keys.length > 1) {
        // Rotate — same logic as /nextkey (relay-slash-commands.js L417)
        const nextIdx = (_currentIdx(keys, cfg) + 1) % keys.length;
        const selectedKey = keys[nextIdx];
        cfg.routing = cfg.routing || {};
        cfg.routing.priorityList = PriorityList.buildPriorityList(keys, nextIdx); // canonical "provider:ordinal", selected key first
        try {
          const configPath = getPath("config", this.dataDir || ".");
          chatroomFs.writeFileSync(configPath, JSON.stringify(cfg, null, 2));
        } catch (wErr) {
          logger.debug("[YOY Link] apikey_control write failed:", wErr.message);
        }
        logger.debug(`[YOY Link] apikey_control next → ${selectedKey.provider} (idx ${nextIdx})`);
      }

      _postToDevice(token, _buildSnapshot(cfg));
      logger.debug(`[YOY Link] apikey_snapshot → ${token.substring(0, 6)}... (${keys.length} keys)`);
    } catch (e) {
      logger.debug("[YOY Link] apikey_control error (non-fatal):", e.message);
    }
  };

  // ── decorator around the pinned dispatcher ───────────────────────────
  const _origHandle = YOYLinkHandler.prototype._handleDeviceMessage;
  if (typeof _origHandle !== "function") {
    throw new Error("yoy-link-remote-control-methods: _handleDeviceMessage missing on YOYLinkHandler");
  }
  YOYLinkHandler.prototype._handleDeviceMessage = function (msg, token, session) {
    // Bare-typed control frames
    if (msg && msg.yoyControl === true && msg.type === "stop_control" && msg.from === "phone") {
      this._handleStopControl(msg.stop_control || {}, token);
      return;
    }
    if (msg && msg.yoyControl === true && msg.type === "apikey_control" && msg.from === "phone") {
      this._handleApiKeyControl(msg.apikey_control || {}, token);
      return;
    }
    // Chat-envelope-wrapped control frames (relay only guarantees message shape)
    if (
      msg &&
      msg.type === "message" &&
      msg.from === "phone" &&
      typeof msg.text === "string" &&
      msg.text.startsWith("{")
    ) {
      try {
        const inner = JSON.parse(msg.text);
        if (inner && inner.yoyControl === true) {
          if (inner.stop_control) {
            this._handleStopControl(inner.stop_control, token);
            return;
          }
          if (inner.apikey_control) {
            this._handleApiKeyControl(inner.apikey_control, token);
            return;
          }
        }
      } catch (_) {
        /* expected: not control JSON — fall through to the pinned dispatcher */
      }
    }
    return _origHandle.call(this, msg, token, session);
  };
}

module.exports = { applyYoyLinkRemoteControlMethods };
