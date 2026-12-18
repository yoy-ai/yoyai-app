// telegram-download-methods.js — downloadFile family extracted from
// telegram-media-methods.js (AME C639). One method: downloadFile — the
// getFile/download pipeline persisting Telegram attachments to disk for
// reliable IPC + OS app opening, incl. the KB auto-ingest path.
// Prototype-wiring mixin — chatroom house style (cf. telegram-send-safety-family.js);
// wired by applyTelegramMediaMethods (single entry, re-entrant facade identity).
// Deps: logger required directly; _getAttachDir injected via deps (shares
// telegram.js _attachRoot cache).
// Debt 2026-11-19: downloadFile CC 33 -> 30; its four inlined concerns (MIME
// table, type classifier, filename sanitiser, KB ingest) now have one owner each.

const logger = require("../runtime/logger.js");
const boundary = require("../runtime/util/boundary-fs");

// Extension -> MIME. Hoisted: previously rebuilt on every single download.
const _MIME_MAP = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  mp4: "video/mp4",
  mov: "video/quicktime",
  ogg: "audio/ogg",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  csv: "text/csv",
  txt: "text/plain",
  md: "text/markdown",
  zip: "application/zip",
  rar: "application/x-rar-compressed",
  "7z": "application/x-7z-compressed",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

// Container whose MIME string does not name its own extension.
const _EXT_TYPE_MAP = { xlsx: "xls", xls: "xls", csv: "xls", docx: "doc", doc: "doc" };

function _classifyFileType(mime, ext) {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (mime === "application/pdf") return "pdf";
  if (mime.includes("spreadsheet") || mime.includes("excel")) return "xls";
  if (mime.includes("word") || mime.includes("document")) return "doc";
  return _EXT_TYPE_MAP[ext] || "file";
}

// Unicode-safe: keep letters of ALL languages (CJK/emoji), only strip path
// separators + control chars + reserved chars. Matches macOS/Linux filename
// rules. Windows forbids <>:"|?* — handled here too.
function _safeFileName(name) {
  return (
    String(name || "file")
      .replace(/[\/\\\u0000]/g, "")
      .replace(/[<>:"|?*\u0001-\u001f]/g, "")
      .replace(/^[.\s]+/, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 180) || "file"
  );
}

// Auto-ingest into Knowledge Base — fire-and-forget; skip silently if the agent
// is not ready. Bounded logging on failure paths only.
function _autoIngestIntoKb(localPath, fileName) {
  try {
    const { fileAgent } = require("../runtime/file-agent");
    if (!fileAgent?._ready) return;
    const { runBatch } = require("../runtime/file-agent/ingestion-coordinator");
    runBatch([localPath], fileAgent._kb, null).catch((e) =>
      logger.debug("[Telegram] KB ingest batch failed: " + (e && e.message ? e.message : e)),
    );
    logger.debug("[Telegram] Auto-ingesting file into KB: " + fileName);
  } catch (e) {
    logger.debug("[Telegram] KB auto-ingest skipped: " + (e && e.message ? e.message : e));
  }
}

function applyTelegramDownloadMethods(TelegramHandler, deps = {}) {
  const _getAttachDir =
    deps._getAttachDir ||
    (() => {
      throw new Error("telegram-download-methods: deps._getAttachDir required");
    });

  // Download a file from Telegram — saves to disk for reliable IPC + OS app opening
  // Returns: { url (data URI for images), localPath (saved file), type, mimeType, name, size }
  TelegramHandler.prototype.downloadFile = async function (fileId) {
    try {
      // Get file path from Telegram
      const fileUrl = "https://api.telegram.org/bot" + this.botToken + "/getFile?file_id=" + fileId;
      const fileResp = await this._fetchRetry(fileUrl, { signal: AbortSignal.timeout(15000) });
      const fileData = await fileResp.json();
      if (!fileData.ok || !fileData.result.file_path) return null;

      // Download the actual file
      const downloadUrl = "https://api.telegram.org/file/bot" + this.botToken + "/" + fileData.result.file_path;
      const resp = await this._fetchRetry(downloadUrl, { signal: AbortSignal.timeout(60000) });
      const buffer = Buffer.from(await resp.arrayBuffer());

      // Determine mime type from extension, then classify for icon rendering
      const ext = fileData.result.file_path.split(".").pop().toLowerCase();
      const mime = _MIME_MAP[ext] || "application/octet-stream";
      const fileType = _classifyFileType(mime, ext);

      // Use the original filename from Telegram path (user-friendly)
      const fileName = fileData.result.file_path.split("/").pop();

      // Save file to disk — ensures localPath exists for OS app opening + LLM file access
      // Images keep their data URI too (for vision API inline delivery).
      // Non-images get localPath only (avoids giant data URIs in IPC).
      const path = require("path");
      const attachDir = path.join(_getAttachDir(), "telegram");
      if (!boundary.exists(attachDir)) boundary.mkdir(attachDir, { recursive: true });
      // Name-collision handling: keep the ORIGINAL user-visible filename first
      // (so files stay recognizable: "報告.docx" not "1788xxxxx-報告.docx").
      // Short date suffix YYMMDD only added if same name already exists in dir.
      const base = _safeFileName(fileName);
      let safeName = base;
      if (boundary.exists(path.join(attachDir, safeName))) {
        const d = new Date();
        const ymd = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
        const dot = base.lastIndexOf(".");
        safeName = dot > 0 ? `${base.slice(0, dot)}-${ymd}${base.slice(dot)}` : `${base}-${ymd}`;
      }

      const localPath = path.join(attachDir, safeName);
      boundary.write(localPath, buffer);

      const result = {
        type: fileType,
        mimeType: mime,
        name: fileName,
        size: buffer.length,
        localPath: localPath, // Always available for OS open + LLM access
      };

      // All types: set file:// URL for IPC/chatroom display (small, avoids IPC buffer limits)
      result.url = result.fileUrl = "file://" + localPath.replace(/\\/g, "/");

      // Images: also include data URI for vision API inline delivery (kept separate from IPC URL)
      if (fileType === "image") {
        const base64 = buffer.toString("base64");
        result.dataUri = "data:" + mime + ";base64," + base64; // Used by vision API only — NOT sent through IPC
      }

      logger.debug(
        "[Telegram] Downloaded file: " +
          fileName +
          " (" +
          Math.round(buffer.length / 1024) +
          "KB) type=" +
          fileType +
          " saved=" +
          localPath,
      );

      // ── Auto-ingest into Knowledge Base ──────────────────────────────────
      _autoIngestIntoKb(localPath, fileName);

      return result;
    } catch (e) {
      console.error("[Telegram] File download error:", e.message);
      return null;
    }
  };
}

module.exports = { applyTelegramDownloadMethods };
