"use strict";
// inline-attachment-spill.js — THE SINGLE OWNER for inline (data: URI) attachment persistence.
//
// WHY THIS EXISTS (chat:inline-attachment-lost-next-turn):
// relay-pm-history.js _pmHistoryIntake must keep oversized base64 data URIs OUT of
// history.json — a single 15MB PPTX blob bloated a topic file to 15MB, caused 60s
// auto-save rewrites and burned an ONNX embedder at 100% CPU for 46h. That guard is
// correct and stays.
//
// The old mechanism, however, rewrote `url` to `a.localPath || a.fileUrl || null`. For an
// INLINE-ONLY attachment — a desktop paste, a Telegram inline upload, anything that never
// landed on disk — both fallbacks are absent, so `url` became null. The history entry kept
// a name and a mimeType but no reachable bytes. On the follow-up turn
// buildRehydratedAttachmentsForFollowUp() gates on
// `transport.localPath || transport.fileUrl || transport.url`, saw nothing, and returned [].
// The attachment silently vanished on turn 2.
//
// The correct mechanism: drop the PAYLOAD, keep a POINTER. Decode the bytes once, write them
// to a single durable file, and persist that path as localPath + url. history.json stays
// bounded (metadata only) and the attachment remains rehydratable.
//
// ONE OWNER, BOTH SIZES (2026-11-24 consolidation of #4575 / #4573 / #4570):
// there were three competing half-fixes for the under-512KB inline case, each with its own
// module or flag. Consolidated here: `persistAnySize` makes this one function persist an
// inline data: URI of ANY size, so relay-pm-history.js stays the ONE caller with no second
// owner to drift. `maxSpillBytes` keeps the 2026-09-12 attachment-bomb guard's teeth — a
// pathological blob is REFUSED (never decoded, never written) instead of being decoded into
// memory.
//
// Trust model: the bytes come from the message itself (base64 we decode), never a
// message-supplied path. The destination is minted HERE from assetsDir + a content hash, so
// no caller path ever reaches the write. Failures degrade to the old behaviour (url null)
// and are never thrown into the intake — a spill failure must not break a chat turn.

const nodePath = require("path");
const os = require("os");
const crypto = require("crypto");
const logger = require("../runtime/logger");

const DEFAULT_MAX_INLINE_BYTES = 512 * 1024;
// Upper bound on what we are willing to DECODE. Anything past this is refused outright —
// base64 expands ~4/3, so a 30MB data: URI is already ~22MB of resident memory on top of the
// history entry holding it. Refusal is a fail-safe, never a throw.
const DEFAULT_MAX_SPILL_BYTES = 25 * 1024 * 1024;

const MIME_EXT = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/bmp": "bmp",
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/markdown": "md",
  "application/json": "json",
  "text/csv": "csv",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/msword": "doc",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/webm": "webm",
  "video/mp4": "mp4",
};

/** Parse a data: URI into { buffer, mime } or null when it is not decodable. */
function decodeDataUri(uri) {
  if (typeof uri !== "string" || !uri.startsWith("data:")) return null;
  const commaAt = uri.indexOf(",");
  if (commaAt === -1) return null;
  const header = uri.slice(5, commaAt);
  const body = uri.slice(commaAt + 1);
  const isBase64 = /;base64/i.test(header);
  const mime = header.split(";")[0] || "application/octet-stream";
  try {
    const buffer = isBase64 ? Buffer.from(body, "base64") : Buffer.from(decodeURIComponent(body), "utf8");
    if (!buffer || buffer.length === 0) return null;
    return { buffer, mime };
  } catch (_e) {
    return null;
  }
}

/** Default deps: real fs through the audited chatroom boundary, durable data dir. */
function defaultDeps() {
  const chatroomFs = require("./chatroom-fs");
  let assetsDir;
  try {
    const runtimePaths = require("../runtime/paths");
    const base = typeof runtimePaths.getPath === "function" ? runtimePaths.getPath() : null;
    assetsDir = base
      ? nodePath.join(String(base), "inline-attachments")
      : nodePath.join(os.tmpdir(), "yoy-inline-attachments");
  } catch (_e) {
    // Visible, never silent: losing the instance data dir is a real degraded mode — spill
    // files land in tmp and will NOT survive a reboot. Log it so that mode is diagnosable.
    logger.debug(`[AttachmentSpill] instance data dir unavailable, falling back to tmp: ${_e?.message || _e}`);
    assetsDir = nodePath.join(os.tmpdir(), "yoy-inline-attachments");
  }
  return {
    assetsDir,
    maxInlineBytes: DEFAULT_MAX_INLINE_BYTES,
    maxSpillBytes: DEFAULT_MAX_SPILL_BYTES,
    persistAnySize: false,
    // Media prefixes that must stay INLINE below the threshold: the vision path
    // (relay-user-content resolveVisionUrl) prefers a data: URI for small images.
    keepInlineMimes: [],
    joinPath: nodePath.join,
    mkdirp: (p) => chatroomFs.mkdirSync(p, { recursive: true }),
    writeBinary: (p, buf) => {
      chatroomFs.writeFileSync(p, buf);
      return { ok: true, path: p };
    },
  };
}

/**
 * Persist one inline attachment to disk, keeping exactly one durable reference.
 *
 * Returns the attachment UNCHANGED when it is not an inline data: URI, or when it is under
 * `maxInlineBytes` and the caller did not ask for `persistAnySize`.
 *
 * Refusal shape (`_inlineSpillRefused`): the blob exceeded `maxSpillBytes`, so it is NOT
 * decoded and NOT written. url is null — the caller must disclose the loss rather than
 * pretend the turn had no attachment.
 */
function spillInlineAttachment(attachment, deps) {
  const d = deps || defaultDeps();
  const maxInlineBytes = Number(d.maxInlineBytes) > 0 ? Number(d.maxInlineBytes) : DEFAULT_MAX_INLINE_BYTES;
  const maxSpillBytes = Number(d.maxSpillBytes) > 0 ? Number(d.maxSpillBytes) : DEFAULT_MAX_SPILL_BYTES;
  const persistAnySize = !!d.persistAnySize;
  const keepInlineMimes = Array.isArray(d.keepInlineMimes) ? d.keepInlineMimes : [];

  if (!attachment || typeof attachment !== "object") return attachment;
  const uri = attachment.url;
  if (typeof uri !== "string" || !uri.startsWith("data:")) return attachment;

  if (uri.length <= maxInlineBytes) {
    const mime = String(attachment.mimeType || "").toLowerCase();
    const mustStayInline = keepInlineMimes.some((p) => mime.startsWith(String(p).toLowerCase()));
    if (!persistAnySize || mustStayInline) {
      return attachment; // small blob stays inline — vision gets the data URI directly
    }
  }

  // Existing on-disk reference wins: strip the redundant inline copy, zero behaviour change.
  if (attachment.localPath || attachment.fileUrl) {
    return { ...attachment, url: attachment.localPath || attachment.fileUrl, _inlineStripped: true };
  }

  // 2026-09-12 ATTACHMENT-BOMB GUARD, second half: refuse pathological sizes BEFORE decode.
  // A bomb must never cost us the decode (or the write): fail safe and let the caller say so.
  if (uri.length > maxSpillBytes) {
    logger.debug(
      `[AttachmentSpill] refused pathological inline blob (${Math.round(uri.length / 1024)}KB > ${Math.round(
        maxSpillBytes / 1024,
      )}KB cap) for ${attachment.name || "attachment"}`,
    );
    return {
      ...attachment,
      url: null,
      _inlineStripped: true,
      _inlineSpillRefused: true,
      _inlineSpillRefusedBytes: uri.length,
    };
  }

  // Inline-only: this is the case that used to lose the attachment entirely.
  const decoded = decodeDataUri(uri);
  if (!decoded) {
    return { ...attachment, url: null, _inlineStripped: true, _inlineSpillFailed: true };
  }

  try {
    const ext = MIME_EXT[decoded.mime] || "bin";
    const digest = crypto.createHash("sha256").update(decoded.buffer).digest("hex").slice(0, 32);
    const baseName = String(attachment.name || "attachment")
      .replace(/\.[^.]*$/, "")
      .replace(/[^\w.-]+/g, "_")
      .slice(0, 40);
    const destPath = d.joinPath(String(d.assetsDir), `${baseName}_${digest}.${ext}`);
    d.mkdirp(String(d.assetsDir));
    d.writeBinary(destPath, decoded.buffer);
    return {
      ...attachment,
      url: destPath,
      localPath: destPath,
      _inlineStripped: true,
      _inlineSpilled: true,
      _inlinePersisted: true,
      _inlineSpilledBytes: decoded.buffer.length,
    };
  } catch (_e) {
    // Never break a chat turn: degrade to the pre-fix shape rather than throwing.
    return { ...attachment, url: null, _inlineStripped: true, _inlineSpillFailed: true };
  }
}

/**
 * Map an attachment list through spillInlineAttachment.
 * With `persistAnySize` every inline data: URI is considered, not only the oversized ones.
 */
function spillInlineAttachments(attachments, overrides) {
  const list = Array.isArray(attachments) ? attachments : [];
  const persistAnySize = !!overrides?.persistAnySize;
  const threshold = Number(overrides?.maxInlineBytes) > 0 ? Number(overrides.maxInlineBytes) : DEFAULT_MAX_INLINE_BYTES;
  const needsWork = list.some(
    (a) =>
      a &&
      typeof a.url === "string" &&
      a.url.startsWith("data:") &&
      (persistAnySize || a.url.length > threshold),
  );
  if (!needsWork) return list;

  const deps = overrides ? { ...defaultDeps(), ...overrides } : defaultDeps();
  return list.map((a) => spillInlineAttachment(a, deps));
}

module.exports = {
  DEFAULT_MAX_INLINE_BYTES,
  DEFAULT_MAX_SPILL_BYTES,
  decodeDataUri,
  defaultDeps,
  spillInlineAttachment,
  spillInlineAttachments,
};
