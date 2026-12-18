// relay-doc-extract-adapter.js
// relay-doc-extract-adapter.js — single owner of relay-side document extraction.
// Bridges the relay's expected API to src/ai/document-extractor.js.
const _docExtractor = require("../ai/document-extractor");
const logger = require("../runtime/logger");

async function _extractDocument(buffer, name, options = {}) {
  const lowerName = String(name || "").toLowerCase();
  const isPdf = lowerName.endsWith(".pdf");
  const isDocx = lowerName.endsWith(".docx");
  const isCode =
    /\.(js|ts|jsx|tsx|py|json|yaml|yml|xml|html|css|sql|sh|rb|php|swift|kt|java|c|cpp|rs|go|md|csv|txt)$/i.test(
      lowerName,
    );

  // Try PDF extraction
  if (isPdf) {
    const text = _docExtractor.extractPdfTextFromBuffer(buffer);
    if (text?.trim()) return { text, kind: "pdf" };
  }

  // Try DOCX extraction
  if (isDocx) {
    const text = _docExtractor.extractDocxTextFromBuffer(buffer);
    if (text?.trim()) return { text, kind: "docx" };
  }

  // Plain text / code / CSV / MD — read directly
  if (isCode || lowerName.endsWith(".txt")) {
    const text = buffer.toString("utf8");
    if (text?.trim()) return { text, kind: "text" };
  }

  // ── Archives / CAD / BIM (2026-09-17 ingestion expansion) ──
  // ZIP auto-scan, DXF/STEP/IGES/IFC parsing, RVT/DWG/RAR guidance.
  try {
    const ae = require("../ai/archive-extractor");
    const special = ae.routeSpecialBuffer(buffer, name);
    if (special?.text) return { text: special.text, kind: special.kind };
  } catch (_archErr) {
    logger.debug(`[Attachment] archive/CAD route failed for ${name}: ${_archErr?.message || _archErr}`);
  }

  // Fallback: try extractDocumentAsset with a constructed asset object
  try {
    const result = await _docExtractor.extractDocumentAsset(
      {
        name: name,
        mimeType: "",
        transport: { localPath: null },
      },
      options,
    );
    if (result?.text) return { text: result.text, kind: result.kind };
  } catch (_fbErr) {
    logger.debug(`[Attachment] extractDocumentAsset fallback failed for ${name}: ${_fbErr?.message || _fbErr}`);
  }

  return null;
}

module.exports = { _extractDocument };
