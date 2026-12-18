/** document.js — DOCUMENT media class [attachment-content COMPLEXITY BATCH 1].
 *  MarkItDown conversion -> PDF page render for vision -> final fallback. (The
 *  old pre-extracted-text branch inside the doc arm was unreachable — the
 *  extracted-text handler runs earlier and always consumes att.text.) */
"use strict";
const logger = require("../../logger");
const fs = require("fs");
const os = require("os");

let _mdNormalise = null;
try {
  _mdNormalise = require("../../file-agent/markitdown-normaliser");
} catch (e) {
  logger.debug("[SDK:Agent] markitdown-normaliser unavailable — document text extraction skipped: " + e.message);
}

// [PDF-Vision Fix — restored from 9c1b4bc4, lost in u209 facade refactor]
// Image-based PDF: MarkItDown found no text layer. Render ALL pages (pdfjs+
// canvas, up to 4) to PNG for vision — the LLM READS the PDF instead of hitting
// a dead end. Non-vision models: vision-fallback describer.
async function renderPdfPages(agent, att, _filePath, visionSupported, parts, describeGuarded) {
  let _pdfPath = _filePath.startsWith("file://") ? _filePath.replace(/^file:\/\/+/, "") : _filePath;
  if (!fs.existsSync(_pdfPath)) _pdfPath = att.localPath || att.path || "";
  if (!(_pdfPath && fs.existsSync(_pdfPath))) return false;
  const _pdfjs = require("pdfjs-dist/legacy/build/pdf.js");
  // [LGPL removal 2026-11-30] node-canvas (MIT wrapper) STATICALLY embeds Cairo
  // (LGPL-2.1) — shipping it obliged relinkable object files. @napi-rs/canvas
  // (MIT, Skia) is a drop-in here: same createCanvas/getContext("2d") shape,
  // toBuffer("image/png") parity (verified: pdfjs 2.16 render + PNG signature).
  const { createCanvas } = require("@napi-rs/canvas");
  const _doc = await _pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(_pdfPath)) }).promise;
  const _maxPages = Math.min(_doc.numPages, 4);
  const _tmpDir = fs.mkdtempSync(os.tmpdir() + "/yoy-pdf-");
  let _renderedAny = false;
  try {
    for (let _pi = 1; _pi <= _maxPages; _pi++) {
      const _page = await _doc.getPage(_pi);
      const _vp = _page.getViewport({ scale: 1.5 });
      const _cv = createCanvas(Math.round(_vp.width), Math.round(_vp.height));
      await _page.render({ canvasContext: _cv.getContext("2d"), viewport: _vp }).promise;
      const _pngPath = _tmpDir + "/page" + _pi + ".png";
      fs.writeFileSync(_pngPath, _cv.toBuffer("image/png"));
      if (visionSupported) {
        parts.push({ type: "image", image: fs.readFileSync(_pngPath), mimeType: "image/png" });
        _renderedAny = true;
        logger.info("[SDK:Agent] 📄👁 PDF page " + _pi + "/" + _doc.numPages + " rendered for vision: " + att.name);
      } else {
        const _pd = await describeGuarded(
          agent,
          fs.readFileSync(_pngPath).toString("base64"),
          "Describe this PDF page in detail. Extract all visible text.",
          "PDF page describe failed",
        );
        if (_pd) {
          parts.push({
            type: "text",
            text:
              "📄👁 [" +
              att.name +
              " page " +
              _pi +
              "/" +
              _doc.numPages +
              " — vision described:]\n\n" +
              _pd.description.slice(0, 6000),
          });
          _renderedAny = true;
        }
      }
    }
  } finally {
    try {
      fs.rmSync(_tmpDir, { recursive: true, force: true });
    } catch (_rmErr) {
      logger.debug("[SDK:Agent] PDF tmp cleanup failed: " + _rmErr.message);
    }
  }
  if (_renderedAny) {
    parts.push({
      type: "text",
      text:
        "📄 **" +
        att.name +
        "** (" +
        _doc.numPages +
        "-page PDF — first " +
        _maxPages +
        " page(s) rendered above for vision reading.)",
    });
  }
  return _renderedAny;
}

async function handle(ctx) {
  const { agent, att, isPdf, isDoc, visionSupported, parts, describeGuarded } = ctx;
  if (!(isDoc && att.name)) return false;
  const _filePath = att.path || att.filePath || att.url || "";
  // [Wave 1] MarkItDown conversion
  if (_mdNormalise && _filePath) {
    try {
      const _ext = _filePath.split(".").pop().toLowerCase();
      if (_mdNormalise.SUPPORTED_EXTS?.has(_ext)) {
        logger.debug("[SDK:Agent] 📄 MarkItDown converting: " + att.name + " (." + _ext + ")");
        const _mdResult = await _mdNormalise.normalise(_filePath);
        if (_mdResult?.success && _mdResult.markdown && _mdResult.markdown.trim().length > 10) {
          const _mdText = _mdResult.markdown.slice(0, 48000);
          parts.push({ type: "text", text: "📄 **" + att.name + "** (converted to Markdown):\n\n" + _mdText });
          logger.debug("[SDK:Agent] ✅ MarkItDown: " + att.name + " → " + _mdText.length + " chars");
          return true;
        }
      }
    } catch (_mdErr) {
      logger.debug("[SDK:Agent] MarkItDown failed for " + att.name + ": " + _mdErr.message);
    }
  }
  if (isPdf) {
    try {
      if (await renderPdfPages(agent, att, _filePath, visionSupported, parts, describeGuarded)) return true;
    } catch (_pdfErr) {
      logger.debug("[SDK:Agent] PDF vision-render fallback failed for " + att.name + ": " + _pdfErr.message);
    }
  }
  // Final fallback
  parts.push({
    type: "text",
    text:
      '[⚠️ File attached: "' +
      att.name +
      '" (' +
      (att.mimeType || "unknown") +
      "). Could not extract content. Please paste the text directly.]",
  });
  logger.debug("[SDK:Agent] ⚠️ Doc extraction failed: " + att.name);
  return true;
}

module.exports = handle;
