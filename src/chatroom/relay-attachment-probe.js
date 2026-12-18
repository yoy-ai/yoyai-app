// relay-attachment-probe.js — AME C613 (Lane 1 chatroom). Attachment PROBE helpers hoisted out of
// _preprocessAttachments into one importable unit: both the document-extraction path and the fallback
// path use them. Zero-dependency surface — every helper takes inputs as explicit params (no closure over
// caller locals). Verbatim contract: bodies byte-identical to pre-cut blob
// 95a20b4c57ff04f4eb96700e2f943afc25f478a1; only the three signature lines (`const X = async (p) => {`
// -> `async function X(p) {`) and their closing `};` -> `}` differ, per fire-prompt v8.0 CUT RULES.

const chatroomFs = require("./chatroom-fs");
const logger = require("../runtime/logger");

// ── Helper: read buffer from attachment (handles file:// URL or data URI) ──
async function _readAttBuffer(att) {
  const nodefs2 = require("fs");
  if (Buffer.isBuffer(att?.buffer)) return att.buffer;
  if (Buffer.isBuffer(att?.data)) return att.data;
  const candidates = [
    att?.localPath,
    att?.originalPath,
    att?.filePath,
    att?.path,
    att?.url,
    att?.fileUrl,
    att?.dataUri,
    att?.base64,
    att?.data,
  ].filter((value) => typeof value === "string" && value.length > 0);
  for (const value of candidates) {
    if (value.startsWith("data:")) {
      const b64m = value.match(/^data:[^;]+;base64,(.+)$/s);
      if (b64m) return Buffer.from(b64m[1], "base64");
      const textm = value.match(/^data:[^,]+,(.*)$/s);
      if (textm) return Buffer.from(decodeURIComponent(textm[1]), "utf8");
      continue;
    }
    if (value.startsWith("file://")) {
      try {
        // [FIX review/CHATRO-04] Windows file URLs are file:///C:/... — stripping only "file://"
        // left "/C:/..." which existsSync() never resolves, so file:// attachments were
        // silently dropped on Windows. Strip the drive-letter slash on win32 only.
        let filePath = decodeURIComponent(value.replace(/^file:\/\//, ""));
        if (process.platform === "win32" && /^\/[A-Za-z]:/.test(filePath)) filePath = filePath.slice(1);
        if (chatroomFs.existsSync(filePath)) return chatroomFs.readFileSync(filePath);
      } catch (_fileErr) {
        // expected: unreadable file:// source is not an error — best-effort probe falls through to the next candidate
        logger.debug(`[Attachment] file:// read failed (${value}): ${_fileErr?.message || _fileErr}`);
      }
      continue;
    }
    if (chatroomFs.existsSync(value)) return chatroomFs.readFileSync(value);
  }
  return null;
}

// ── Helper: walk one JPEG and return the offset just past its TRUE end ──
// FIX 2026-12-13 (A4 pdf leg, debt row 22): the old extractor ended an image at the
// first FF D9 it met. EXIF/APP1 thumbnails are complete JPEGs (SOI…EOI) written by
// phones and scanners by default, so the first EOI in a scanned PDF belongs to a
// THUMBNAIL — the span was then either dropped as "too small" (the model never saw
// the page) or truncated mid-image. A stray FF D8 FF in a font/content stream plus a
// later FF D9 had the mirror problem: a >8KB byte salad shipped as image/jpeg.
// Segment lengths are authoritative, so skip APPn payloads by their declared length
// and skip entropy-coded scan data honouring FF00 byte-stuffing and RSTn markers.
// Returns -1 when the span is not a complete JPEG.
function _jpegEndOffset(buf, start) {
  if (start < 0 || start + 3 > buf.length) return -1;
  if (buf[start] !== 0xff || buf[start + 1] !== 0xd8) return -1;
  let i = start + 2;
  let sawSOS = false;
  while (i < buf.length - 1) {
    if (buf[i] !== 0xff) return -1; // marker expected at a segment boundary
    let marker = buf[i + 1];
    while (marker === 0xff && i + 1 < buf.length - 1) {
      i++;
      marker = buf[i + 1];
    } // fill bytes
    if (marker === 0xd8) return -1; // nested SOI — not a single image
    if (marker === 0xd9) return sawSOS ? i + 2 : -1; // EOI before any scan data is empty
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    } // standalone
    if (i + 4 > buf.length) return -1;
    const len = buf.readUInt16BE(i + 2);
    if (len < 2) return -1;
    i += 2 + len;
    if (i > buf.length) return -1;
    if (marker === 0xda) {
      sawSOS = true;
      // Entropy-coded data: FF 00 is a stuffed data byte, FF D0-D7 are restarts.
      while (i < buf.length - 1) {
        if (buf[i] !== 0xff) {
          i++;
          continue;
        }
        const nx = buf[i + 1];
        if (nx === 0x00) {
          i += 2;
          continue;
        }
        if (nx >= 0xd0 && nx <= 0xd7) {
          i += 2;
          continue;
        }
        if (nx === 0xff) {
          i++;
          continue;
        }
        if (nx === 0xd9) return i + 2;
        return -1; // unexpected marker inside scan data
      }
      return -1;
    }
  }
  return -1;
}

// ── Helper: extract JPEG images embedded in a PDF binary ──
// Single owner (2026-12-13): relay-attachment-methods requires THIS function; the
// byte-identical inline copy that used to live there is gone, so a fix can no longer
// land in one place and miss the other.
function _extractJpegsFromPdf(buf) {
  const images = [];
  if (!Buffer.isBuffer(buf) || buf.length < 4) return images;
  const MAX_IMAGES = 3;
  const MIN_BYTES = 8000;
  let i = 0;
  while (i < buf.length - 3 && images.length < MAX_IMAGES) {
    if (buf[i] === 0xff && buf[i + 1] === 0xd8 && buf[i + 2] === 0xff) {
      const end = _jpegEndOffset(buf, i);
      if (end > 0) {
        if (end - i > MIN_BYTES) images.push(buf.slice(i, end));
        i = end; // resume after this image, never inside it
        continue;
      }
    }
    i++;
  }
  return images;
}

// ── Helper: detect solid-black/empty clipboard artifact images ──
// ROOT CAUSE: pasting from a DOCX/Office clipboard produces a near-solid-black
// (or empty) image attachment. It is useless to the LLM, shows as a black
// attachment in chat, and (if it becomes an image_url) can crash text-only
// models. Detect solid-black/near-uniform images and drop them.
// HOISTED here so both doc-extraction Path A and the fallback path can use it.
async function _isBlackOrEmptyImage(att) {
  try {
    const buf = await _readAttBuffer(att);
    if (!buf || buf.length < 100) return true; // empty
    let sharp;
    try {
      sharp = require("sharp");
    } catch {
      return false;
    } // no lib — keep
    const meta = await sharp(buf).metadata();
    if (!meta?.width || !meta.height) return false;
    const small = await sharp(buf).resize(8, 8, { fit: "fill" }).raw().toBuffer({ resolveWithObject: true });
    const px = small.data;
    let sum = 0,
      n = 0;
    for (let i = 0; i < px.length; i += meta.channels || 3) {
      // use green channel as brightness proxy (also catches grayscale)
      sum += px[i + 1] || px[i];
      n++;
    }
    const avg = n > 0 ? sum / n : 0;
    // solid black / very dark uniform image (e.g. Office clipboard artifact)
    return avg < 12;
  } catch (_e) {
    return false; // on any error, keep the attachment (safer than dropping)
  }
}

module.exports = {
  readAttBuffer: _readAttBuffer,
  extractJpegsFromPdf: _extractJpegsFromPdf,
  isBlackOrEmptyImage: _isBlackOrEmptyImage,
};
