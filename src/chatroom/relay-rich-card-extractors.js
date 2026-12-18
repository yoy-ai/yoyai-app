/**
 * relay-rich-card-extractors.js — per-format rich-card extractors
 * (debt beat 2026-11-17, COMPLEXITY BATCH 1)
 *
 * Verbatim extraction from relay-utils.js _extractRichCard (was 111 pts
 * cognitive complexity). The parent keeps: the 25MB cap guard, the zip/tar/gz
 * listing and ODT branches (source-pinned by
 * src/tests/unit/w1110-a58-relay-utils-silent-catch-pins.test.js), and the
 * dispatch order. Branch bodies are byte-identical to the pre-split code —
 * each extractor returns undefined when the ext is not its family's, so the
 * parent dispatcher falls through exactly like the original if-chain.
 */
const logger = require("../runtime/logger");
const { _esc, _docxXmlToCard, _xlsxZipToCard, _csvToCard } = require("./relay-doc-converters");
const { _mdToHtml } = require("./relay-md-html");
const { mimeFor, isImageExt } = require("../media/mime-types"); // single owner: ext -> MIME

// ─────────────────────────────────────────────────────────────────────────────
// SINGLE OWNERS (moved verbatim from relay-utils.js — see parent for history)
// ─────────────────────────────────────────────────────────────────────────────

// fflate unzip: was inlined 4× (docx, xlsx, pptx, archive listing).
function _unzipBuffer(input) {
  const { unzipSync } = require("fflate");
  return unzipSync(input instanceof Uint8Array ? input : new Uint8Array(input));
}

// Rich-card code pane: code/JSON/YAML/XML each inlined the same <pre> shell, so one
// styling change meant four edits.
function _codePreview(label, color, snippet) {
  return (
    '<pre class="rich-card-code" style="background:#1e1e2e;color:#cdd6f4;padding:14px;border-radius:8px;font-size:12px;overflow-x:auto;max-height:360px;overflow-y:auto;font-family:monospace;"><div style="color:' +
    color +
    ';font-size:11px;margin-bottom:8px;">' +
    label +
    "</div><code>" +
    _esc(snippet) +
    "</code></pre>"
  );
}

// Extension families: these lists existed as 7 separate inline Sets, so adding an
// extension to one family left the others blind to it.
const _EXT = {
  video: new Set([".mp4", ".webm", ".mov", ".avi", ".mkv"]),
  audio: new Set([".wav", ".mp3", ".ogg", ".m4a", ".flac", ".aac"]),
  threeD: new Set([".blend", ".obj", ".stl", ".gltf", ".glb"]),
  diagram: new Set([".drawio"]),
  legacy: new Set([".doc", ".xls", ".obs", ".aup3"]),
};
// No extractable text in these formats -> skip the 25MB cap and the base64 step.
const _PLACEHOLDER_ONLY = new Set([..._EXT.video, ..._EXT.audio, ..._EXT.threeD, ..._EXT.diagram, ..._EXT.legacy]);
const _BINARY_EXT = new Set([".pptx", ..._EXT.legacy]);

// ─────────────────────────────────────────────────────────────────────────────
// DOC FAMILY — .docx .xlsx .pptx .csv .pdf (returns undefined if not ours)
// ─────────────────────────────────────────────────────────────────────────────

async function _extractDocCard(ext, buf) {
  if (ext === ".docx") {
    const zip = _unzipBuffer(buf);
    const xmlBuf = zip["word/document.xml"];
    if (!xmlBuf) return null;
    return _docxXmlToCard(Buffer.from(xmlBuf).toString("utf8"));
  }
  if (ext === ".xlsx") {
    const zip = _unzipBuffer(buf);
    return _xlsxZipToCard(zip);
  }
  if (ext === ".pptx") {
    const zip = _unzipBuffer(buf);
    // Extract slide text from all slides
    const slideKeys = Object.keys(zip)
      .filter((k) => /ppt\/slides\/slide\d+\.xml/.test(k))
      .sort();
    const blocks = [];
    for (const sk of slideKeys) {
      const xml = Buffer.from(zip[sk]).toString("utf8");
      const texts = [];
      const tRx = /<a:t>([^<]*)<\/a:t>/g;
      let tm;
      while ((tm = tRx.exec(xml)) !== null) texts.push(tm[1]);
      if (texts.length > 0) {
        const slideNum = (slideKeys.indexOf(sk) + 1).toString();
        blocks.push(`<h3>Slide ${slideNum}</h3><p>${_esc(texts.join(" "))}</p>`);
      }
    }
    const text = blocks.map((b) => b.replace(/<[^>]+>/g, "")).join("\n");
    return { text: text.slice(0, 20000), html: blocks.join(""), title: null };
  }
  if (ext === ".csv") {
    return _csvToCard(buf.toString("utf8"));
  }
  if (ext === ".pdf") {
    // pdfjs-dist is more robust than pdf-parse 1.1.1 (which has XRef bugs on fpdf2 PDFs)
    try {
      const pdfjsLib = require("pdfjs-dist/build/pdf.js");
      const uint8 = new Uint8Array(buf);
      const pdfDoc = await pdfjsLib.getDocument({ data: uint8, isEvalSupported: false, useSystemFonts: true }).promise;
      let text = "";
      for (let i = 1; i <= pdfDoc.numPages; i++) {
        const page = await pdfDoc.getPage(i);
        const tc = await page.getTextContent();
        const pageText = tc.items.map((it) => it.str).join(" ");
        text += pageText + "\n";
      }
      text = text.slice(0, 20000);
      const html = text
        .split("\n")
        .filter((p) => p.trim())
        .slice(0, 100)
        .map((p) => `<p>${_esc(p.trim())}</p>`)
        .join("");
      return { text, html, title: null };
    } catch (_pdfErr) {
      // fpdf2 or other generated PDFs may crash pdfjs-dist — show a file card instead
      logger.debug("[Relay] PDF text extraction failed, showing file card:", _pdfErr.message);
      return {
        text: "[PDF file]",
        html: '<div style="text-align:center;padding:20px;font-size:24px;">📕 PDF File<br/><small>Use Open button to view</small></div>',
        title: null,
      };
    }
  }
  // [FIX] Duplicate .html handler removed — the correct __RAW_HTML__ handler is below
  // -- Code files: syntax-highlighted preview --
  return undefined;
}

// ─────────────────────────────────────────────────────────────────────────────
// TEXT FAMILY — .txt .md code files .json/.yaml/.yml/.xml .html
// ─────────────────────────────────────────────────────────────────────────────

function _extractTextCard(ext, buf) {
  if (ext === ".txt") {
    const text = buf.toString("utf8");
    const MAX = 20000;
    const html = _esc(text.slice(0, MAX)).replace(/\n/g, "<br>");
    return { text: text.slice(0, MAX), html, title: null };
  }
  if (ext === ".md") {
    const text = buf.toString("utf8");
    const MAX = 20000;
    const src = text.slice(0, MAX);
    const html = _mdToHtml(src);
    // Extract title from first H1
    const titleMatch = /^#\s+(.+)$/m.exec(src);
    return { text: src, html, title: titleMatch ? titleMatch[1].trim() : null };
  }
  const _codeExts = new Set([
    ".js",
    ".ts",
    ".py",
    ".java",
    ".c",
    ".cpp",
    ".go",
    ".rb",
    ".php",
    ".rs",
    ".swift",
    ".kt",
    ".sh",
    ".css",
    ".sql",
  ]);
  if (_codeExts.has(ext)) {
    const raw = buf.toString("utf8");
    const snippet = raw.slice(0, 15000);
    const langMap = {
      ".js": "javascript",
      ".ts": "typescript",
      ".py": "python",
      ".java": "java",
      ".c": "c",
      ".cpp": "cpp",
      ".go": "go",
      ".rb": "ruby",
      ".php": "php",
      ".rs": "rust",
      ".swift": "swift",
      ".kt": "kotlin",
      ".sh": "bash",
      ".css": "css",
      ".sql": "sql",
    };
    const lang = langMap[ext] || "code";
    const lineCount = raw.split("\n").length;
    const html = _codePreview(lang.toUpperCase() + " • " + lineCount + " lines", "#89b4fa", snippet);
    return { text: snippet.slice(0, 20000), html, title: null };
  }
  // -- JSON / YAML / XML: one owner. These three branches each rebuilt the same
  // read -> slice(15000) -> return {text, html} body; only the label/colour differ.
  const _TEXT_PANE = {
    ".json": ["JSON", "#a6e3a1"],
    ".yaml": ["YAML", "#f9e2af"],
    ".yml": ["YAML", "#f9e2af"],
    ".xml": ["XML", "#f38ba8"],
  };
  if (_TEXT_PANE[ext]) {
    const raw = buf.toString("utf8");
    let text = raw;
    if (ext === ".json") {
      try {
        text = JSON.stringify(JSON.parse(raw), null, 2);
      } catch (e) {
        logger.debug("[RichCard] JSON pretty-print skipped:", e.message);
      }
    }
    const snippet = text.slice(0, 15000);
    return {
      text: snippet.slice(0, 20000),
      html: _codePreview(_TEXT_PANE[ext][0], _TEXT_PANE[ext][1], snippet),
      title: null,
    };
  }
  // -- XML/HTML: structured preview --
  if (ext === ".html") {
    // HTML: return RAW unescaped content — renderer will display in sandboxed iframe
    const raw = buf.toString("utf8");
    const snippet = raw.slice(0, 500000); // 500KB cap for HTML preview
    return { text: snippet.slice(0, 20000), html: "__RAW_HTML__" + snippet, title: null };
  }
  return undefined;
}

// ─────────────────────────────────────────────────────────────────────────────
// MEDIA FAMILY — image/audio/video/3D/drawio placeholders + legacy binary card
// ─────────────────────────────────────────────────────────────────────────────

function _extractMediaCard(ext, buf) {
  // v1.6: Placeholder cards for image, audio, video, diagram, 3D, and presentation files
  // These don't have extractable text but should still show a rich card with preview/buttons
  // ODT/ODS/ODP content extraction (OpenDocument formats)
  if (isImageExt(ext)) {
    const b64 = buf.toString("base64");
    const mime = mimeFor(ext, "image/png");
    const html = `<div style="text-align:center;"><img src="data:${mime};base64,${b64.slice(0, 200000)}" style="max-width:100%;max-height:300px;border-radius:8px;" /></div>`;
    return { text: `[Image file: ${ext}]`, html, title: null };
  }
  if (_EXT.audio.has(ext)) {
    const html = `<div style="text-align:center;padding:20px;font-size:24px;">🔊 Audio File (${ext})<br/><small>Use Open button to play in your default app</small></div>`;
    return { text: `[Audio file: ${ext}]`, html, title: null };
  }
  if (_EXT.video.has(ext)) {
    const html = `<div style="text-align:center;padding:20px;font-size:24px;">🎬 Video File (${ext})<br/><small>Use Open button to play in your default app</small></div>`;
    return { text: `[Video file: ${ext}]`, html, title: null };
  }
  if (_EXT.threeD.has(ext)) {
    const _labels = {
      ".blend": "Blender Scene",
      ".obj": "Wavefront 3D",
      ".stl": "3D Print Model",
      ".gltf": "glTF Scene",
      ".glb": "glTF Binary",
    };
    const _label = _labels[ext] || ext.slice(1).toUpperCase();
    const html = `<div style="text-align:center;padding:20px;font-size:18px;">🧊 ${_label}<br/><small>Use Open button to view in Blender or your 3D viewer</small></div>`;
    return { text: `[${_label}]`, html, title: null };
  }
  if (_EXT.diagram.has(ext)) {
    // [FIX 2026-09-18] .drawio used to get a dead-end placeholder card ("Open in
    // Draw.io") — users without the 200MB Draw.io app saw NOTHING and macOS just
    // asked "open with what?". Two real cases handled now:
    //   1. Files that actually contain SVG (mislabeled exports) → render as image
    //   2. Real drawio mxGraph XML → extract node labels into a visual text-flow
    const rawDiag = buf.toString("utf8").slice(0, 500000);
    if (rawDiag.includes("<svg")) {
      const b64 = buf.toString("base64");
      const html =
        '<div style="text-align:center;padding:8px;background:#fff;border-radius:8px;">' +
        '<img src="data:image/svg+xml;base64,' +
        b64 +
        '" style="max-width:100%;max-height:360px;" alt="Diagram preview"/>' +
        "</div>";
      return { text: "[Diagram preview]", html, title: null };
    }
    try {
      const labels = [];
      const cellRx = /<mxCell[^>]*>/g;
      let cm;
      while ((cm = cellRx.exec(rawDiag)) !== null) {
        const tag = cm[0];
        if (/edge="1"/.test(tag)) continue;
        const vm = /value="([^"]*)"/.exec(tag);
        if (!vm || !vm[1].trim()) continue;
        const clean = vm[1]
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/&amp;/g, "&")
          .replace(/<[^>]*>/g, " ")
          .replace(/\s+/g, " ")
          .trim();
        if (clean) labels.push(clean);
      }
      const uniq = [...new Set(labels)].slice(0, 12);
      if (uniq.length > 0) {
        const items = uniq
          .map(
            (t, i) =>
              '<div style="margin:5px 0;"><span style="display:inline-block;background:#4A90D9;color:#fff;border-radius:6px;padding:4px 10px;font-size:12px;max-width:90%;">' +
              _esc(t) +
              "</span></div>" +
              (i < uniq.length - 1 ? '<div style="color:#94a3b8;font-size:11px;line-height:1;">▼</div>' : ""),
          )
          .join("");
        const html =
          '<div style="padding:14px;background:#f8fafc;border-radius:8px;text-align:center;">' +
          '<div style="color:#64748b;font-size:11px;margin-bottom:8px;">📐 DRAW.IO DIAGRAM • ' +
          uniq.length +
          " nodes</div>" +
          items +
          '<div style="color:#94a3b8;font-size:10px;margin-top:8px;">Use Open button to edit the full diagram</div></div>';
        return { text: uniq.join(" → ").slice(0, 2000), html, title: null };
      }
    } catch (_diagErr) {
      logger.debug("[RichCard] drawio label parse failed:", _diagErr.message);
    }
    const html = `<div style="text-align:center;padding:20px;font-size:18px;">📐 Draw.io Diagram<br/><small>Use Open button to edit in Draw.io</small></div>`;
    return { text: `[Draw.io Diagram]`, html, title: null };
  }
  if (_BINARY_EXT.has(ext)) {
    const html = `<div style="text-align:center;padding:20px;font-size:16px;">📎 ${ext.slice(1).toUpperCase()} file<br/><small>Use Open button to view in your default app</small></div>`;
    return { text: `[${ext.slice(1).toUpperCase()} file]`, html, title: null };
  }
  return undefined;
}

module.exports = {
  _extractDocCard,
  _extractTextCard,
  _extractMediaCard,
  _unzipBuffer,
  _PLACEHOLDER_ONLY,
};
