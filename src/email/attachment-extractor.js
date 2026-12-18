/**
 * Email attachment text extraction — mission m-mvf4iq6c P3.
 *
 * Extracts searchable text from email attachments so archive search can hit
 * attachment content (PDF / DOCX / XLSX / plain text / images via OCR).
 *
 * Design rules:
 *  - Fail-soft: every extractor returns { status, text?, error? }; NEVER throws
 *    to the caller (a bad attachment must not break a sync or a search).
 *  - Budgets: source-size cap and output-text cap protect memory/index size.
 *  - Lazy requires: pdf-parse / tesseract.js are heavy — only loaded on first
 *    use of that type (tesseract OCR is opt-in via opts.ocr).
 *  - Read-only: this module never writes, never touches the network.
 */

"use strict";

const BUDGET = {
  MAX_SOURCE_BYTES: 15 * 1024 * 1024, // skip extraction beyond 15MB sources
  MAX_TEXT_CHARS: 32 * 1024, // cap extracted text per attachment (index budget)
  OCR_MAX_SOURCE_BYTES: 8 * 1024 * 1024, // images are expensive — tighter cap
  OCR_DEFAULT_LANG: "eng",
};

/** Classify a filename/contentType into an extraction kind. */
function classifyAttachment(filename = "", contentType = "") {
  const name = String(filename).toLowerCase();
  const ct = String(contentType).toLowerCase();
  if (ct.includes("pdf") || name.endsWith(".pdf")) return "pdf";
  if (ct.includes("wordprocessingml") || name.endsWith(".docx") || ct.includes("msword") || name.endsWith(".doc"))
    return "docx";
  if (
    ct.includes("spreadsheetml") ||
    ct.includes("excel") ||
    name.endsWith(".xlsx") ||
    name.endsWith(".xls") ||
    name.endsWith(".csv")
  )
    return "xlsx";
  if (ct.startsWith("text/") || name.endsWith(".txt") || name.endsWith(".md") || name.endsWith(".csv")) return "text";
  if (ct.startsWith("image/") || /\.(png|jpe?g|gif|bmp|webp|tiff?)$/.test(name)) return "image";
  return "other";
}

function _clip(text) {
  const t = String(text || "");
  return t.length > BUDGET.MAX_TEXT_CHARS
    ? { text: t.slice(0, BUDGET.MAX_TEXT_CHARS), truncated: true, totalChars: t.length }
    : { text: t, truncated: false, totalChars: t.length };
}

/** PDF via pdf-parse (lazy — avoids its top-level test-file side effect). */
async function _extractPdf(buf) {
  const pdfParse = require("pdf-parse");
  const result = await pdfParse(buf);
  return _clip(result.text || "");
}

/** DOCX via jszip → word/document.xml (handles .doc passed as docx as best-effort zip). */
async function _extractDocx(buf) {
  const JSZip = require("jszip");
  const zip = await JSZip.loadAsync(buf);
  const docFile = zip.file("word/document.xml");
  if (!docFile) return { text: "", note: "no word/document.xml (legacy .doc?)" };
  const xml = await docFile.async("string");
  const text = xml
    .replace(/<w:p[ >]/g, "\n<w:p ")
    .replace(/<\/w:p>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return _clip(text);
}

/** XLSX via sheetjs → CSV per sheet. */
async function _extractXlsx(buf) {
  const XLSX = require("xlsx");
  const wb = XLSX.read(buf, { type: "buffer" });
  const parts = [];
  for (const name of wb.SheetNames.slice(0, 20)) {
    const csv = XLSX.utils.sheet_to_csv(wb.Sheets[name], { blankrows: false });
    if (csv && csv.trim()) parts.push(`# sheet: ${name}\n${csv}`);
  }
  return _clip(parts.join("\n\n"));
}

/** Image via tesseract.js OCR — opt-in (expensive), eng default. */
async function _extractImage(buf, opts = {}) {
  if (opts.ocr !== true) {
    return { status: "skipped", text: "", note: "ocr-not-enabled" };
  }
  const { createWorker } = require("tesseract.js");
  const worker = await createWorker(opts.ocrLang || BUDGET.OCR_DEFAULT_LANG);
  try {
    const { data } = await worker.recognize(buf);
    return _clip(data.text || "");
  } finally {
    try {
      await worker.terminate();
    } catch (_) {
      /* termination failure is non-fatal */
    }
  }
}

/**
 * Main entry — extract text from one attachment buffer.
 * @param {{filename?:string, contentType?:string, buffer?:Buffer, size?:number}} att
 * @param {{ocr?:boolean, ocrLang?:string}} [opts]
 * @returns {Promise<{status:'ok'|'skipped'|'error', kind:string, text:string, truncated?:boolean, totalChars?:number, note?:string, error?:string}>}
 */
async function extractAttachmentText(att, opts = {}) {
  const meta = {
    kind: classifyAttachment(att && att.filename, att && att.contentType),
  };
  try {
    if (!att || !att.buffer || !att.buffer.length) {
      return { ...meta, status: "skipped", text: "", note: "no-buffer" };
    }
    const maxBytes = meta.kind === "image" ? BUDGET.OCR_MAX_SOURCE_BYTES : BUDGET.MAX_SOURCE_BYTES;
    if (att.buffer.length > maxBytes || (att.size || 0) > maxBytes) {
      return { ...meta, status: "skipped", text: "", note: "over-size-budget" };
    }
    let out;
    switch (meta.kind) {
      case "pdf":
        out = await _extractPdf(att.buffer);
        break;
      case "docx":
        out = await _extractDocx(att.buffer);
        break;
      case "xlsx":
        out = await _extractXlsx(att.buffer);
        break;
      case "text":
        out = _clip(att.buffer.toString("utf8"));
        break;
      case "image":
        out = await _extractImage(att.buffer, opts);
        break;
      default:
        return { ...meta, status: "skipped", text: "", note: "unsupported-kind" };
    }
    return { ...meta, status: "ok", ...out };
  } catch (err) {
    // Fail-soft — never bubble extraction failures to sync/search callers.
    return {
      ...meta,
      status: "error",
      text: "",
      error: String((err && err.message) || err).slice(0, 300),
    };
  }
}

module.exports = {
  BUDGET,
  classifyAttachment,
  extractAttachmentText,
};
