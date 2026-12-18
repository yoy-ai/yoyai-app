/**
 * FileAgent OfficeWorker
 * ─────────────────────────────────────────────────────────────────────────────
 * Handles: .docx (Word) + .xlsx (Excel) — Office Open XML formats.
 *
 * DOCX: Uses fflate (already in node_modules) to unzip + extract document.xml text.
 *       Zero new dependencies. Preserves paragraph structure.
 * XLSX: Uses xlsx (SheetJS, already in node_modules) to parse spreadsheet cells.
 *       Extracts up to 200 rows x 20 cols per sheet, max 3 sheets.
 *
 * Placed BEFORE markitdownWorker in WORKERS order so DOCX/XLSX are claimed here.
 * markitdownWorker still owns: .pptx, .ppt, .doc, .epub
 */

const path = require("path");
const boundary = require("../../util/boundary-fs");

const DOCX_EXTS = new Set(["docx", "odt", "fodt"]);
const XLSX_EXTS = new Set(["xlsx", "xls", "ods", "fods", "csv"]);

const MAX_DOCX_CHARS = 50000; // increased for legal docs — MarkItDown enrichment handles the real quality
const MAX_XLSX_ROWS = 200;
const MAX_XLSX_COLS = 20;
const MAX_XLSX_SHEETS = 3;
const MAX_XLSX_CHARS = 50000; // increased for spreadsheet data — MarkItDown enrichment handles structure

function supports(filePath) {
  const ext = path.extname(filePath).toLowerCase().replace(".", "");
  return DOCX_EXTS.has(ext) || XLSX_EXTS.has(ext);
}

/**
 * Decode XML entities in <w:t> runs. Word escapes &, <, > (e.g. "Smith &amp; Co"),
 * so without this the extracted text contains literal "&amp;" instead of "&".
 * &amp; is decoded last so "&amp;lt;" correctly becomes "&lt;", not "<".
 */
function decodeXmlEntities(s) {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (m0, hex) => {
      const cp = parseInt(hex, 16);
      return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m0;
    })
    .replace(/&#(\d+);/g, (m0, dec) => {
      const cp = parseInt(dec, 10);
      return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m0;
    })
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/**
 * Extract text from DOCX by unzipping with fflate and reading document.xml.
 * Splits on </w:p> boundaries, extracts <w:t> text within each paragraph.
 */
function extractDocx(filePath) {
  const fflate = require("fflate");
  const buf = boundary.read(filePath);
  const unzipped = fflate.unzipSync(new Uint8Array(buf));

  const docXmlKey = Object.keys(unzipped).find((k) => k === "word/document.xml");
  if (!docXmlKey) return "[DOCX: no document.xml found]";

  const xml = new TextDecoder().decode(unzipped[docXmlKey]);

  // Split on paragraph boundaries, extract <w:t> text within each
  const paragraphs = [];
  const parts = xml.split(/<\/w:p>/);
  for (const part of parts) {
    const texts = [];
    const tRegex = /<w:t[^>]*>(.*?)<\/w:t>/g;
    let m;
    while ((m = tRegex.exec(part)) !== null) {
      texts.push(decodeXmlEntities(m[1]));
    }
    if (texts.length > 0) {
      paragraphs.push(texts.join(""));
    }
  }

  let text = paragraphs.join("\n");
  if (text.length > MAX_DOCX_CHARS) {
    text = text.slice(0, MAX_DOCX_CHARS) + "\n...[truncated]";
  }
  return text;
}

/**
 * Extract text from XLSX using SheetJS.
 * Formats as: "Sheet: [name]\nHeader: col1 | col2 | col3\nData rows..."
 */
function extractXlsx(filePath) {
  const XLSX = require("xlsx");
  const workbook = XLSX.readFile(filePath, { type: "file", sheetRows: MAX_XLSX_ROWS });

  const parts = [];
  const sheetNames = workbook.SheetNames.slice(0, MAX_XLSX_SHEETS);

  for (const sheetName of sheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet?.["!ref"]) continue;

    const range = XLSX.utils.decode_range(sheet["!ref"]);
    const maxR = Math.min(range.e.r, MAX_XLSX_ROWS - 1);
    const maxC = Math.min(range.e.c, MAX_XLSX_COLS - 1);

    // Header row (row 0)
    const headers = [];
    for (let c = range.s.c; c <= maxC; c++) {
      const cell = sheet[XLSX.utils.encode_cell({ r: range.s.r, c })];
      headers.push(cell ? String(cell.v).trim() : "");
    }

    parts.push("Sheet: " + sheetName);
    if (headers.some((h) => h)) {
      parts.push(headers.join(" | "));
    }

    // Data rows (row 1+)
    for (let r = range.s.r + 1; r <= maxR; r++) {
      const row = [];
      for (let c = range.s.c; c <= maxC; c++) {
        const cell = sheet[XLSX.utils.encode_cell({ r, c })];
        row.push(cell ? String(cell.v).trim() : "");
      }
      if (row.some((v) => v)) {
        parts.push(row.join(" | "));
      }
    }
    parts.push("");
  }

  let text = parts.join("\n");
  if (text.length > MAX_XLSX_CHARS) {
    text = text.slice(0, MAX_XLSX_CHARS) + "\n...[truncated]";
  }
  return text;
}

async function extract(filePath, baseRecord) {
  const ext = path.extname(filePath).toLowerCase().replace(".", "");

  try {
    let rawText = "";
    let workerLabel = "document";

    if (DOCX_EXTS.has(ext)) {
      rawText = extractDocx(filePath);
      workerLabel = "docx";
    } else if (XLSX_EXTS.has(ext)) {
      rawText = extractXlsx(filePath);
      workerLabel = "xlsx";
    } else {
      return { ...baseRecord, error: "unsupported extension: ." + ext, status: "error" };
    }

    return {
      ...baseRecord,
      rawText,
      charCount: rawText.length,
      workerType: "office",
      documentKind: workerLabel,
    };
  } catch (e) {
    return { ...baseRecord, error: ext + " extract error: " + e.message, status: "error" };
  }
}

/**
 * Validate extraction result — reject files that produced garbage/empty text.
 * Called by ingestion-coordinator after extract() to catch edge cases.
 */
function validateExtracted(record) {
  if (!record.rawText || record.rawText.trim().length < 10) {
    return false;
  }
  // XLSX from non-spreadsheet files: SheetJS may produce "Sheet: Sheet1\n<garbage>"
  // Real spreadsheets have multiple data rows with structured content
  if (record.documentKind === "xlsx") {
    const lines = record.rawText.split("\n").filter((l) => l.trim().length > 0);
    // Garbage: only header + 1 line of raw text (no pipe separators = no real columns)
    if (lines.length <= 2) {
      const hasStructure = lines.some((l) => l.includes(" | "));
      if (!hasStructure) return false;
    }
  }
  return true;
}

module.exports = { supports, extract, validateExtracted };
