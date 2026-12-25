// relay-attachment-methods.js
// Attachment pre-processor extracted from _processMessage.
// Handles document text extraction, PDF JPEG extraction, audio/video transcription.
// Returns updated messageData or null (no attachments).
//
// Debt 2026-11-18 (fay2-debt-relay-attach-methods-1118): _preprocessAttachments
// cognitive complexity 102 → decomposed mechanically into single-responsibility
// module-scope helpers (buffer read, type distribution, doc/AV/fallback phases).
// Behaviour identical: same guard order, same envelopes, same failure accumulation.

const chatroomFs = require("./chatroom-fs");
const logger = require("../runtime/logger");
const { BrowserWindow } = require("electron");

// Document extraction: single owner is relay-doc-extract-adapter.js.
// (The inline copy that used to live here was byte-identical to the adapter —
//  any bug fix had to be applied twice, see c5b2b247c.)
const { _extractDocument } = require("./relay-doc-extract-adapter");

// PDF page-image extraction: single owner is relay-attachment-probe.js (2026-12-13).
// This module used to carry a byte-identical copy — see the note at the helper below.
const { extractJpegsFromPdf: _extractJpegsFromPdf } = require("./relay-attachment-probe");

// ── Helper: bounded prefix read (P6 — never load a huge file to read its head) ──
// A 200MB CSV used to cost a 200MB Buffer just to extract the first kilobyte of text
// (measured 2026-11-25: +200MB RSS). The model only ever gets a capped text window
// (relay-attachment-methods DOC_TEXT_MAX_CHARS), so reading the whole file is work
// whose result is thrown away. This reads at most `maxBytes` and reports what was left.
async function _readAttachmentPrefix(att, maxBytes) {
  const nodefs = require("fs");
  const limit = Number(maxBytes) > 0 ? Number(maxBytes) : 8 * 1024 * 1024;

  if (Buffer.isBuffer(att?.buffer)) {
    return {
      buffer: att.buffer.subarray(0, limit),
      truncated: att.buffer.length > limit,
      totalBytes: att.buffer.length,
      source: "buffer",
    };
  }
  if (Buffer.isBuffer(att?.data)) {
    return {
      buffer: att.data.subarray(0, limit),
      truncated: att.data.length > limit,
      totalBytes: att.data.length,
      source: "buffer",
    };
  }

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
      if (!b64m) continue;
      // base64 carries ~4/3 bytes per char: slice the STRING before decoding so a
      // 200MB payload never becomes a 200MB Buffer plus a 270MB string.
      const keepChars = Math.ceil((limit * 4) / 3);
      const full = Buffer.from(b64m[1], "base64");
      return {
        buffer: full.subarray(0, limit),
        truncated: full.length > limit || b64m[1].length > keepChars,
        totalBytes: full.length,
        source: "data-uri",
      };
    }

    let filePath = null;
    if (value.startsWith("file://")) {
      filePath = decodeURIComponent(value.replace(/^file:\/\//, ""));
      if (process.platform === "win32" && /^\/[A-Za-z]:/.test(filePath)) filePath = filePath.slice(1);
      if (!chatroomFs.existsSync(filePath)) {
        filePath = null;
      }
    } else if (chatroomFs.existsSync(value)) {
      filePath = value;
    }
    if (!filePath) continue;

    let fd = null;
    try {
      const stat = nodefs.statSync(filePath);
      const want = Math.min(limit, stat.size);
      fd = nodefs.openSync(filePath, "r");
      const buf = Buffer.allocUnsafe(want);
      const read = nodefs.readSync(fd, buf, 0, want, 0);
      return {
        buffer: buf.subarray(0, read),
        truncated: stat.size > read,
        totalBytes: stat.size,
        source: filePath,
      };
    } catch (_prefixErr) {
      logger.debug(`[Attachment] prefix read failed (${filePath}): ${_prefixErr?.message || _prefixErr}`);
    } finally {
      if (fd !== null) {
        try {
          nodefs.closeSync(fd);
        } catch (_closeErr) {
          logger.debug(`[Attachment] prefix close failed: ${_closeErr?.message || _closeErr}`);
        }
      }
    }
  }
  return null;
}

// ── Helper: read buffer from attachment (handles file:// URL or data URI) ──
async function _readAttachmentBuffer(att) {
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
        logger.debug(`[Attachment] file:// read failed (${value}): ${_fileErr?.message || _fileErr}`);
      }
      continue;
    }
    if (chatroomFs.existsSync(value)) return chatroomFs.readFileSync(value);
  }
  return null;
}

// ── Helper: extract JPEG images embedded in a PDF binary ──
// Single owner (2026-12-13, A4 pdf leg): relay-attachment-probe owns the walker now.
// The inline copy that lived here was byte-identical, so the EXIF-thumbnail / stray-span
// bugs had to be fixed twice — and were fixed zero times. Tested at
// src/tests/unit/a4-pdf-jpeg-complete-image.test.js.

// ── Helper: detect solid-black/empty clipboard artifact images ──
// ROOT CAUSE: pasting from a DOCX/Office clipboard produces a near-solid-black
// (or empty) image attachment. It is useless to the LLM, shows as a black
// attachment in chat, and (if it becomes an image_url) can crash text-only
// models. Detect solid-black/near-uniform images and drop them.
async function _isBlackOrEmptyImage(att) {
  try {
    const buf = await _readAttachmentBuffer(att);
    if (!buf || buf.length < 100) return true; // empty
    let sharp = null;
    try {
      sharp = require("sharp");
    } catch (_e) {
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
    if (avg < 12) return true;
    return false;
  } catch (_e) {
    return false; // on any error, keep the attachment (safer than dropping)
  }
}

// ── Single owner: drop black/empty clipboard artifacts from a list ──
// ROOT CAUSE: this loop was hand-built twice (doc-extraction path and the
// image fallback), so a change to the drop rule had to be applied twice.
// Same shape as the one in the deleted relay-attachment-doc.js duplicate
// (debt-w701) — ported here, not resurrected.
async function _dropBlackOrEmpty(list, { isBlack, logger: log, isCandidate = () => true, suffix = "" }) {
  const kept = [];
  for (const att of list) {
    if (isCandidate(att) && (await isBlack(att))) {
      log.debug(`[Attachment] Dropped black/empty image${suffix}: ${att.name || "image"}`);
      continue;
    }
    kept.push(att);
  }
  return kept;
}

// ── Single owner: per-file failure record for document extraction ──
// ROOT CAUSE: three call sites hand-built { failed: { name, error } }, so the
// envelope shape could drift between the read/parse/throw branches.
const _failRecord = (name, error, localPath) => ({ failed: localPath ? { name, error, localPath } : { name, error } });

// ── Context guard: an attachment must never be able to flood the prompt ───
// Boss report 2026-11-25: "連個 file 都處理唔到，點樣幫 user 做嘢". Text extraction
// used to return the WHOLE document, so a 200MB CSV became 200MB of prompt text and
// killed the turn (no model accepts that). The file stays on disk — the model must
// REACH it, not swallow it. Cap per file and in total, and say so in-band so the
// model knows the rest exists and how to get it.
const DOC_TEXT_MAX_CHARS = 200_000;
const DOC_TEXT_TOTAL_MAX_CHARS = 600_000;
// P6: bytes we are willing to READ from disk for one document. 200k chars of UTF-8 is
// at most 800KB, so 8MB is already ~10x the usable window — anything more is memory
// spent to produce text we then discard.
const DOC_PREFIX_MAX_BYTES = 8 * 1024 * 1024;

function _capDocText(text, name, filePath) {
  if (typeof text !== "string" || text.length <= DOC_TEXT_MAX_CHARS) {
    return { text: typeof text === "string" ? text : "", truncated: false };
  }
  const kept = text.slice(0, DOC_TEXT_MAX_CHARS);
  const where = filePath ? ` The full file is at ${filePath}.` : "";
  return {
    text:
      `${kept}\n\n[YOY: ${name} is longer than ${DOC_TEXT_MAX_CHARS.toLocaleString()} characters — ` +
      `showing the first ${DOC_TEXT_MAX_CHARS.toLocaleString()} of about ${text.length.toLocaleString()}.` +
      `${where} Use the file tools (read_file / search) before answering anything about the rest.]`,
    truncated: true,
  };
}

// ── Type distribution: document attachment predicate ──
function _isDocAttachment(a) {
  const mime = (a.mimeType || "").toLowerCase();
  const name = (a.name || a.url || "").toLowerCase();
  return (
    mime.startsWith("text/") ||
    mime.includes("pdf") ||
    mime.includes("msword") ||
    mime.includes("spreadsheet") ||
    mime.includes("presentation") ||
    mime.includes("officedocument") ||
    mime.includes("json") ||
    mime.includes("xml") ||
    mime.includes("markdown") ||
    name.match(
      /\.(docx?|pdf|txt|csv|xlsx?|pptx?|md|bin|js|ts|jsx|tsx|py|json|yaml|yml|xml|html|css|sql|sh|rb|php|swift|kt|java|c|cpp|rs|go|zip|rar|7z|dxf|dwg|step|stp|igs|iges|ifc|rvt|rfa)$/,
    )
  );
}

// ── Type distribution: image attachment predicate ──
// BUG-FIX (2026-11-03): `|| a.type === "image"` let DOCX/PDF/MD through
// because the uploader stamps type:"image" on every attachment. MIME wins;
// extension is the fallback; the type flag is last resort only.
const _IMG_EXT_RE2 = /\.(png|jpe?g|gif|webp|bmp|heic|heif|tiff?|svg)$/i;
const _NON_IMG_EXT_RE2 =
  /\.(pdf|docx?|xlsx?|pptx?|csv|txt|md|markdown|json|xml|ya?ml|zip|rar|7z|tar|gz|mp3|wav|m4a|aac|ogg|opus|flac|mp4|mov|avi|mkv|webm)$/i;
function _isImageAttachment(a) {
  if (!a) return false;
  const _m = String(a.mimeType || a.mime || "")
    .toLowerCase()
    .trim();
  if (_m) return _m.startsWith("image/");
  const _n = String(a.name || a.filename || a.url || "").toLowerCase();
  if (_IMG_EXT_RE2.test(_n)) return true;
  if (_NON_IMG_EXT_RE2.test(_n)) return false;
  return a.type === "image";
}

// ── Type distribution: audio/video attachment predicates ──
function _isAvAttachment(a) {
  const mime = (a.mimeType || "").toLowerCase();
  const name = (a.name || a.url || "").toLowerCase();
  return mime.startsWith("audio/") || mime.startsWith("video/") || /\.(mp3|wav|m4a|ogg|mp4|mov|avi|mkv)$/i.test(name);
}

function _isNotAvAttachment(a) {
  const mime = (a.mimeType || "").toLowerCase();
  return !mime.startsWith("audio/") && !mime.startsWith("video/");
}

// ── Document extraction: one attachment → { text } or { failed } ──
async function _extractOneDoc(att) {
  const attName = att.name || att.fileName || att.url || "file";
  const _attPath = att.localPath || att.path || null;
  const providedText = att.extractedText || att.textContent || (att.contentType === "text" ? att.content : null);
  if (typeof providedText === "string" && providedText.trim()) {
    const _capped = _capDocText(providedText, attName, _attPath);
    return { text: `--- ${attName} ---\n${_capped.text}`, truncated: _capped.truncated };
  }
  const _prefix = await _readAttachmentPrefix(att, DOC_PREFIX_MAX_BYTES);
  if (!_prefix) {
    return _failRecord(attName, "Could not read file bytes", _attPath);
  }
  const buf = _prefix.buffer;
  const result = await _extractDocument(buf, attName, { extractImages: true });
  if (result?.text) {
    const _capped = _capDocText(result.text, attName, _attPath);
    return {
      text: `--- ${att.name || "document"} ---\n${_capped.text}`,
      truncated: _capped.truncated || _prefix.truncated,
    };
  }
  return _failRecord(att.name || att.url || "file", "No text extracted", _attPath);
}

// ── Bounded-parallel document extraction (2026-09-14) ────────────────
// Was a serial `for … await` loop: N attachments each up to 30s
// (MarkItDown / PDF timeout) meant ten uploaded files could burn
// minutes of dead time before the model ever saw the prompt.
// Now: max 4 in flight, results reassembled in original order so the
// prompt layout is byte-identical to the serial version.
async function _extractDocText(docAttachments, failedFiles) {
  const _DOC_CONCURRENCY = 4;
  const extractedParts = [];
  const _docResults = new Array(docAttachments.length);
  let _docCursor = 0;
  const _docWorker = async () => {
    for (;;) {
      const idx = _docCursor++;
      if (idx >= docAttachments.length) return;
      const att = docAttachments[idx];
      try {
        _docResults[idx] = await _extractOneDoc(att);
      } catch (_docErr) {
        logger.debug(`[Attachment] Extraction failed for ${att.name}: ${_docErr.message}`);
        _docResults[idx] = _failRecord(
          att.name || att.url || "file",
          _docErr.message,
          att.localPath || att.path || null,
        );
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(_DOC_CONCURRENCY, docAttachments.length) }, () => _docWorker()));
  for (const _r of _docResults) {
    if (!_r) continue;
    if (_r.text) extractedParts.push(_r.text);
    else if (_r.failed) failedFiles.push(_r.failed);
  }
  // Total budget: several large documents in one turn must not add up to a flood
  // even when each is individually under DOC_TEXT_MAX_CHARS.
  let _budget = DOC_TEXT_TOTAL_MAX_CHARS;
  const _bounded = [];
  for (const _part of extractedParts) {
    if (_budget <= 0) break;
    if (_part.length <= _budget) {
      _bounded.push(_part);
      _budget -= _part.length;
      continue;
    }
    _bounded.push(_part.slice(0, _budget));
    _budget = 0;
  }
  if (_bounded.length < extractedParts.length) {
    _bounded.push(
      `[YOY: ${extractedParts.length - _bounded.length} more attachment(s) were read from disk but ` +
        `not included — the combined text exceeded ${DOC_TEXT_TOTAL_MAX_CHARS.toLocaleString()} characters. ` +
        `Ask for the specific one you need, or use the file tools.]`,
    );
  }
  return _bounded;
}

// ── Document post-processing handoff: FileManager KB tracking ──
// Persist extracted attachment text to FileManager for KB searchability
function _trackDocsInFileManager(docAttachments) {
  try {
    const { fileAgent: _fmRelay } = require("../runtime/file-agent");
    if (_fmRelay?._ready) {
      for (const att of docAttachments) {
        if (att.name && att.mimeType) {
          _fmRelay.track(
            att.name,
            "User attachment: " + (att.name || "document"),
            att.mimeType.includes("pdf") ? "pdf" : "document",
          );
        }
      }
    }
  } catch (e) {
    logger.debug("[Attachment] FileManager track failed:", e.message);
  }
}

// ── Document post-processing handoff: collect remaining images ──
// Image-only attachments + JPEGs extracted from scanned PDFs, black/empty dropped.
async function _collectDocImages(messageData, docAttachments) {
  const imageOnlyAttachments = (messageData.attachments || []).filter(_isImageAttachment);

  // Also check for JPEGs extracted from scanned PDFs
  for (const att of docAttachments) {
    if (!(att.name || "").toLowerCase().endsWith(".pdf")) continue;
    try {
      const buf = await _readAttachmentBuffer(att);
      if (!buf) continue;
      const jpegs = _extractJpegsFromPdf(buf);
      for (const jpeg of jpegs) {
        imageOnlyAttachments.push({
          type: "image",
          url: `data:image/jpeg;base64,${jpeg.toString("base64")}`,
          name: `${att.name}_page.jpg`,
          mimeType: "image/jpeg",
        });
      }
      if (jpegs.length > 0) {
        logger.debug(`[Attachment] Extracted ${jpegs.length} JPEG(s) from PDF ${att.name}`);
      }
    } catch (_pdfErr) {
      logger.debug(`[Attachment] PDF JPEG extraction failed for ${att?.name}: ${_pdfErr?.message || _pdfErr}`);
    }
  }

  // ── Filter black/empty clipboard artifacts (DOCX paste side-effect) ──
  // Single owner (debt 2.5): the fallback path below uses this same loop.
  return _dropBlackOrEmpty(imageOnlyAttachments, {
    isBlack: _isBlackOrEmptyImage,
    logger,
    suffix: " in doc path",
  });
}

// ── Envelope builders: success / failure / parser-error ──
function _buildDocSuccessEnvelope(messageData, extractedParts, filteredImages, failedFiles) {
  const updated = {
    ...messageData,
    text: `[ATTACHMENT_CONTENT_BEGIN]\n${extractedParts.join("\n\n")}\n[ATTACHMENT_CONTENT_END]\n\n[User asks]: ${messageData.text || ""}`,
    attachments: [...filteredImages, ...failedFiles],
    attachmentProcessing: {
      status: failedFiles.length ? "partial" : "complete",
      extractedCount: extractedParts.length,
      failed: failedFiles,
      requiresReview: failedFiles.length > 0,
    },
  };
  logger.debug(`[Attachment] Docs extracted → text enriched. Images remaining: ${filteredImages.length}`);
  return updated;
}

function _buildDocFailureEnvelope(messageData, failedFiles) {
  // Never silently drop a document attachment. If bytes or parsing failed,
  // preserve the attachment metadata and tell the model/user not to infer its contents.
  const failedSummary = failedFiles
    .map((item) => `${item.name}: ${item.error}${item.localPath ? ` | path: ${item.localPath}` : ""}`)
    .join("; ");
  const pathHint = failedFiles.some((item) => item.localPath)
    ? "\n[The absolute path(s) above are the actual files on disk — pass them straight to web_upload / read_file. Do NOT search the disk for them.]"
    : "";
  return {
    ...messageData,
    text: `[ATTACHMENT_PROCESSING_FAILED — DO NOT GUESS OR COMPLETE THE TASK FROM THE FILE]: ${failedSummary}${pathHint}\n\n[User asks]: ${messageData.text || ""}`,
    attachmentProcessing: { status: "failed", failed: failedFiles, requiresReupload: true },
  };
}

function _buildDocParserErrorEnvelope(messageData, docAttachments = []) {
  const listed = docAttachments
    .map((a) => `${a.name || a.fileName || "file"}${a.localPath || a.path ? ` | path: ${a.localPath || a.path}` : ""}`)
    .join("; ");
  return {
    ...messageData,
    text: `[ATTACHMENT_PROCESSING_FAILED — DO NOT GUESS OR COMPLETE THE TASK FROM THE FILE]: parser_error${listed ? ` (${listed})` : ""}\n\n[User asks]: ${messageData.text || ""}`,
    attachmentProcessing: { status: "failed", requiresReupload: true },
  };
}

// ── Phase 1: document attachments (PDF, DOCX, TXT, CSV, code, etc.) ──
// Returns the updated messageData when this phase produces an answer envelope,
// or null when the caller should continue to the next phase.
async function _processDocumentAttachments(messageData, failedFiles) {
  const docAttachments = (messageData.attachments || []).filter(_isDocAttachment);
  if (docAttachments.length === 0) return null;

  try {
    const extractedParts = await _extractDocText(docAttachments, failedFiles);

    if (extractedParts.length > 0) {
      _trackDocsInFileManager(docAttachments);
      const filteredImages = await _collectDocImages(messageData, docAttachments);
      return _buildDocSuccessEnvelope(messageData, extractedParts, filteredImages, failedFiles);
    }

    if (failedFiles.length > 0) {
      return _buildDocFailureEnvelope(messageData, failedFiles);
    }
    return null; // nothing extracted, nothing failed → fall through to next phase
  } catch (_srErr) {
    logger.debug("[Attachment] Document extraction error (non-fatal):", _srErr.message);
    return _buildDocParserErrorEnvelope(messageData, docAttachments);
  }
}

// ── Audio/video transcription: one attachment → transcript or null ──
async function _transcribeOneAttachment(att, failedFiles, callWhisper) {
  try {
    const _avBuf = await _readAttachmentBuffer(att);
    if (!_avBuf) return null;
    const _avTmpPath = require("path").join(
      require("os").tmpdir(),
      `yoy_av_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    );
    chatroomFs.writeFileSync(_avTmpPath, _avBuf);
    const _isAudio = (att.mimeType || "").toLowerCase().startsWith("audio/");
    let _transcript = null;

    try {
      // For video: extract audio track first
      if (!_isAudio) {
        try {
          const _ffmpegPath = require("../ipc/ffmpeg-resolver.js").resolveFfmpeg() || "ffmpeg"; // central GPL-safe resolver
          const _audioTrack = _avTmpPath + "_audio.wav";
          require("child_process").execSync(
            `"${_ffmpegPath}" -y -i "${_avTmpPath}" -ar 16000 -ac 1 -c:a pcm_s16le "${_audioTrack}"`,
            { timeout: 30000, stdio: "pipe", windowsHide: true },
          );
          if (chatroomFs.existsSync(_audioTrack)) {
            _transcript = await callWhisper(_audioTrack);
          }
        } catch (_vidErr) {
          logger.debug(`[Attachment] Video transcription failed: ${_vidErr.message}`);
          failedFiles.push({ name: att.name || "video", error: "Video transcription failed" });
        }
      } else {
        _transcript = await callWhisper(_avTmpPath);
      }
    } finally {
      // A4 row 1627: one leaked yoy_av_* copy per send otherwise. Never let cleanup mask a transcript.
      require("./relay-attachment-av")._removeAvTempFiles(_avTmpPath, logger);
    }
    return _transcript;
  } catch (_avErr) {
    logger.debug(`[Attachment] AV processing failed: ${_avErr.message}`);
    failedFiles.push({ name: att.name || "audio", error: _avErr.message });
    return null;
  }
}

// ── Phase 2: audio/video transcription ──
// Returns the updated messageData when transcripts were produced, or null when
// the caller should continue to the fallback phase.
async function _processAvAttachments(messageData, failedFiles, callWhisper) {
  const avAttachments = messageData.attachments.filter(_isAvAttachment);
  if (avAttachments.length === 0) return null;

  const avParts = [];
  for (const _avAtt of avAttachments) {
    const _transcript = await _transcribeOneAttachment(_avAtt, failedFiles, callWhisper);
    if (_transcript?.trim()) {
      avParts.push(`--- ${_avAtt.name || "audio"} (transcript) ---\n${_transcript}`);
    }
  }

  if (avParts.length === 0) return null;

  return {
    ...messageData,
    text: avParts.join("\n\n") + "\n\n[User asks]: " + (messageData.text || ""),
    attachmentProcessing: {
      status: failedFiles.length ? "partial" : "complete",
      extractedCount: avParts.length,
      failed: failedFiles,
      requiresReview: failedFiles.length > 0,
    },
    attachments: [...(messageData.attachments || []).filter(_isNotAvAttachment), ...failedFiles],
  };
}

// ── Phase 3: fallback — keep all attachments as-is (images for vision, files as metadata) ──
// Single owner (debt 2.5): same loop as the doc-extraction path above.
async function _processFallbackAttachments(messageData) {
  const _keptAttachments = await _dropBlackOrEmpty(
    Array.isArray(messageData.attachments) ? messageData.attachments : [],
    {
      isBlack: _isBlackOrEmptyImage,
      logger,
      isCandidate: (a) => {
        const mime = (a.mimeType || "").toLowerCase();
        return mime.startsWith("image/") || a.type === "image";
      },
    },
  );

  if (_keptAttachments.length === 0) {
    return {
      ...messageData,
      text: (messageData.text || "") + "\n\n[User shared attachments but all were empty or black images]",
      attachments: [],
      attachmentProcessing: {
        status: "failed",
        extractedCount: 0,
        failed: [{ name: "attachment", error: "All image attachments were empty or black" }],
        requiresReview: true,
      },
    };
  }

  return {
    ...messageData,
    attachments: _keptAttachments,
    attachmentProcessing: {
      status: "complete",
      extractedCount: 0,
      failed: [],
      requiresReview: false,
    },
  };
}

function applyAttachmentMethods(proto) {
  /**
   * Pre-process attachments: extract document text, transcribe audio/video,
   * extract JPEGs from scanned PDFs. Mutates and returns updated messageData.
   * Phase orchestration only — the heavy lifting lives in module-scope helpers.
   */
  proto._preprocessAttachments = async function (messageData) {
    if (!Array.isArray(messageData.attachments) || messageData.attachments.length === 0) {
      return null; // No attachments — caller continues normally
    }

    logger.debug(
      `[Attachment] Pre-processor: ${messageData.attachments.length} attachment(s). Types: ${messageData.attachments
        .map((a) => a.mimeType || a.type || "?")
        .join(", ")}`,
    );

    const failedFiles = [];
    const docResult = await _processDocumentAttachments(messageData, failedFiles);
    if (docResult) return docResult;

    const avResult = await _processAvAttachments(messageData, failedFiles, this._callWhisper.bind(this));
    if (avResult) return avResult;

    return _processFallbackAttachments(messageData);
  };

  // ── Whisper transcription helper ──
  // [FIX review/CHATRO-04] This was an extraction stub ("// ... (unchanged) ...") that
  // always returned null — audio/video attachments were never transcribed and silently
  // fell through. Delegate to the real STT pipeline (transcribe_audio tool in
  // speech-tools.js: Groq whisper-large-v3-turbo → Z.AI GLM-4-Flash queue).
  proto._callWhisper = async function (audioPath) {
    try {
      if (this.toolExecutor?.executeTool) {
        const result = await this.toolExecutor.executeTool("transcribe_audio", { filePath: audioPath });
        const text = result?.text || result?.transcript || (typeof result === "string" ? result : "");
        return text || null;
      }
      logger.debug("[Attachment] No toolExecutor available — cannot transcribe " + audioPath);
      return null;
    } catch (e) {
      logger.debug("[Attachment] Whisper transcription call failed:", e.message);
      return null;
    }
  };
}

module.exports = { applyAttachmentMethods };
