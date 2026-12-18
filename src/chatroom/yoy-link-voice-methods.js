// yoy-link-voice-methods.js - [W309-u1] TTS instant mute: phone 🔇 → desktop speech stops mid-utterance
// Created 2026-11-02. Why a separate mixin: same lesson as W290/W292/W308 — the
// r38 byte-verbatim pin forbids editing pinned files inline; new phone controls
// get their own prototype-wiring mixin, chatroom house style.
//
// The gap this closes: the phone's 🔇 toggleSpeaker() only cancelled the PHONE's
// own speechSynthesis — YOY's desktop voice kept talking. Meanwhile the desktop
// already has a battle-tested instant-stop chain (v1.6.6): `voice-toggle` IPC →
// renderer onVoiceToggle → _ttsAudio.pause() + speechSynthesis.cancel() + queue
// wipe (src/renderer/js/enhancement-stt.js). That chain was Telegram-only
// (/voice off in relay-slash-commands.js L661-668). This mixin gives Chat Link
// v2 phones the same lever with ZERO new plumbing on the desktop side:
//
//   phone 🔇 tb-tts → voice_control {action:'mute'|'unmute'} over WS →
//   this decorator → write cfg.voice.enabled (same file /voice uses) →
//   broadcast "voice-toggle" {enabled} to every BrowserWindow → renderer kills
//   speech mid-utterance → phone gets voice_ack.
//
// Config + IPC reuse the EXACT same code path as /voice on|off (single source
// of truth for the voice flag), so the two toggles can never drift apart.
// Failure is honest (W306 rule): any error replies voice_error with reason.
// Unmute does NOT auto-speak anything — it only re-arms future replies.

const chatroomFs = require("./chatroom-fs");
const fs = require("fs");
const logger = require("../runtime/logger.js");

function applyYoyLinkVoiceMethods(YOYLinkHandler, deps = {}) {
  const getPath = deps.getPath || ((k) => require("../runtime/paths").getPath(k));
  const getWindows =
    deps.getWindows ||
    (() => {
      const { BrowserWindow } = require("electron");
      return BrowserWindow.getAllWindows();
    });
  const _now = deps.now || (() => Date.now());
  const _fetch =
    deps.fetch || ((url, opts = {}) => fetch(url, { ...opts, signal: opts.signal || AbortSignal.timeout(6000) }));

  function _postToDevice(token, obj) {
    // fire-and-forget ack via relay REST (same channel family as W308 eyevu)
    try {
      const url = `https://relay.yoyai.io/api/send/${token}`;
      const body = JSON.stringify({ text: JSON.stringify(obj) });
      _fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        signal: AbortSignal.timeout(6000),
      }).catch((_postErr) => logger.debug("[W309] voice control post failed:", _postErr && _postErr.message));
    } catch (_) {
      logger.debug("[W309] voice control post failed:", _ && _.message);
    }
  }

  YOYLinkHandler.prototype._handleVoiceControl = async function (cmd, token) {
    const t0 = _now();
    try {
      const action = cmd && cmd.action;
      if (action !== "mute" && action !== "unmute") {
        _postToDevice(token, {
          yoyControl: true,
          v: 1,
          type: "voice_error",
          ts: _now(),
          error: "unknown action (want mute|unmute)",
        });
        return;
      }
      const enabled = action === "unmute";
      // 1. Persist via the SAME config path /voice uses (getPath idiom, W292)
      const configPath = getPath("config", (this && this.dataDir) || ".");
      const cfg = chatroomFs.existsSync(configPath) ? JSON.parse(chatroomFs.readFileSync(configPath, "utf8")) : {};
      cfg.voice = cfg.voice || {};
      cfg.voice.enabled = enabled;
      chatroomFs.writeFileSync(configPath, JSON.stringify(cfg, null, 2));
      // 2. Broadcast the v1.6.6 instant-stop IPC to every window — renderer
      //    kills _ttsAudio + speechSynthesis + segment queue mid-utterance.
      let winCount = 0;
      try {
        const wins = getWindows();
        winCount = Array.isArray(wins) ? wins.length : 0;
        for (const w of wins) {
          if (w && w.webContents && typeof w.webContents.send === "function") {
            w.webContents.send("voice-toggle", { enabled, source: "chat-link-phone" });
          }
        }
      } catch (_) {
        logger.debug("[W309] voice-toggle broadcast skipped (no windows):", _ && _.message);
      }
      logger.debug(
        `[YOY Link] voice_control ${action} → ${String(token).substring(0, 6)}... ` +
          `(cfg saved, ${winCount} window(s) notified, ${_now() - t0}ms, W309-u1)`,
      );
      // 3. Honest ack back to the phone
      _postToDevice(token, {
        yoyControl: true,
        v: 1,
        type: "voice_ack",
        ts: _now(),
        tookMs: _now() - t0,
        action,
        enabled,
      });
    } catch (e) {
      logger.debug("[W309] voice control error:", e && e.message);
      _postToDevice(token, {
        yoyControl: true,
        v: 1,
        type: "voice_error",
        ts: _now(),
        stage: "config",
        error: e.message || String(e),
      });
    }
  };

  // ── decorator around the W308 dispatcher (same pattern as W292/W308) ────
  const _origHandle = YOYLinkHandler.prototype._handleDeviceMessage;
  if (typeof _origHandle !== "function") {
    throw new Error("yoy-link-voice-methods: _handleDeviceMessage missing on YOYLinkHandler");
  }
  YOYLinkHandler.prototype._handleDeviceMessage = function (msg, token, session) {
    // Bare-typed control frame
    if (msg && msg.yoyControl === true && msg.type === "voice_control" && msg.from === "phone") {
      this._handleVoiceControl(msg.voice_control || {}, token);
      return;
    }
    // Chat-envelope-wrapped control frame (relay only guarantees message shape)
    if (
      msg &&
      msg.type === "message" &&
      msg.from === "phone" &&
      typeof msg.text === "string" &&
      msg.text.startsWith("{")
    ) {
      try {
        const inner = JSON.parse(msg.text);
        if (inner && inner.yoyControl === true && inner.voice_control) {
          this._handleVoiceControl(inner.voice_control, token);
          return;
        }
      } catch (_) {
        logger.debug("[W309] voice frame not control JSON — ignored:", _ && _.message);
      }
    }
    return _origHandle.call(this, msg, token, session);
  };
}

module.exports = { applyYoyLinkVoiceMethods };
