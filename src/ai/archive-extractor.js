// archive-extractor.js
// Archive (ZIP) auto-extraction + CAD/BIM text extraction + proprietary-format guidance.
// Added 2026-09-17: user-attachment ingestion expansion.
//
// Supported:
//   .zip  — recursive entry extraction (text files, DOCX, PDF, XLSX, nested CAD)
//   .dxf  — ASCII CAD drawing (layers + entity census + text samples)
//   .step/.stp/.igs/.iges — ASCII 3D exchange (header + entity census)
//   .ifc  — BIM model, ISO-10303-21 (schema, spaces/storeys/walls census, project name)
// Guidance (binary/no-lib, actionable next step):
//   .rvt/.rfa (Revit), .dwg (AutoCAD), .rar/.7z
//
// Safety: zip-bomb guards (entry count, total uncompressed bytes, per-entry text cap,
// global output cap, single-level nesting only — nested archives are listed, not expanded).

const { unzipSync } = require("fflate");
const { noteOnce } = require("../runtime/once-log"); // bounded once-per-site swallow trace (single owner)

// Quantity Takeoff engine (ready-made, automatic - no LLM inference needed)
const qto = require("./quantity-takeoff");

// [LaneB 2026-11-09 b24] §5 — document-extractor require failure was silent:
// embedded DOCX/PDF entries in archives quietly yielded no text. Counter +
// warn-once; fail-open unchanged (entry is still listed in the output).
let embeddedDocRequireFailures = 0;
let _embeddedDocWarned = false;

function __getLaneBArchiveCountersForTest() {
  return { embeddedDocRequireFailures };
}

// ── Caps ────────────────────────────────────────────────────────────────────
const MAX_ENTRIES = 500; // archive entries inspected
const MAX_TOTAL_UNCOMPRESSED = 64 * 1024 * 1024; // 64 MB aggregate
const MAX_TEXT_PER_ENTRY = 4000; // chars of an entry's text kept inline
const MAX_GLOBAL_TEXT = 100000; // chars across all inline entry texts
const MAX_IMAGE_LIST = 40; // binary entries listed by name+size
const MAX_LAYERS_LIST = 60; // DXF layer names kept
const MAX_ENTITY_TYPES = 20; // census rows kept
const MAX_TEXT_SAMPLES = 12; // DXF/IFC text samples kept

// ── Classification helpers ──────────────────────────────────────────────────
const _isTexty = (n) =>
  /\.(txt|md|csv|json|xml|html|htm|svg|js|ts|jsx|tsx|py|yaml|yml|css|sql|sh|ini|cfg|log|ifc|dxf|step|stp|igs|iges|gcode|nc|srt|vtt)$/i.test(
    n,
  ) || /(^|\/)(readme|license|changelog)/i.test(n);

const _isImage = (n) => /\.(png|jpe?g|gif|webp|bmp|tiff?|ico|heic)$/i.test(n);
const _isMedia = (n) => /\.(mp4|mov|avi|mkv|mp3|wav|aac|flac|m4a|ogg)$/i.test(n);
const _isDoc = (n) => /\.(docx?|pdf|xlsx?|pptx?|epub)$/i.test(n);
const _isNestedArchive = (n) => /\.(zip|rar|7z|tar|gz)$/i.test(n);

function _fmtBytes(n) {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

// ── CAD/BIM family (extracted AME C612, Lane 3 ai+memory) ───────────────────
// DXF · STEP/IGES · IFC · Revit/DWG guidance now live in ./archive-extractor/cad-bim.
// The five host-scope values that band used are injected explicitly — the family
// never closes over this module's locals.
const cadBim = require("./archive-extractor/cad-bim");
cadBim.__inject({
  qto,
  _fmtBytes,
  MAX_LAYERS_LIST,
  MAX_ENTITY_TYPES,
  MAX_TEXT_SAMPLES,
});
const {
  extractDxfFromBuffer,
  extractStepFromBuffer,
  extractIfcFromBuffer,
  describeRevitBuffer,
  describeDwgBuffer,
} = cadBim;

function _clipText(s, cap) {
  const t = String(s || "");
  const c = cap || MAX_TEXT_PER_ENTRY;
  if (t.length <= c) return { text: t, clipped: false };
  return { text: t.slice(0, c), clipped: true };
}

// ════════════════════════════════════════════════════════════════════════════
// ZIP
// ════════════════════════════════════════════════════════════════════════════

// ── ZIP entry handlers (2026-11-18 debt beat) ───────────────────────────────
// extractZipFromBuffer was cognitive-complexity 85: seven inline entry-type
// branches, each carrying its own copy of the clip→budget→section→meta
// sequence. Each entry type now owns one handler; extractZipFromBuffer only
// dispatches. Behaviour is byte-identical: handlers run in the original
// branch order and the first `true` wins (=== the old `continue`).

// Single owner for the clip→budget→section→meta sequence that was previously
// inlined verbatim in the CAD, texty, DOCX and PDF branches.
function _acceptExtractedText(ctx, name, size, text, cap, metaLine, markClipped) {
  const clip = _clipText(text, cap);
  ctx.textBudget -= clip.text.length;
  ctx.extractedCount += 1;
  ctx.textSections.push(
    "--- " + name + " ---\n" + clip.text + (markClipped && clip.clipped ? "\n[entry text clipped]" : ""),
  );
  ctx.meta.push(metaLine);
}

function _handleCadBimEntry(ctx, name, data, size) {
  if (!/\.(ifc|dxf|step|stp|igs|iges)$/i.test(name)) return false;
  let parsed = null;
  try {
    // Property access (not the load-time destructured consts) so tests can
    // stub the parsers via the shared cad-bim module — all three are
    // regex-tolerant and never throw on real input, so the catch below is
    // otherwise unreachable from a black-box test.
    if (/\.ifc$/i.test(name)) parsed = cadBim.extractIfcFromBuffer(Buffer.from(data));
    else if (/\.dxf$/i.test(name)) parsed = cadBim.extractDxfFromBuffer(Buffer.from(data));
    else parsed = cadBim.extractStepFromBuffer(Buffer.from(data), name);
  } catch (e) { ctx.noteParseFailure(name, e); }
  if (parsed?.text) {
    _acceptExtractedText(
      ctx, name, size, parsed.text,
      Math.min(3000, Math.max(200, ctx.textBudget)),
      "— 📐 " + name + " (" + _fmtBytes(size) + ") — " + parsed.kind + " parsed",
      false,
    );
    return true;
  }
  // parser failed — fall through to texty listing
  return false;
}

function _handleTextyEntry(ctx, name, data, size) {
  if (!_isTexty(name)) return false;
  let text = "";
  try {
    text = Buffer.from(data).toString("utf8");
  } catch (e) { ctx.noteParseFailure(name, e); }
  if (text.trim()) {
    _acceptExtractedText(
      ctx, name, size, text,
      Math.min(MAX_TEXT_PER_ENTRY, ctx.textBudget),
      "— 📄 " + name + " (" + _fmtBytes(size) + ") — text extracted",
      true,
    );
    return true;
  }
  return false;
}

function _handleDocxEntry(ctx, name, data, size) {
  if (!/\.docx$/i.test(name)) return false;
  const dx = ctx.getDx();
  let text = "";
  try {
    text = dx ? dx.extractDocxTextFromBuffer(Buffer.from(data)) : "";
  } catch (e) { ctx.noteParseFailure(name, e); }
  if (text?.trim()) {
    _acceptExtractedText(
      ctx, name, size, text,
      Math.min(MAX_TEXT_PER_ENTRY, ctx.textBudget),
      "— 📄 " + name + " (" + _fmtBytes(size) + ") — DOCX text extracted",
      true,
    );
    return true;
  }
  ctx.meta.push("— 📄 " + name + " (" + _fmtBytes(size) + ") — DOCX present, extraction empty");
  return true;
}

function _handlePdfEntry(ctx, name, data, size) {
  if (!/\.pdf$/i.test(name)) return false;
  const dx = ctx.getDx();
  let text = "";
  try {
    text = dx ? dx.extractPdfTextFromBuffer(Buffer.from(data)) : "";
  } catch (e) { ctx.noteParseFailure(name, e); }
  if (text?.trim()) {
    _acceptExtractedText(
      ctx, name, size, text,
      Math.min(MAX_TEXT_PER_ENTRY, ctx.textBudget),
      "— 📄 " + name + " (" + _fmtBytes(size) + ") — PDF text extracted",
      true,
    );
    return true;
  }
  ctx.meta.push("— 📄 " + name + " (" + _fmtBytes(size) + ") — PDF (likely scanned/image-based, no text layer)");
  return true;
}

function _handleXlsxEntry(ctx, name, data, size) {
  if (!/\.xlsx$/i.test(name)) return false;
  let sheets = "";
  try {
    const XLSX = require("xlsx");
    const wb = XLSX.read(Buffer.from(data), { type: "buffer" });
    sheets = wb.SheetNames.map((sn) => {
      const ref = wb.Sheets[sn]?.["!ref"];
      return sn + "(" + (ref || "?") + ")";
    }).join(", ");
  } catch (e) { ctx.noteParseFailure(name, e); }
  ctx.extractedCount += 1;
  ctx.meta.push("— 📊 " + name + " (" + _fmtBytes(size) + ") — XLSX sheets: " + (sheets || "unknown"));
  return true;
}

// Nested archives are listed, not expanded (single-level nesting only).
function _handleListOnlyEntry(ctx, name, size) {
  if (_isNestedArchive(name)) {
    ctx.meta.push("— 🗜️ " + name + " (" + _fmtBytes(size) + ") — nested archive (listed, not expanded)");
    return;
  }
  if (_isImage(name)) {
    const imgCount = ctx.meta.filter((mm) => mm.indexOf("🖼️") !== -1).length;
    if (imgCount < MAX_IMAGE_LIST) {
      ctx.meta.push("— 🖼️ " + name + " (" + _fmtBytes(size) + ")");
    }
    return;
  }
  if (_isMedia(name)) {
    ctx.meta.push("— 🎬 " + name + " (" + _fmtBytes(size) + ")");
    return;
  }
  if (_isDoc(name)) {
    ctx.meta.push("— 📄 " + name + " (" + _fmtBytes(size) + ")");
    return;
  }
  ctx.meta.push("— 🔹 " + name + " (" + _fmtBytes(size) + ")");
}

function extractZipFromBuffer(buffer, opts) {
  let entries;
  try {
    entries = unzipSync(new Uint8Array(buffer));
  } catch (e) {
    return { text: "", kind: "archive", error: "Not a readable ZIP: " + (e?.message ? e.message : "unknown") };
  }

  const names = Object.keys(entries).filter((n) => !n.endsWith("/"));
  const skippedDirs = Object.keys(entries).length - names.length;
  let archiveParseFailures = 0;
  let lastArchiveParseFailure = null;
  // Single owner for the 5 identical parse-failure catches (was 5 verbatim copies).
  // Non-Error throws used to record message:"unknown" and lose the thrown payload.
  // [W1110 lane-a 2026-11-20] + noteOnce: first occurrence per file now leaves a
  // bounded debug trace (once-log single owner) instead of pure silence.
  const noteParseFailure = (name, e) => {
    noteOnce("archive-extractor:" + name, e);
    archiveParseFailures++;
    lastArchiveParseFailure = {
      name,
      message: e?.message || (e === undefined || e === null ? "unknown" : String(e).slice(0, 200)),
    };
  };

  // Lazily require document-extractor for embedded DOCX/PDF (avoids require cycle).
  let _dx = null;
  const _getDx = () => {
    if (_dx === null) {
      try {
        _dx = require("./document-extractor");
      } catch (_e) {
        // [LaneB 2026-11-09 b24] §5 — without this signal the archive silently
        // loses ALL embedded DOCX/PDF text extraction capability.
        _dx = false;
        embeddedDocRequireFailures += 1;
        if (!_embeddedDocWarned) {
          _embeddedDocWarned = true;
          console.warn("[archive-extractor] document-extractor unavailable — embedded DOCX/PDF entries will list without text (" + (_e?.message || "unknown") + ")");
        }
      }
    }
    return _dx || null;
  };

  const ctx = {
    meta: [],
    textSections: [],
    textBudget: MAX_GLOBAL_TEXT,
    extractedCount: 0,
    noteParseFailure,
    getDx: _getDx,
  };
  let totalUncompressed = 0;
  let truncated = false;

  for (const name of names.slice(0, MAX_ENTRIES)) {
    const data = entries[name];
    const size = data ? data.length : 0;
    totalUncompressed += size;
    if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED) {
      truncated = true;
      ctx.meta.push(
        "— stopped: aggregate uncompressed size exceeds " + _fmtBytes(MAX_TOTAL_UNCOMPRESSED) + " (zip-bomb guard)",
      );
      break;
    }

    // Entry-type dispatch in the original branch order; first `true` wins.
    if (_handleCadBimEntry(ctx, name, data, size)) continue;
    if (_handleTextyEntry(ctx, name, data, size)) continue;
    if (_handleDocxEntry(ctx, name, data, size)) continue;
    if (_handlePdfEntry(ctx, name, data, size)) continue;
    if (_handleXlsxEntry(ctx, name, data, size)) continue;
    _handleListOnlyEntry(ctx, name, size);
  }

  if (names.length > MAX_ENTRIES) truncated = true;

  const lines = [];
  lines.push(
    "📦 Archive contents: " +
      names.length +
      " entries" +
      (skippedDirs ? ", " + skippedDirs + " folders" : "") +
      " · " +
      ctx.extractedCount +
      " text-extracted" +
      (truncated ? " · PARTIALLY LISTED (caps hit)" : ""),
  );
  lines.push(...ctx.meta);
  if (ctx.textSections.length) {
    lines.push("", "═══ Extracted text from archive entries ═══");
    lines.push(...ctx.textSections);
  }
  lines.push(
    "",
    "[Note: this is an automated archive scan. Files were ALSO saved — ask to read or open any entry for deeper analysis.]",
  );

  if (archiveParseFailures > 0) {
    console.warn(
      "[ArchiveExtractor] archive entry parser failures: " +
        archiveParseFailures +
        " (last: " +
        (lastArchiveParseFailure?.name || "unknown") +
        ")",
    );
  }

  return {
    text: lines.join("\n"),
    kind: "archive",
    entries: names.length,
    extracted: ctx.extractedCount,
    truncated,
    archiveParseFailures,
    ...(lastArchiveParseFailure ? { lastArchiveParseFailure } : {}),
  };
}

// ════════════════════════════════════════════════════════════════════════════
// Single entry point
// ════════════════════════════════════════════════════════════════════════════

/** Try archive/CAD/BIM extraction. Returns {text, kind, ...} or null if not special. */
function routeSpecialBuffer(buffer, name) {
  const n = String(name || "").toLowerCase();
  if (!buffer?.length) return null;

  if (/\.zip$/.test(n)) return extractZipFromBuffer(buffer);

  if (/\.(rar|7z)$/.test(n)) {
    return {
      kind: "archive-unsupported",
      text:
        "📦 " +
        name +
        " is a " +
        (n.endsWith(".rar") ? "RAR" : "7-Zip") +
        " archive — no reader available here.\nAsk for a ZIP export instead (or upload the inner files directly); ZIP archives are scanned entry-by-entry automatically.",
    };
  }

  if (/\.dxf$/.test(n)) {
    // Guard: DWG mislabeled as DXF starts with "AC10..." binary signature
    const sample = buffer.subarray(0, 512).toString("latin1");
    if (/^AC10/.test(sample)) return describeDwgBuffer(buffer, name);
    return extractDxfFromBuffer(buffer);
  }

  if (/\.dwg$/.test(n)) return describeDwgBuffer(buffer, name);

  if (/\.(step|stp)$/.test(n)) {
    const sample = buffer.subarray(0, 512).toString("latin1");
    if (/^AC10/.test(sample)) return describeDwgBuffer(buffer, name); // mislabeled DWG
    return extractStepFromBuffer(buffer, n);
  }
  if (/\.(igs|iges)$/.test(n)) return extractStepFromBuffer(buffer, n);

  if (/\.ifc$/.test(n)) return extractIfcFromBuffer(buffer);

  if (/\.(rvt|rfa)$/.test(n)) return describeRevitBuffer(buffer, n);

  return null;
}

module.exports = {
  extractZipFromBuffer,
  __getLaneBArchiveCountersForTest,
  extractDxfFromBuffer,

  extractIfcFromBuffer,


  routeSpecialBuffer,
};
