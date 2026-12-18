const boundary = require("../runtime/util/boundary-fs.js");
const zlib = require("zlib");
const path = require("path");
const { unzipSync, strFromU8 } = require("fflate");

// ── single owner for intentional swallows (debt beat 2026-11-14T12:20) ────────
// Debt: this file carried 3 AST-empty catch sinks plus a hand-copied inline
// debug log at the document-decode site — every swallow left zero trail, so
// "why was MarkItDown enrichment skipped?" was undiagnosable from logs.
// Mechanical transform: ONE bounded, debug-gated trail replaces 3 empty bodies
// and 1 copy-paste logger. Contract unchanged: still swallows, never rethrows,
// never early-returns, all fallbacks preserved. Only observability is centralised.
function _noteSwallowed(site, err) {
  if (!global.YOY_DEBUG) return;
  const msg = err && err.message ? err.message : String(err);
  console.warn("[document-extractor] swallowed " + site + ": " + String(msg).slice(0, 120));
}

// MarkItDown normaliser — optional, graceful fallback if unavailable
let _mdNormalise = null;
try {
  ({ normalise: _mdNormalise } = require("../runtime/file-agent/markitdown-normaliser"));
} catch (_) {
  /* markitdown normaliser not available */
  _noteSwallowed("markitdown-normaliser-require", _);
}

// [LaneB 2026-11-09 b24] §5 — a spreadsheet-extractor crash was converted to
// "" and reported as status:"empty" — a broken file masqueraded as a
// content-free file. Counter + warn-once; fail-open unchanged (still returns
// empty, never throws).
let spreadsheetExtractFailures = 0;
let _spreadsheetWarned = false;

function __getLaneBDocExtractCountersForTest() {
  return { spreadsheetExtractFailures };
}

function normalizeWhitespace(text) {
  return String(text || "")
    .replace(/\r/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[\t\f\v ]{2,}/g, " ")
    .replace(/ *\n */g, "\n")
    .trim();
}

function decodePdfTextLiteral(literal) {
  if (!literal) return "";
  let value = String(literal);
  value = value
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\n")
    .replace(/\\t/g, "\t")
    .replace(/\\b/g, "")
    .replace(/\\f/g, "")
    .replace(/\\\(/g, "(")
    .replace(/\\\)/g, ")")
    .replace(/\\\\/g, "\\");
  value = value.replace(/\\(\d{3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)));
  return value;
}

function extractPdfTextFromBuffer(buffer) {
  const textChunks = [];
  const seen = new Set();

  function harvestText(raw) {
    const text = String(raw || "");
    const regex = /\((?:\\.|[^\\)])*\)\s*Tj|\[(?:[\s\S]*?)\]\s*TJ/g;
    const matches = text.match(regex) || [];
    for (const match of matches) {
      const literalRegex = /\((?:\\.|[^\\)])*\)/g;
      const literals = match.match(literalRegex) || [];
      const combined = literals
        .map((part) => part.slice(1, -1))
        .map(decodePdfTextLiteral)
        .join(" ")
        .trim();
      if (combined && !seen.has(combined)) {
        seen.add(combined);
        textChunks.push(combined);
      }
    }
  }

  const raw = buffer.toString("latin1");
  harvestText(raw);

  const streamRegex = /stream\r?\n([\s\S]*?)endstream/g;
  let match;
  // biome-ignore lint/suspicious/noAssignInExpressions: standard regex iteration idiom
  while ((match = streamRegex.exec(raw))) {
    const streamContent = match[1];
    const candidate = Buffer.from(streamContent, "latin1");
    for (const source of [candidate, candidate.subarray(0, Math.max(0, candidate.length - 1))]) {
      if (!source.length) continue;
      try {
        const inflated = zlib.inflateSync(source);
        harvestText(inflated.toString("latin1"));
        break;
      } catch (_) {
        // non-deflate stream - bounded log, keep control-flow fallback (debt beat)
        console.warn("[document-extractor] deflate trial failed:", _ && _.message ? _.message : String(_));
      }
    }
  }

  return normalizeWhitespace(textChunks.join("\n"));
}

function decodeXmlEntities(text) {
  return String(text || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function detectPdfImageSignals(buffer) {
  const raw = buffer.toString("latin1");
  const imageObjectCount = (raw.match(/\/Subtype\s*\/Image/g) || []).length;
  const xObjectCount = (raw.match(/\/XObject/g) || []).length;
  const pageCount = (raw.match(/\/Type\s*\/Page\b/g) || []).length;
  return {
    imageObjectCount,
    xObjectCount,
    pageCount,
    likelyImageHeavy: imageObjectCount > 0 || xObjectCount > 2,
  };
}

function extractDocxTextFromBuffer(buffer) {
  let xml = "";

  try {
    const zipEntries = unzipSync(new Uint8Array(buffer));
    const documentXml = zipEntries["word/document.xml"];
    if (!documentXml) return "";
    xml = strFromU8(documentXml);
  } catch (_) {
    return "";
  }

  if (!xml?.includes("<w:document")) return "";

  const paragraphs = [];
  const paragraphRegex = /<w:p[\s\S]*?<\/w:p>/g;
  const pMatches = xml.match(paragraphRegex) || [];
  for (const p of pMatches) {
    const text = (p.match(/<w:t[^>]*>[\s\S]*?<\/w:t>/g) || [])
      .map((node) => node.replace(/^<w:t[^>]*>/, "").replace(/<\/w:t>$/, ""))
      .map(decodeXmlEntities)
      .join("")
      .trim();
    if (text) paragraphs.push(text);
  }

  return normalizeWhitespace(paragraphs.join("\n\n"));
}

function summariseDocumentText(text, maxChars = 60000) {
  const clean = normalizeWhitespace(text);
  if (!clean) return { text: "", truncated: false };
  if (clean.length <= maxChars) return { text: clean, truncated: false };
  return {
    text: clean.slice(0, maxChars) + "\n\n[YOY truncated extracted document text for prompt safety.]",
    truncated: true,
  };
}

// ── extraction dispatch (debt row 5.0, beat 2026-11-18T0606) ──────────────────
// extractDocumentAsset used to be ONE 175-line function holding five hand-grown
// predicate chains — the text branch alone carried 24 "||" terms — at cognitive
// complexity 74. The chains are now tables, and each branch has a single owner.
// Behaviour contract is unchanged: identical check order, identical
// status/kind/reason strings, identical fail-open and MarkItDown fallback paths.
// Adding a format is now a table entry, not another `||` on a ladder.
const _TEXT_EXTENSIONS = [".txt", ".csv", ".js", ".py", ".md", ".json", ".xml", ".html", ".htm", ".log", ".rtf"];
const _TEXT_MIMES = new Set([
  "text/plain",
  "text/csv",
  "text/markdown",
  "text/rtf",
  "text/html",
  "text/xml",
  "text/javascript",
  "text/x-python",
  "application/json",
  "application/xml",
]);

function _endsWithAny(name, suffixes) {
  return suffixes.some((suffix) => name.endsWith(suffix));
}

function _includesAny(haystack, needles) {
  return needles.some((needle) => haystack.includes(needle));
}

function _isPresentation(mimeType, name) {
  return _endsWithAny(name, [".pptx", ".ppt"]) || _includesAny(mimeType, ["presentationml", "powerpoint"]);
}

function _isEpub(mimeType, name) {
  return name.endsWith(".epub") || mimeType === "application/epub+zip";
}

// `.doc` that is not the zip-based `.docx`, and is declared as Word.
function _isLegacyWordDoc(mimeType, name) {
  return name.endsWith(".doc") && !name.endsWith(".docx") && mimeType.includes("msword");
}

// PPTX / PPT / EPUB / DOC (legacy) — no native JS extractor; MarkItDown only.
function _isOfficeContainer(mimeType, name) {
  return _isPresentation(mimeType, name) || _isEpub(mimeType, name) || _isLegacyWordDoc(mimeType, name);
}

function _officeKind(mimeType, name) {
  if (_isPresentation(mimeType, name)) return "presentation";
  if (_isEpub(mimeType, name)) return "epub";
  return "document";
}

// Check order is load-bearing: office containers win over the generic `.doc`
// branch, pdf before word, text before spreadsheet. Kept verbatim from the
// ladder this replaced.
function _classifyFormat(source) {
  const { assetType, mimeType, name } = source;
  if (_isOfficeContainer(mimeType, name)) return "office";
  if (assetType === "pdf" || mimeType === "application/pdf" || name.endsWith(".pdf")) return "pdf";
  if (_includesAny(mimeType, ["wordprocessingml", "msword"]) || _endsWithAny(name, [".docx", ".doc"])) {
    return "word";
  }
  if (_TEXT_MIMES.has(mimeType) || _endsWithAny(name, _TEXT_EXTENSIONS)) return "text";
  if (_includesAny(mimeType, ["spreadsheet", "excel"]) || _endsWithAny(name, [".xlsx", ".xls"])) return "sheet";
  return assetType === "document" ? "document-fallback" : "unknown";
}

function _resolveInlineDataUrl(asset) {
  // R1 fix (2026-11-24, row A6 files:followup-assets-flat-transport): normalized
  // non-image assets keep transport.url = null, so the ONLY surviving copy of an
  // inline payload is raw.url (or a caller-supplied dataUri). Without this the
  // extractor saw a dead localPath and reported "unavailable" while the base64
  // bytes were still in memory.
  const candidates = [
    asset?.transport?.url,
    asset?.transport?.dataUri,
    asset?.url,
    asset?.dataUri,
    asset?.raw?.url,
    asset?.raw?.dataUri,
  ];
  for (const candidate of candidates) {
    const value = String(candidate || "");
    if (value.startsWith("data:")) return value;
  }
  return null;
}

function _decodeInlineDataUrl(dataUrl, maxBytes = 12 * 1024 * 1024) {
  try {
    // [deep-audit w55] ReDoS: `((?:;[^,]*)*)` is a nested quantifier over a negated class, so a data URL with
    // no comma backtracks catastrophically (2,000 params > 20 s, measured). One `[^,]*` means the same thing
    // — parameters run to the first comma — in linear time.
    const match = String(dataUrl).match(/^data:([^;,]*)([^,]*),(.*)$/s);
    if (!match) return null;
    const meta = match[2] || "";
    const payload = match[3] || "";
    if (!payload) return null;
    const buffer = meta.includes(";base64")
      ? Buffer.from(payload, "base64")
      : Buffer.from(decodeURIComponent(payload), "utf-8");
    if (!buffer || buffer.length === 0) return null;
    if (buffer.length > maxBytes) return null;
    return buffer;
  } catch (_) {
    return null;
  }
}

function _resolveSource(asset, options) {
  const transport = asset.transport || {};
  return {
    localPath: transport.localPath || asset.localPath || asset.path || null,
    inlineDataUrl: _resolveInlineDataUrl(asset),
    assetType: String(asset.assetType || "").toLowerCase(),
    mimeType: String(asset.mimeType || "").toLowerCase(),
    name: String(asset.name || "").toLowerCase(),
    maxChars: Number(options.maxChars || 60000),
  };
}

function _unavailableResult(assetType) {
  return {
    status: "unavailable",
    kind: assetType,
    text: "",
    truncated: false,
    reason: "local-path-missing",
  };
}

function _emptyResult(kind, reason) {
  return { status: "empty", kind, text: "", truncated: false, reason };
}

// Branch outcome: either `{ result }` (return immediately) or `{ kind, text }`
// (fall through to the shared summarise step).
function _continueWith(kind, text) {
  return { kind, text };
}

function _isEffectivelyEmpty(text) {
  return !text || String(text).trim().length < 10;
}

// Fallback read for assetType:"document" — swallow, bounded debug trail,
// never rethrow (behaviour of the original inline try/catch, unchanged).
function _readAsText(buffer) {
  try {
    return normalizeWhitespace(buffer.toString("utf-8"));
  } catch (_) {
    if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    return "";
  }
}

function _noteSpreadsheetFailure(err) {
  // [LaneB 2026-11-09 b24] §5 — crash is not "empty": count + warn so an
  // extractor failure is never mistaken for a text-free file.
  spreadsheetExtractFailures += 1;
  if (_spreadsheetWarned) return;
  _spreadsheetWarned = true;
  console.warn(
    "[document-extractor] spreadsheet extraction failed (" +
      (err?.message || "unknown") +
      ") — reporting as empty (fail-open)",
  );
}

// One owner for the optional MarkItDown attempt. `minLength` reproduces the
// per-branch acceptance rules exactly (office accepts any non-empty markdown,
// pdf requires > 50 chars). Returns null on unavailable/failed/thin output so
// the caller's existing fallback runs — never throws, never rethrows.
async function _tryMarkitDown(source, { timeoutMs, minLength = 1, kind, site }) {
  if (!_mdNormalise) return null;
  try {
    const mdResult = await _mdNormalise(source.localPath, { timeoutMs, maxChars: source.maxChars });
    if (!mdResult.success || !mdResult.markdown) return null;
    if (mdResult.markdown.length < minLength) return null;
    const summary = summariseDocumentText(mdResult.markdown, source.maxChars);
    return {
      status: summary.text ? "ready" : "empty",
      kind,
      text: summary.text,
      truncated: summary.truncated,
      reason: "markitdown-extraction",
    };
  } catch (_mdErr) {
    _noteSwallowed(site, _mdErr);
    return null;
  }
}

async function _extractOfficeContainer(source) {
  const kind = _officeKind(source.mimeType, source.name);
  const markitdownResult = await _tryMarkitDown(source, {
    timeoutMs: 30_000,
    kind,
    site: "markitdown-office-unavailable",
  });
  if (markitdownResult) return { result: markitdownResult };
  // MarkItDown unavailable or failed — no fallback for these formats
  return { result: _emptyResult(kind, "markitdown-unavailable") };
}

// Custom regex extractor first, then pdf-parse (handles modern PDFs with
// compressed streams, CIDFont, ObjStm). A pdf-parse failure is logged and the
// (possibly empty) custom text is returned unchanged — fail-open preserved.
async function _pdfTextWithParseFallback(buffer) {
  const customText = extractPdfTextFromBuffer(buffer);
  if (!_isEffectivelyEmpty(customText)) return customText;
  try {
    const pdfParseLib = require("pdf-parse");
    const parsed = await pdfParseLib(buffer);
    if (parsed.text && parsed.text.trim().length > 10) return parsed.text;
  } catch (_pdfErr) {
    console.warn(
      "[document-extractor] pdf-parse fallback engaged:",
      _pdfErr && _pdfErr.message ? _pdfErr.message : String(_pdfErr),
    );
  }
  return customText;
}

async function _extractPdf(buffer, source) {
  // MarkItDown first — preserves headings and tables vs flat pdf-parse text.
  const markitdownResult = await _tryMarkitDown(source, {
    timeoutMs: 20_000,
    minLength: 51,
    kind: "pdf",
    site: "markitdown-pdf-unavailable",
  });
  if (markitdownResult) return { result: markitdownResult };

  const extractedText = await _pdfTextWithParseFallback(buffer);
  const signals = detectPdfImageSignals(buffer);
  // Scanned PDFs often yield only garbage whitespace — report image-heavy
  // rather than pretending the file is empty.
  if (_isEffectivelyEmpty(extractedText) && signals.likelyImageHeavy) {
    return {
      result: {
        status: "image-heavy",
        kind: "pdf",
        text: "",
        truncated: false,
        reason: "pdf-appears-image-based",
        imageObjectCount: signals.imageObjectCount,
        pageCount: signals.pageCount,
      },
    };
  }
  return _continueWith("pdf", extractedText);
}

// Delegates to the spreadsheet extractor (handles XLSX binary ZIP format).
// The downstream module owns its own {status, text, truncated, ...} contract,
// so its result is returned as-is; only a crash is handled here.
async function _extractSpreadsheet(source) {
  try {
    const { extractSpreadsheetAsset } = require("./spreadsheet-extractor");
    const result = extractSpreadsheetAsset({
      localPath: source.localPath,
      mimeType: source.mimeType,
      name: source.name,
    });
    return { result }; // already has {status, text, truncated, ...}
  } catch (_e) {
    _noteSpreadsheetFailure(_e);
    return _continueWith("spreadsheet", "");
  }
}

function _runExtraction(buffer, source) {
  const format = _classifyFormat(source);
  if (format === "office") return _extractOfficeContainer(source);
  if (format === "pdf") return _extractPdf(buffer, source);
  if (format === "word") return _continueWith("document", extractDocxTextFromBuffer(buffer));
  if (format === "text") return _continueWith("text", normalizeWhitespace(buffer.toString("utf-8")));
  if (format === "sheet") return _extractSpreadsheet(source);
  if (format === "document-fallback") return _continueWith("document", _readAsText(buffer));
  return _continueWith(source.assetType, "");
}

async function extractDocumentAsset(asset = {}, options = {}) {
  const source = _resolveSource(asset, options);

  // R1: prefer the on-disk copy, but fall back to the inline base64 payload when
  // the localPath is absent or has been swept (temp-file cleanup). Before this,
  // a live .json attachment whose tmp file was gone extracted to 0 chars while
  // the full bytes sat in memory, so the prompt carried only a dead read_file()
  // path — the passphrase was unreachable for the whole session.
  let buffer = null;
  let extractedFromInline = false;
  if (source.localPath && boundary.exists(source.localPath)) {
    try {
      buffer = boundary.read(source.localPath);
    } catch (error) {
      return {
        status: "error",
        kind: source.assetType,
        text: "",
        truncated: false,
        reason: error.message || "document-extraction-failed",
      };
    }
  } else if (source.inlineDataUrl) {
    buffer = _decodeInlineDataUrl(source.inlineDataUrl);
    extractedFromInline = !!buffer;
  }

  if (!buffer) {
    return _unavailableResult(source.assetType);
  }

  try {
    const outcome = await _runExtraction(buffer, source);
    if (outcome.result) return outcome.result;

    const summary = summariseDocumentText(outcome.text, source.maxChars);
    return {
      status: summary.text ? "ready" : "empty",
      kind: outcome.kind,
      text: summary.text,
      truncated: summary.truncated,
      reason: summary.text
        ? extractedFromInline
          ? "inline-data-extraction"
          : "local-extraction"
        : "no-extractable-text",
    };
  } catch (error) {
    return {
      status: "error",
      kind: source.assetType,
      text: "",
      truncated: false,
      reason: error.message || "document-extraction-failed",
    };
  }
}

module.exports = {
  extractDocumentAsset,
  // [deep-audit w55] exported so the linearity test can drive the parser directly
  _decodeInlineDataUrl,
  __getLaneBDocExtractCountersForTest,
  extractPdfTextFromBuffer,
  extractDocxTextFromBuffer,
};
