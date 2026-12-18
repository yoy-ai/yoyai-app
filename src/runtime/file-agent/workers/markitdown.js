/**
 * FileAgent MarkItDownWorker
 * ─────────────────────────────────────────────────────────────────────────────
 * Handles file types that have ZERO support in other workers:
 *   .pptx / .ppt  — PowerPoint presentations
 *   .doc          — Legacy Word documents (not DOCX — that goes to text.js)
 *   .epub         — eBooks
 *
 * Uses markitdown-normaliser (Python subprocess) to extract structured Markdown,
 * preserving slide titles, headings, bullet points, and tables.
 *
 * Graceful fallback: if markitdown is unavailable, returns status: "error"
 * so ingestion-coordinator logs it and moves on.
 */

const path = require("path");
const { normalise } = require("../markitdown-normaliser");

// Extensions owned by THIS worker only.
// DOCX is intentionally excluded — text.js already handles .docx via fflate.
// PDF is intentionally excluded — pdf.js handles it; markitdown enrichment
//   happens separately in ingestion-coordinator as a pre-processor.
const OWNED_EXTS = new Set(["pptx", "ppt", "doc", "epub", "pages", "numbers", "key"]);

const MAX_RAW_CHARS = 128_000; // increased for legal docs — markdown is dense and structured

/**
 * @param {string} filePath
 * @returns {boolean}
 */
function supports(filePath) {
  const e = path.extname(filePath).toLowerCase().replace(".", "");
  return OWNED_EXTS.has(e);
}

/**
 * @param {string} filePath
 * @param {object} baseRecord  — prepared by knowledgeBase.prepareRecord()
 * @returns {Promise<object>}  — record with rawText and workerType
 */
async function extract(filePath, baseRecord) {
  const result = await normalise(filePath, { timeoutMs: 45_000, maxChars: MAX_RAW_CHARS });

  if (!result.success) {
    return {
      ...baseRecord,
      error: `markitdown: ${result.error}`,
      status: "error",
    };
  }

  const markdown = result.markdown;
  const truncated = markdown.length >= MAX_RAW_CHARS;
  const ext = path.extname(filePath).toLowerCase().slice(1);
  const workerLabel =
    ext === "epub" ? "epub" : ext === "pptx" ? "presentation" : ext === "ppt" ? "presentation" : "document";

  return {
    ...baseRecord,
    rawText: truncated ? markdown.slice(0, MAX_RAW_CHARS) + "\n...[truncated]" : markdown,
    charCount: markdown.length,
    markdownEnriched: true, // signals to coordinator that rawText is already structured
    workerType: "markitdown",
    documentKind: workerLabel,
  };
}

module.exports = { supports, extract };
