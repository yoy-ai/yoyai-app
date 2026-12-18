/**
 * MEDIA family — edit_image + create_svg (_editMedia split to creative-media-edit-family.js C544)
 * Byte-verbatim extracted from creative-tools.js - AME Cycle 117
 * Methods: _editImage, _editMedia, _createSVG
 * Module deps: fs + path plain; sharp/logger/_getPath/withUtf8Cookie lazy+warn,
 * fallback semantics identical to creative-tools.js head (W50 idiom).
 * All other requires inline; all state via this.* — _createSVG keeps calling the
 * SVG helpers (_svgHasText/_svgPngHasGlyphs/_svgToPngViaQlmanage) living on the
 * prototype after the C116 diagram split, so wiring order is irrelevant.
 */
const path = require("path");
let sharp; try { sharp = require("sharp"); } catch(e) { sharp = null; /* non-fatal: sharp is optional — !sharp guarded at call-site with honest ai_edit hint */ } // Local image editing — resize, crop, rotate, text_overlay, composite, adjust. Was missing, caused crash (verbatim semantics from head)
let logger; try { logger = require("../runtime/logger"); } catch (e) { logger = console; console.warn("[tool-handlers:creative-media-family] logger unavailable, falling back to console", e); }
let _getPath; try { const { getPath } = require("../runtime/paths"); _getPath = getPath; } catch (e) { _getPath = null; console.warn("[tool-handlers:creative-media-family] paths unavailable, _getPath=null", e); }
let withUtf8Cookie; try { ({ withUtf8Cookie } = require("../runtime/python-encoding")); } catch (e) { withUtf8Cookie = (s) => s; console.warn("[tool-handlers:creative-media-family] python-encoding unavailable, passthrough", e); }

const { applyMediaEditFamily } = require("./creative-media-edit-family");
const { applyMediaSVGFamily } = require("./creative-media-svg-family");
const boundary = require("../runtime/util/boundary-fs");
const { applyImageOperations } = require("./creative-image-operations");

function applyMediaFamily(ToolExecutor) {
// Single owner for "persist a base64 image, notify, and report success".
// Was written twice, nearly verbatim, on the OpenAI (b64_json) and Stability
// (image) branches of _editImage -- same mechanism, two copies.
ToolExecutor.prototype._persistEditedImage = async function (b64, outputPath, label) {
  const imgDir = _getPath("media", this.dataDir);
  if (!boundary.exists(imgDir)) boundary.mkdir(imgDir, { recursive: true });
  const outPath = outputPath || path.join(imgDir, `edited_${Date.now()}.png`);
  boundary.write(outPath, Buffer.from(b64, "base64"));
  const name = path.basename(outPath);
  await this._notifyFileSaved(outPath, name);
  return {
    success: true,
    path: outPath,
    message: `\u2702\ufe0f Image edited via ${label}.`,
    attachments: [{ type: "image", path: outPath, name, mimeType: "image/png" }],
  };
};
// [2026-11-17 debt beat, queue row 7.5 COMPLEXITY BATCH 2] orchestrator only —
// the two lanes moved verbatim to creative-image-operations.js as single owners
// (_editImageAI key-chain lane; _editImageSharp 11-op dispatch table replacing
// the switch). eslint cognitive-complexity 111 -> owners under threshold.
// sharp/logger/boundary are injected from THIS module's lazy W50 idiom so the
// W1110-A106 sharp sentinel pin stays where it always was.
ToolExecutor.prototype._editImage = async function(args) {
    const a = args || {};
    if (!a.operation) return { success: false, error: "operation is required." };
    if (!a.input_path)
      return { success: false, error: "input_path is required." };
    if (a.operation === "ai_edit") return await this._editImageAI(a);
    return await this._editImageSharp(a);
  }
  applyMediaEditFamily(ToolExecutor);

  applyMediaSVGFamily(ToolExecutor);

  // [2026-11-17 debt beat] image-op owners (row 7.5): injected with this
  // module's lazy sharp/logger + boundary owner (sentinel lexicon stays here).
  applyImageOperations(ToolExecutor, {
    sharp,
    logger,
    boundary,
  });
}

module.exports = { applyMediaFamily };
