/**
 * PNG text-layer extractor — ledger row 217 (A4, read-verify-png)
 *
 * WHY: PNG is not a "pixels only" format. A PNG can carry a real, standards-defined
 * TEXT LAYER in ancillary chunks — tEXt, zTXt and iTXt. Tools embed titles, captions,
 * authorship, prompt text and OCR output there. Before this module the chat attachment
 * read path had NO way to reach those bytes: the image branch returned a hardcoded
 * "no text layer to extract" pointer, so any text actually inside the file was
 * unreachable and unverifiable.
 *
 * SCOPE: structural parsing only — no OCR, no vision, no model. Deterministic.
 * Dependency-light (fs + zlib) so it runs in plain node and in vitest.
 */
"use strict";

const fs = require("fs");

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const TEXT_CHUNK_TYPES = new Set(["tEXt", "zTXt", "iTXt"]);
const MAX_CHUNK_BYTES = 1024 * 1024; // refuse to inflate absurd chunks
const MAX_TEXT_CHARS = 60000;

const zlib = require("zlib");

function _readChunks(buf) {
  const chunks = [];
  let off = 8; // past signature
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    const dataStart = off + 8;
    const dataEnd = dataStart + len;
    if (len > MAX_CHUNK_BYTES || dataEnd > buf.length) break;
    chunks.push({ type, data: buf.subarray(dataStart, dataEnd) });
    off = dataEnd + 4; // skip CRC
    if (type === "IEND") break;
  }
  return chunks;
}

function _splitNul(data) {
  const i = data.indexOf(0);
  if (i < 0) return [data, null];
  return [data.subarray(0, i), data.subarray(i + 1)];
}

/** tEXt: keyword \0 latin1-text */
function _parseTEXt(data) {
  const [kw, rest] = _splitNul(data);
  if (!rest) return null;
  const text = rest.toString("latin1");
  if (!text) return null;
  return { chunk: "tEXt", keyword: kw.toString("latin1"), text };
}

/** zTXt: keyword \0 compressionMethod(1) compressedText */
function _parseZTXt(data) {
  const [kw, rest] = _splitNul(data);
  if (!rest || rest.length < 2) return null;
  const method = rest[0];
  if (method !== 0) return null; // only deflate is defined
  try {
    const text = zlib.inflateSync(rest.subarray(1)).toString("latin1");
    if (!text) return null;
    return { chunk: "zTXt", keyword: kw.toString("latin1"), text };
  } catch {
    return null;
  }
}

/** iTXt: keyword \0 compressionFlag(1) compressionMethod(1) langTag \0 translatedKw \0 utf8-text */
function _parseITXt(data) {
  const [kw, afterKw] = _splitNul(data);
  if (!afterKw || afterKw.length < 2) return null;
  const compressionFlag = afterKw[0];
  const method = afterKw[1];
  const [langTag, afterLang] = _splitNul(afterKw.subarray(2));
  if (!afterLang) return null;
  const [, afterTranslated] = _splitNul(afterLang);
  if (!afterTranslated) return null;
  let payload = afterTranslated;
  if (compressionFlag === 1) {
    if (method !== 0) return null;
    try {
      payload = zlib.inflateSync(payload);
    } catch {
      return null;
    }
  }
  const text = payload.toString("utf8");
  if (!text) return null;
  return { chunk: "iTXt", keyword: kw.toString("utf8"), language: langTag.toString("latin1"), text };
}

/**
 * Extract the text layer from a PNG file.
 *
 * @param {string} filePath absolute path to a .png
 * @returns {{ isPng: boolean, text: string, chunks: Array<{chunk:string,keyword:string}>, truncated: boolean }}
 *          Never throws — a non-PNG or unreadable file yields `{ isPng:false, text:"" }`.
 */
function extractPngText(filePath) {
  const empty = { isPng: false, text: "", chunks: [], truncated: false };
  let buf;
  try {
    buf = fs.readFileSync(filePath);
  } catch {
    return empty;
  }
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) return empty;

  const parsed = [];
  for (const { type, data } of _readChunks(buf)) {
    if (!TEXT_CHUNK_TYPES.has(type)) continue;
    let entry = null;
    if (type === "tEXt") entry = _parseTEXt(data);
    else if (type === "zTXt") entry = _parseZTXt(data);
    else if (type === "iTXt") entry = _parseITXt(data);
    if (entry && entry.text) parsed.push(entry);
  }

  if (parsed.length === 0) return { isPng: true, text: "", chunks: [], truncated: false };

  // Present as labelled lines so the consumer can tell keyword from payload.
  let text = parsed.map((p) => (p.keyword ? `${p.keyword}: ${p.text}` : p.text)).join("\n");

  let truncated = false;
  if (text.length > MAX_TEXT_CHARS) {
    text = text.slice(0, MAX_TEXT_CHARS);
    truncated = true;
  }

  return {
    isPng: true,
    text,
    chunks: parsed.map((p) => ({ chunk: p.chunk, keyword: p.keyword })),
    truncated,
  };
}

module.exports = { extractPngText, PNG_SIGNATURE, TEXT_CHUNK_TYPES };
