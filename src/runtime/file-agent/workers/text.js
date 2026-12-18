/**
 * FileAgent TextWorker
 * Handles: .txt .md .markdown .json .csv .log .yaml .yml .js .ts .py .html .xml
 * Extracts metadata + summary using LLM. No binary decoding needed.
 */

const path = require("path");
const boundary = require("../../util/boundary-fs");

// ── Supported extensions ────────────────────────────────────────────────────
const TEXT_EXTENSIONS = new Set([
  "txt",
  "md",
  "markdown",
  "json",
  "csv",
  "log",
  "yaml",
  "yml",
  "js",
  "ts",
  "jsx",
  "tsx",
  "py",
  "rb",
  "sh",
  "html",
  "xml",
  "css",
  "sql",
  "ini",
  "toml",
  "env",
  "bat",
  "ps1",
  "dockerfile",
  "makefile",
  "conf",
  "cfg",
  "properties",
  "reg",
  "vbs",
  "rtf",
]);

function supports(filePath) {
  const ext = path.extname(filePath).toLowerCase().replace(".", "");
  return TEXT_EXTENSIONS.has(ext);
}

// ── Extract ─────────────────────────────────────────────────────────────────

/**
 * Read and prepare text content for LLM extraction.
 * Truncates to 6,000 chars — enough for metadata extraction, avoids token burn.
 */
async function extract(filePath, baseRecord) {
  let rawText = "";
  try {
    rawText = boundary.read(filePath, "utf8");
  } catch (e) {
    return { ...baseRecord, error: `read error: ${e.message}`, status: "error" };
  }

  const truncated = rawText.length > 6000 ? rawText.slice(0, 6000) + "\n...[truncated]" : rawText;

  return {
    ...baseRecord,
    rawText: truncated,
    charCount: rawText.length,
    lineCount: rawText.split("\n").length,
    workerType: "text",
  };
}

module.exports = { supports, extract };
