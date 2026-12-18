/**
 * FileAgent PDFWorker
 * Handles: .pdf
 * Uses pdf-parse (already in node_modules) for text extraction.
 */

const path = require("path");
const boundary = require("../../util/boundary-fs");

function supports(filePath) {
  return path.extname(filePath).toLowerCase() === ".pdf";
}

/**
 * Extract text from PDF.
 * Truncates to 6,000 chars for LLM extraction efficiency.
 */
async function extract(filePath, baseRecord) {
  let pdfParse;
  try {
    pdfParse = require("pdf-parse");
  } catch (_) {
    return { ...baseRecord, error: "pdf-parse not available", status: "error" };
  }

  try {
    const buf = boundary.read(filePath);
    const data = await pdfParse(buf, { max: 20 }); // max 20 pages to control token cost

    const rawText = data.text || "";
    const truncated = rawText.length > 6000 ? rawText.slice(0, 6000) + "\n...[truncated]" : rawText;

    return {
      ...baseRecord,
      rawText: truncated,
      pageCount: data.numpages || null,
      pdfInfo: data.info || {},
      charCount: rawText.length,
      workerType: "pdf",
    };
  } catch (e) {
    return { ...baseRecord, error: `pdf-parse error: ${e.message}`, status: "error" };
  }
}

module.exports = { supports, extract };
