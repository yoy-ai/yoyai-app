// archive-extractor/cad-bim.js
// CAD/BIM text-extraction family: DXF (ASCII CAD) · STEP/IGES (3D exchange) ·
// IFC (BIM, ISO-10303-21) · Revit/DWG proprietary-format guidance.
//
// Extracted verbatim from src/ai/archive-extractor.js by AME Lane 3 (ai+memory),
// cycle C612. The body below is byte-identical to the pre-cut git blob
// (band sha256 79461bf84eabb91b9bc4c9f5b298c8c3772678aa8e2f47546b1dea0be5316567). The ONLY change is that the five values the band
// previously read from the host module's scope are now explicit injected
// dependencies — no silent capture of caller locals. See __inject() at the foot
// of this file; the host facade injects once at require-time, before any of
// these functions can be reached.

// ── Injected dependencies (bound once by the host facade at load) ───────────
let qto;                 // ./quantity-takeoff (summarize{ Dxf,Ifc }Quantities, format*Card)
let _fmtBytes;           // byte-size formatter
let MAX_LAYERS_LIST;     // DXF layer-name cap
let MAX_ENTITY_TYPES;    // entity-census row cap
let MAX_TEXT_SAMPLES;    // DXF/IFC text-sample + storey cap

// ════════════════════════════════════════════════════════════════════════════
// Verbatim band (pre-cut src/ai/archive-extractor.js lines 248-516)
// ════════════════════════════════════════════════════════════════════════════

// Single owner for QTO additive-sink failures (debt beat 2026-11-14T22:45):
// 2 identical zero-statement catch sinks (DXF + IFC QTO) -> one bounded note.
// Logging is best-effort — a broken console must never break extraction either.
function noteQtoSwallowed(site, e) {
  const line = ("[CadBim] QTO additive skipped (" + site + "): " + (e && e.message ? e.message : String(e))).slice(0, 200);
  try { console.warn(line); } catch (_) { /* logging must not break extraction */ }
}

// ── DXF scan decomposition (debt beat 2026-11-18T22:13, row 179) ────────────
// extractDxfFromBuffer CC 40 → thin sequencer + single-owner pair-dispatch /
// pair-walk / summary-format helpers. Statements moved verbatim; the only
// intentional change is the PAIR_CAP constant hoisted to module scope
// (single owner, same value). No behaviour change.

const DXF_PAIR_CAP = 400000; // line-pair safety cap

// Single owner: apply one parsed DXF group-code pair to the scan state.
// Pure state machine — no I/O, no early return past a matched rule.
function _applyDxfPair(st, c, value, lines, i) {
  if (c === 0 && value === "SECTION") {
    const v2 = String(lines[i + 3] || "").trim();
    if (v2) {
      st.sections.push(v2);
      st.curSection = v2;
      st.inTables = v2 === "TABLES";
    }
    return;
  }
  if (c === 0 && value === "ENDSEC") {
    st.curSection = "";
    st.inTables = false;
    return;
  }
  if (c === 0 && value === "LAYER" && st.inTables) {
    st.expectLayer = true;
    return;
  }
  if (st.expectLayer && c === 2) {
    if (value && st.layers.length < MAX_LAYERS_LIST && st.layers.indexOf(value) === -1) st.layers.push(value);
    st.expectLayer = false;
    return;
  }
  if (c === 0 && value && st.curSection === "ENTITIES") {
    st.entityCount[value] = (st.entityCount[value] || 0) + 1;
    return;
  }
  if (c === 1 && value && st.textSamples.length < MAX_TEXT_SAMPLES) {
    // group code 1 holds TEXT value and first line of MTEXT
    const clean = value.replace(/\\[A-Za-z0-9]+;?/g, "").trim();
    if (clean) st.textSamples.push(clean);
  }
}

// Single owner: walk raw DXF lines as code/value pairs up to the safety cap.
function _scanDxfPairs(lines) {
  const st = { sections: [], layers: [], entityCount: {}, textSamples: [], curSection: "", inTables: false, expectLayer: false };
  const lim = Math.min(lines.length - 1, DXF_PAIR_CAP * 2);
  for (let i = 0; i < lim; i += 2) {
    const code = String(lines[i] || "").trim();
    const value = String(lines[i + 1] || "").trim();
    if (code === "") continue;
    const c = parseInt(code, 10);
    if (Number.isNaN(c)) continue;
    _applyDxfPair(st, c, value, lines, i);
  }
  return st;
}

// Single owner: render the human-readable summary card from scan state.
function _formatDxfSummary(st, lines) {
  const top = Object.entries(st.entityCount)
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_ENTITY_TYPES)
    .map(([k, v]) => v.toLocaleString() + " " + k)
    .join(", ");
  const totalEntities = Object.values(st.entityCount).reduce((a, b) => a + b, 0);

  const out = [];
  out.push("📐 DXF CAD drawing (ASCII) parsed:");
  out.push("— Sections: " + (st.sections.length ? st.sections.join(", ") : "unknown"));
  out.push(
    "— Layers (" +
      st.layers.length +
      (st.layers.length >= MAX_LAYERS_LIST ? "+" : "") +
      "): " +
      (st.layers.join(", ") || "none found"),
  );
  out.push("— Entities in ENTITIES section: " + totalEntities.toLocaleString() + " total" + (top ? " — " + top : ""));
  if (st.textSamples.length) out.push("— Text annotations: " + st.textSamples.map((s) => '"' + s + '"').join(", "));
  if (lines.length > DXF_PAIR_CAP * 2) out.push("— (file truncated at parse safety cap)");
  out.push(
    "",
    "[Note: geometry coordinates are not reproduced — entity census, layers and annotations summarised. Ask for specific entity types to drill down.]",
  );
  return out;
}

function extractDxfFromBuffer(buffer) {
  const raw = buffer.toString("latin1");
  const lines = raw.split(/\r?\n/);
  const st = _scanDxfPairs(lines);
  const out = _formatDxfSummary(st, lines);

  // Ready-made Quantity Takeoff - automatic, zero LLM inference
  try {
    const q = qto.summarizeDxfQuantities(buffer);
    if (q) out.push("", qto.formatDxfQtoCard(q));
  } catch (e) {
    noteQtoSwallowed("dxf", e); // QTO additive - never break extraction
  }
  return { text: out.join("\n"), kind: "cad-dxf", truncated: lines.length > DXF_PAIR_CAP * 2 };
}

// ════════════════════════════════════════════════════════════════════════════
// STEP / IGES (ASCII 3D exchange)
// ════════════════════════════════════════════════════════════════════════════

function extractStepFromBuffer(buffer, name) {
  const raw = buffer.toString("latin1");

  const fileNameM = raw.match(/FILE_NAME\('([^']*)'/);
  const schemaM = raw.match(/FILE_SCHEMA\(\s*\(\s*'([^']*)'/);
  const productNames = [];
  const pm = /PRODUCT\(\s*'([^']*)'/g;
  let m;
  // biome-ignore lint/suspicious/noAssignInExpressions: standard regex iteration idiom
  while ((m = pm.exec(raw)) && productNames.length < 10) productNames.push(m[1]);

  const tally = {};
  const em = /=\s*([A-Z][A-Z0-9_]*)\s*\(/g;
  // biome-ignore lint/suspicious/noAssignInExpressions: standard regex iteration idiom
  while ((m = em.exec(raw))) tally[m[1]] = (tally[m[1]] || 0) + 1;

  const total = Object.values(tally).reduce((a, b) => a + b, 0);
  const top = Object.entries(tally)
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_ENTITY_TYPES)
    .map(([k, v]) => v.toLocaleString() + " " + k)
    .join(", ");

  const out = [];
  out.push("🧊 " + (/\.igs/.test(name) ? "IGES" : "STEP") + " 3D model (ASCII) parsed:");
  if (fileNameM) out.push("— File: " + fileNameM[1]);
  if (schemaM) out.push("— Schema: " + schemaM[1]);
  if (productNames.length) out.push("— Products/parts: " + Array.from(new Set(productNames)).join(", "));
  out.push("— Entities: " + total.toLocaleString() + " total" + (top ? " — top: " + top : ""));
  out.push("", "[Note: B-rep geometry is not reproduced — structure and part inventory summarised.]");

  return { text: out.join("\n"), kind: "cad-step" };
}

// ════════════════════════════════════════════════════════════════════════════
// IFC (BIM — ISO-10303-21)
// ════════════════════════════════════════════════════════════════════════════

function extractIfcFromBuffer(buffer) {
  const raw = buffer.toString("utf8");

  // Position-agnostic name finder: locate "ENTITY(" then return the first quoted
  // value that is NOT a 22-char GlobalId (IFC GUIDs are 22 base64 chars).
  // Works across IFC2x / IFC4 / IFC4x3 attribute orders.
  const _ifcFirstName = (entity, fromIdx) => {
    const start = raw.indexOf(entity + "(", fromIdx || 0);
    if (start === -1) return null;
    const seg = raw.slice(start, start + 500);
    const qs = seg.match(/'([^']*)'/g) || [];
    for (const q of qs) {
      const v = q.slice(1, -1);
      if (v && !(v.length === 22 && /^[0-9A-Za-z_$]{22}$/.test(v))) return v;
    }
    return null;
  };

  const schemaM = raw.match(/FILE_SCHEMA\(\s*\(\s*'([^']*)'/);

  // Storeys: collect distinct names across all IFCBUILDINGSTOREY occurrences
  const storeys = [];
  const storeyTagRe = /IFCBUILDINGSTOREY\(/g;
  let tag;
  // biome-ignore lint/suspicious/noAssignInExpressions: standard regex iteration idiom
  while ((tag = storeyTagRe.exec(raw)) && storeys.length < MAX_TEXT_SAMPLES) {
    const nm = _ifcFirstName("IFCBUILDINGSTOREY", tag.index);
    if (nm && storeys.indexOf(nm) === -1) storeys.push(nm);
  }

  const tally = {};
  const em = /=\s*(IFC[A-Z0-9_]*)\s*\(/g;
  let m;
  // biome-ignore lint/suspicious/noAssignInExpressions: standard regex iteration idiom
  while ((m = em.exec(raw))) tally[m[1]] = (tally[m[1]] || 0) + 1;

  const total = Object.values(tally).reduce((a, b) => a + b, 0);
  const top = Object.entries(tally)
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_ENTITY_TYPES);

  const interesting = [
    "IFCWALLSTANDARDCASE",
    "IFCWALL",
    "IFCDOOR",
    "IFCWINDOW",
    "IFCSPACE",
    "IFCSLAB",
    "IFCSTAIR",
    "IFCBEAM",
    "IFCCOLUMN",
    "IFCFURNISHINGELEMENT",
    "IFCSANITARYTERMINAL",
    "IFCLIGHTFIXTURE",
  ];
  const highlights = interesting
    .filter((k) => tally[k])
    .map((k) => tally[k].toLocaleString() + " " + k.replace(/^IFC/, "").replace("WALLSTANDARDCASE", "WALL"));

  const out = [];
  out.push("\ud83c\udfd7\ufe0f IFC BIM model (open format) parsed:");
  if (schemaM) out.push("\u2014 IFC schema: " + schemaM[1]);
  const _proj = _ifcFirstName("IFCPROJECT");
  if (_proj) out.push("\u2014 Project: " + _proj);
  const _site = _ifcFirstName("IFCSITE");
  if (_site) out.push("\u2014 Site: " + _site);
  if (storeys.length) out.push("\u2014 Storeys: " + storeys.join(", "));
  if (highlights.length) out.push("\u2014 Model inventory: " + highlights.join(", "));
  out.push(
    "\u2014 Total IFC entities: " +
      total.toLocaleString() +
      (top.length
        ? " \u2014 top: " +
          top
            .slice(0, 10)
            .map(([k, v]) => v.toLocaleString() + " " + k)
            .join(", ")
        : ""),
  );
  out.push(
    "",
    "[Note: full B-rep geometry is not reproduced \u2014 model structure, spaces and element inventory summarised. Ask to drill into a specific element type.]",
  );

  // Ready-made Quantity Takeoff - automatic, zero LLM inference
  try {
    const q = qto.summarizeIfcQuantities(buffer);
    if (q) out.push("", qto.formatIfcQtoCard(q));
  } catch (e) {
    noteQtoSwallowed("ifc", e); // QTO additive - never break extraction
  }
  return { text: out.join("\n"), kind: "bim-ifc" };
}

// ════════════════════════════════════════════════════════════════════════════
// Proprietary formats — detection + actionable guidance
// ════════════════════════════════════════════════════════════════════════════

function describeRevitBuffer(buffer, name) {
  const head = buffer.subarray(0, Math.min(buffer.length, 65536)).toString("latin1");
  const verM = head.match(/Revit[^0-9]{0,16}(20\d\d)/i) || head.match(/(20\d\d)[^\d]{0,8}Revit/i);
  const isFamily = /\.rfa$/i.test(name);
  const out = [];
  out.push("🏗️ Autodesk Revit " + (isFamily ? "family" : "model") + " detected (" + name + "):");
  if (verM) out.push("— Version hint: Revit " + verM[1]);
  out.push("— Size: " + _fmtBytes(buffer.length));
  out.push("", "Revit files are a closed binary format — no tool reads them directly here.");
  out.push("To work with this model, ask your colleague to export (2 minutes in Revit):");
  out.push(
    "  1. File → Export → IFC → full building model in open format (BEST — spaces, walls, doors, storeys all readable here)",
  );
  out.push("  2. File → Export → CAD Formats → DXF → 2D/3D geometry per view");
  out.push("  3. Schedules → Export → CSV → quantities/finishes data");
  out.push("Drop the IFC (or DXF/CSV) here and it will be parsed in full.");
  return { text: out.join("\n"), kind: "bim-revit-guidance" };
}

function describeDwgBuffer(buffer, name) {
  const head = buffer.subarray(0, 64).toString("latin1");
  const verM = head.match(/^(AC10\d{2}|AC1[05]\d{2}|AC2\d{3})/);
  const verMap = {
    AC1032: "2018+",
    AC1027: "2013-2017",
    AC1024: "2010-2012",
    AC1021: "2007-2009",
    AC1018: "2004-2006",
    AC1015: "2000-2002",
  };
  const out = [];
  out.push("📐 AutoCAD DWG drawing detected (" + name + "):");
  if (verM) out.push("— DWG version: " + verM[1] + " (" + (verMap[verM[1]] || "unknown era") + ")");
  out.push("— Size: " + _fmtBytes(buffer.length));
  out.push("", "DWG is a closed binary format. Ask for a DXF export instead:");
  out.push(
    "  In AutoCAD: SAVEAS → 'AutoCAD DXF' — the DXF will be parsed here in full (layers, entities, annotations).",
  );
  return { text: out.join("\n"), kind: "cad-dwg-guidance" };
}

// ════════════════════════════════════════════════════════════════════════════
// Dependency injection
// ════════════════════════════════════════════════════════════════════════════

/**
 * Bind the host-provided dependencies. Called exactly once by the facade at
 * require-time; throws loudly rather than letting a half-bound module run and
 * degrade silently (an unbound cap would be `undefined` and every `.slice`
 * would return an empty census — a silent capability loss, not a crash).
 * @param {{qto:object,_fmtBytes:Function,MAX_LAYERS_LIST:number,MAX_ENTITY_TYPES:number,MAX_TEXT_SAMPLES:number}} deps
 */
function __inject(deps) {
  if (!deps || typeof deps !== "object") throw new TypeError("cad-bim.__inject: deps object required");
  if (!deps.qto || typeof deps.qto.summarizeDxfQuantities !== "function") throw new TypeError("cad-bim.__inject: qto.summarizeDxfQuantities required");
  if (typeof deps._fmtBytes !== "function") throw new TypeError("cad-bim.__inject: _fmtBytes function required");
  for (const k of ["MAX_LAYERS_LIST", "MAX_ENTITY_TYPES", "MAX_TEXT_SAMPLES"]) {
    if (typeof deps[k] !== "number" || !Number.isFinite(deps[k])) throw new TypeError("cad-bim.__inject: numeric " + k + " required");
  }
  qto = deps.qto;
  _fmtBytes = deps._fmtBytes;
  MAX_LAYERS_LIST = deps.MAX_LAYERS_LIST;
  MAX_ENTITY_TYPES = deps.MAX_ENTITY_TYPES;
  MAX_TEXT_SAMPLES = deps.MAX_TEXT_SAMPLES;
}

module.exports = {
  __inject,
  extractDxfFromBuffer,
  extractStepFromBuffer,
  extractIfcFromBuffer,
  describeRevitBuffer,
  describeDwgBuffer,
};
