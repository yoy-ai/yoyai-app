// telegram-media-methods.js — media + send family extracted from telegram.js (AME Cycle 31)
// Methods: downloadFile, _extractImageUrls, _extractVideoUrls, _registerBotCommands, send
//          (_flushMediaGroup/_processMediaGroup -> ./telegram-media-group-family.js AME C643;
//           _sendVideo.._sendDocumentBuffer -> ./telegram-send-safety-family.js C632)
// Prototype-wiring mixin — chatroom house style (cf. relay-ai-methods.js apply pattern).
// Method bodies byte-verbatim from telegram.js; only header lines adapted to assignment form.
// _getAttachDir is telegram.js module-private (shares _attachRoot cache) → injected via deps.

const logger = require("../runtime/logger.js");
const { applyTelegramSendSafetyMethods } = require("./telegram-send-safety-family.js");
const { applyTelegramDownloadMethods } = require("./telegram-download-methods.js"); // AME C639
const { applyTelegramMediaGroupMethods } = require("./telegram-media-group-family.js");
// [ROOT FIX 2026-11-18, port of window #797] Outbound transport chokepoint: the old
// "outbound markup guard" import in telegram.js was dead code — Telegram text left
// raw. Every outbound message now runs the single leak-marker registry.
const { stripLeaks } = require("../runtime/leak-markers");
let _stripWarned = false; // bounded log guard (never per-message spam)
const _stripOutbound = (m) => {
  try {
    if (typeof m === "string") return stripLeaks(m);
    if (m && typeof m.text === "string") return { ...m, text: stripLeaks(m.text) };
  } catch (e) {
    // Bounded: one line per process. A strip failure must never block a send,
    // but silence hid it entirely (w1116 empty-catch debt).
    if (!_stripWarned) {
      _stripWarned = true;
      logger.warn("[Telegram] leak-marker strip failed (suppressed after first):", e && e.message);
    }
  }
  return m;
}; // AME C643

// fs single owners (#3232 idiom; #3294/#3309 precedent). Both call sites re-required "fs"
// and re-ran the same exists+read pair; paths come from _extractVideoUrls/_extractImageUrls
// (local cache files), so one guard + one documented suppression per op replaces 4 sites.
const boundary = require("../runtime/util/boundary-fs");
const _isSafeMediaPath = (v) => typeof v === "string" && v.length > 0 && !v.includes("\0");
const _mediaExists = (v) => _isSafeMediaPath(v) && boundary.exists(v);
const _mediaRead = (v) => {
  if (!_isSafeMediaPath(v)) throw new Error("telegram-media-methods: unsafe media path");
  return boundary.read(v);
};
// Single owner for the URL-stripping block previously copy-pasted into both branches.
const _cleanTextAroundUrls = (text, urls) => {
  let out = text;
  for (let i = 0; i < urls.length; i++) out = out.replace(urls[i], "");
  return out
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
};

function applyTelegramMediaMethods(TelegramHandler, deps = {}) {
  const _getAttachDir =
    deps._getAttachDir ||
    (() => {
      throw new Error("telegram-media-methods: deps._getAttachDir required");
    });

  // [AME C639] downloadFile family (getFile/download pipeline + KB auto-ingest)
  // extracted byte-verbatim to ./telegram-download-methods.js; wired here so
  // applyTelegramMediaMethods stays the single entry (C632 seam pattern).
  applyTelegramDownloadMethods(TelegramHandler, { _getAttachDir });

  // [AME C643] Media Group Batching family (_flushMediaGroup/_processMediaGroup)
  // extracted byte-verbatim to ./telegram-media-group-family.js; wired here so
  // applyTelegramMediaMethods stays the single entry (C639 seam pattern).
  applyTelegramMediaGroupMethods(TelegramHandler);

  // [T2-BC w17] single owner for image+video extraction; MEDIA_ORDER is behaviour.
  const MEDIA_EXTS = { image: "png|jpg|jpeg|gif|webp", video: "mp4|webm|mov|m4v" };
  const MEDIA_ORDER = { image: ["remote", "oaialle", "md", "local"], video: ["remote", "local", "md"] };
  const localMediaRe = (exts) =>
    new RegExp(`(?:file:\\/\\/)?\\/(?:Users|home|tmp|var|Applications|Volumes)\\/[^\\s)"']+\\.(?:${exts})`, "gi");
  function _extractMediaUrls(text, kind) {
    const urls = [];
    const push = (u) => {
      if (u && urls.indexOf(u) === -1) urls.push(u);
    };
    const exts = MEDIA_EXTS[kind];
    const remoteRe = new RegExp(`(https?:\\/\\/[^\\s)]+\\.(?:${exts})(?:[?][^\\s)]*|))`, "gi");
    const oaiRe = /(https?:\/\/oaidalleapiprodscus[^\s)]+)/gi;
    const mdRe =
      kind === "image" ? /!\[[^\]]*\]\((https?:\/\/[^)]+)\)/g : /!\[[^\]]*\]\(([^)]+\.(?:mp4|webm|mov|m4v))\)/g;
    for (const source of MEDIA_ORDER[kind]) {
      if (source === "local") {
        const localRe = localMediaRe(exts);
        for (let lm = localRe.exec(text); lm !== null; lm = localRe.exec(text)) push(lm[0]);
        continue;
      }
      const re = source === "remote" ? remoteRe : source === "oaialle" ? oaiRe : mdRe;
      for (let m = re.exec(text); m !== null; m = re.exec(text)) push(m[1] || m[0]);
    }
    return urls;
  }
  TelegramHandler.prototype._extractImageUrls = function (text) {
    return _extractMediaUrls(text, "image");
  };
  TelegramHandler.prototype._extractVideoUrls = function (text) {
    return _extractMediaUrls(text, "video");
  };

  // [AME C632] P2-15 send-safety family (_sendVideo/_sendVideoBuffer/_sendPhoto/
  // _sendPhotoBuffer/_sendDocumentBuffer) extracted byte-verbatim to
  // ./telegram-send-safety-family.js; wired here so applyTelegramMediaMethods
  // stays the single entry (re-entrant, facade identity preserved).
  applyTelegramSendSafetyMethods(TelegramHandler);

  // v1.6.0: Register bot menu commands — appears as "/" menu in Telegram
  TelegramHandler.prototype._registerBotCommands = async function () {
    if (!this.botToken) return;
    const commands = [
      { command: "start", description: "\u{1F44B} Get started / welcome message" },
      { command: "stop", description: "⛔ Stop current running task" },
      { command: "topics", description: "📋 List all topics" },
      { command: "newtopic", description: "➕ Create & switch to a new topic" },
      { command: "switch", description: "🔀 Switch to a topic" },
      { command: "home", description: "🏠 Back to HOME topic" },
      { command: "reset", description: "🔄 Full context reset" },
      { command: "sync", description: "💾 Force save all memory to disk" },
      { command: "voice", description: "🎙️ Toggle voice output on/off" },
      { command: "language", description: "🌐 Switch response language" },
      { command: "model", description: "🤖 Show or switch AI key" },
      { command: "nextkey", description: "🔄 Switch to next API key" },
      { command: "status", description: "📊 System status & info" },
      { command: "memory", description: "🧠 Memory status" },
      { command: "history", description: "📜 Recent messages" },
      { command: "safe", description: "🛡️ Toggle desktop safe mode" },
      { command: "usage", description: "💳 API usage & key stats" },
      { command: "deltopic", description: "🗑️ Delete a topic" },
      { command: "renametopic", description: "✏️ Rename a topic" },
      { command: "help", description: "❓ Show all commands" },
    ];
    try {
      const resp = await this._fetchRetry("https://api.telegram.org/bot" + this.botToken + "/setMyCommands", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ commands }),
        signal: AbortSignal.timeout(15000),
      });
      const data = await resp.json();
      if (data.ok) {
        logger.debug("[Telegram] Bot menu commands registered (" + commands.length + ")");
      } else {
        console.warn("[Telegram] Bot menu registration failed:", data.description);
      }
    } catch (e) {
      console.warn("[Telegram] Bot menu registration error:", e.message);
    }
  };

  // [L148 debt 1119] send() was a 3-lane media router with both delivery loops
  // inline (CC 39 > 30). Each lane's loop is now one cohesive single-owner helper
  // (cf. _extractMediaUrls / _cleanTextAroundUrls precedents in this file).
  // Verbatim relocation — behaviour unchanged, no threshold raised, no disable.
  const _sendVideoLane = async (h, urls, message) => {
    const cleanText = _cleanTextAroundUrls(message, urls);
    for (let j = 0; j < urls.length; j++) {
      const cap = j === 0 && cleanText ? cleanText : undefined;
      const ok = await h._sendVideo(urls[j], cap);
      if (!ok) {
        // Fallback to document send (still delivers the file)
        if (_mediaExists(urls[j])) {
          const buf = _mediaRead(urls[j]);
          await h._sendDocumentBuffer(buf, "video/mp4", urls[j].split("/").pop());
        } else {
          await h._sendText((cap || "") + "\n🎬 " + urls[j]);
        }
      }
    }
  };
  const _sendImageLane = async (h, urls, message) => {
    // Clean text: remove image URLs and markdown image syntax
    const cleanText = _cleanTextAroundUrls(message, urls);
    // Send first image with caption, rest without
    for (let j = 0; j < urls.length; j++) {
      const cap = j === 0 && cleanText ? cleanText : undefined;
      let ok = false;
      if (/^https?:\/\//.test(urls[j])) {
        ok = await h._sendPhoto(urls[j], cap);
      } else {
        // Local cached file → read buffer and send as photo (never hotlink)
        try {
          if (_mediaExists(urls[j])) {
            const buf = _mediaRead(urls[j]);
            ok = await h._sendPhotoBuffer(buf, "image/jpeg", "image.jpg", cap);
          }
        } catch (e) {
          logger.debug("[Telegram] local photo send failed:", e.message);
        }
      }
      if (!ok) {
        // Fallback to text
        await h._sendText((cap || "") + "\n🖼️ " + urls[j]);
      }
    }
  };

  // Send message back to Telegram — with media detection
  TelegramHandler.prototype.send = async function (message) {
    this._stopTyping(); // stop typing indicator before sending response
    if (!this.botToken || !this.chatId) return;
    message = _stripOutbound(message); // [ROOT FIX 2026-11-18] outbound leak chokepoint

    try {
      // ── Video delivery (mp4/webm/mov) — local files or URLs ──────────────
      const videoUrls = this._extractVideoUrls(message);
      if (videoUrls.length > 0) {
        await _sendVideoLane(this, videoUrls, message);
        return;
      }

      const imageUrls = this._extractImageUrls(message);
      if (imageUrls.length > 0) {
        await _sendImageLane(this, imageUrls, message);
        // If multiple images and caption was sent with first, we're done
        return;
      }

      // No images — plain text
      await this._sendText(message);
    } catch (e) {
      console.error("[Telegram] Send exception:", e.message);
    }
  };
}

module.exports = { applyTelegramMediaMethods };
