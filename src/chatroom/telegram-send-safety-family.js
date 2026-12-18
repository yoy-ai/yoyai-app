// telegram-send-safety-family.js — [P2-15] send-safety family extracted from
// telegram-media-methods.js (AME C632). Five upload/send methods that carry the
// P2-15 duplicate-risk guarantees: generous 60s/120s upload timeouts, ambiguous
// rethrow (_tgAmbiguous — never blind-retry a possibly-delivered send), and the
// 4-retry/no-duplicate-retry sendMode discipline.
// Prototype-wiring mixin — chatroom house style (cf. telegram-media-methods.js).
// Bodies byte-verbatim from the donor. Dep: logger required directly.
// _fetchRetry stays a telegram.js keeper (reached via `this`).

const chatroomFs = require("./chatroom-fs");
const logger = require("../runtime/logger.js");

// ONE owner per send shape. Each installer wires exactly one prototype
// method, so no function carries more than one concern (queue row ::13 longfn).

function _installSendVideo(TelegramHandler) {
  // Send a video via Telegram — from URL or local file path.
  TelegramHandler.prototype._sendVideo = async function (videoPathOrUrl, caption) {
    if (!this.botToken || !this.chatId) return false;
    try {
      // Local file path → read buffer and send via multipart
      if (!/^https?:\/\//.test(videoPathOrUrl)) {
        const fs = require("fs");
        if (!chatroomFs.existsSync(videoPathOrUrl)) {
          console.error("[Telegram] _sendVideo: file not found:", videoPathOrUrl);
          return false;
        }
        const buf = chatroomFs.readFileSync(videoPathOrUrl);
        return await this._sendVideoBuffer(buf, "video/mp4", videoPathOrUrl.split("/").pop(), caption);
      }
      // Remote URL → JSON body with video URL
      const url = "https://api.telegram.org/bot" + this.botToken + "/sendVideo";
      const resp = await this._fetchRetry(
        url,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: this.chatId,
            video: videoPathOrUrl,
            caption: caption ? caption.substring(0, 1024) : undefined,
            parse_mode: "Markdown",
          }),
          signal: AbortSignal.timeout(60000), // [P2-15] sendMode + generous budget — no duplicate-risk retries
        },
        "sendVideo",
        4,
        true,
      );
      const data = await resp.json();
      if (!data.ok) logger.debug("[Telegram] _sendVideo error:", data.description);
      return !!data.ok;
    } catch (e) {
      console.error("[Telegram] _sendVideo error:", e.message);
      return false;
    }
  };
}

function _installSendVideoBuffer(TelegramHandler) {
  // Send a video from a binary buffer — works for any size, no URL required.
  TelegramHandler.prototype._sendVideoBuffer = async function (buf, mime, fileName, caption) {
    if (!this.botToken || !this.chatId) return false;
    try {
      const form = new globalThis.FormData();
      form.append("chat_id", this.chatId);
      form.append("video", new Blob([buf], { type: mime || "video/mp4" }), fileName || "video.mp4");
      if (caption) form.append("caption", String(caption).substring(0, 1024));
      // Videos up to 50MB allowed for bots; give generous timeout for large uploads
      const resp = await this._fetchRetry(
        `https://api.telegram.org/bot${this.botToken}/sendVideo`,
        {
          method: "POST",
          body: form,
          signal: AbortSignal.timeout(120000),
        },
        "sendVideoBuffer",
        4,
        true,
      );
      const data = await resp.json();
      if (!data.ok) logger.debug("[Telegram] _sendVideoBuffer error:", data.description);
      return !!data.ok;
    } catch (e) {
      if (e && e._tgAmbiguous) throw e; // [P2-15] may have delivered — never blind-retry
      console.error("[Telegram] _sendVideoBuffer error:", e.message);
      return false;
    }
  };
}

function _installSendPhoto(TelegramHandler) {
  // Send a photo via Telegram
  TelegramHandler.prototype._sendPhoto = async function (photoUrl, caption) {
    try {
      const url = "https://api.telegram.org/bot" + this.botToken + "/sendPhoto";
      const resp = await this._fetchRetry(
        url,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: this.chatId,
            photo: photoUrl,
            caption: caption ? caption.substring(0, 1024) : undefined,
            parse_mode: "Markdown",
          }),
          signal: AbortSignal.timeout(60000), // [P2-15] was 30s — slow uploads must not time out into blind retries
        },
        "sendPhoto",
        4,
        true,
      );
      const data = await resp.json();
      return data.ok;
    } catch (e) {
      return false;
    }
  };
}

function _installSendPhotoBuffer(TelegramHandler) {
  // Send a photo from a binary buffer — works for any size, no URL required.
  // Uses native FormData + Blob (not npm form-data — see MEMORY.md permanent lesson).
  TelegramHandler.prototype._sendPhotoBuffer = async function (buf, mime, fileName, caption) {
    if (!this.botToken || !this.chatId) return false;
    try {
      const form = new globalThis.FormData();
      form.append("chat_id", this.chatId);
      form.append("photo", new Blob([buf], { type: mime || "image/jpeg" }), fileName || "image.jpg");
      if (caption) form.append("caption", String(caption).substring(0, 1024));
      const resp = await this._fetchRetry(
        `https://api.telegram.org/bot${this.botToken}/sendPhoto`,
        {
          method: "POST",
          body: form,
          signal: AbortSignal.timeout(60000), // [P2-15] was 15s — a chart upload that takes >15s DELIVERS then aborts; retrying duplicated it
        },
        "sendPhotoBuffer",
        4,
        true,
      );
      const data = await resp.json();
      if (!data.ok) logger.debug("[Telegram] _sendPhotoBuffer error:", data.description);
      return !!data.ok;
    } catch (e) {
      // [P2-15] Ambiguous (timeout after upload) may have DELIVERED — rethrow so
      // the caller does NOT auto-fallback to sendDocument (that duplicated photos).
      if (e && e._tgAmbiguous) throw e;
      console.error("[Telegram] _sendPhotoBuffer error:", e.message);
      return false;
    }
  };
}

function _installSendDocumentBuffer(TelegramHandler) {
  // Send a document (PDF, ZIP, etc.) from a binary buffer.
  TelegramHandler.prototype._sendDocumentBuffer = async function (buf, mime, fileName) {
    if (!this.botToken || !this.chatId) return false;
    try {
      const form = new globalThis.FormData();
      form.append("chat_id", this.chatId);
      form.append("document", new Blob([buf], { type: mime || "application/octet-stream" }), fileName || "file");
      const resp = await this._fetchRetry(
        `https://api.telegram.org/bot${this.botToken}/sendDocument`,
        {
          method: "POST",
          body: form,
          signal: AbortSignal.timeout(120000), // [P2-15] was 15s — document reports are big; 15s aborts delivered-then-retried = duplicates
        },
        "sendDocumentBuffer",
        4,
        true,
      );
      const data = await resp.json();
      if (!data.ok) logger.debug("[Telegram] _sendDocumentBuffer error:", data.description);
      return !!data.ok;
    } catch (e) {
      if (e && e._tgAmbiguous) throw e; // [P2-15] may have delivered — never blind-retry
      console.error("[Telegram] _sendDocumentBuffer error:", e.message);
      return false;
    }
  };
}

function applyTelegramSendSafetyMethods(TelegramHandler) {
  _installSendVideo(TelegramHandler);
  _installSendVideoBuffer(TelegramHandler);
  _installSendPhoto(TelegramHandler);
  _installSendPhotoBuffer(TelegramHandler);
  _installSendDocumentBuffer(TelegramHandler);
}

module.exports = { applyTelegramSendSafetyMethods };
