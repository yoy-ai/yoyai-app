// ══════════════════════════════════════════════════════════════════════════════
// quantity-takeoff.js — Ready-made Quantity Takeoff (QTO) engine
//
// DESIGN CONTRACT (Boss directive 2026-09-17):
//   QTO must be a BUILT-IN capability that runs AUTOMATICALLY when a CAD/BIM
//   file is ingested — the live LLM must NOT have to figure out how to count
//   walls/doors/areas at conversation time. Every extractor feeds this module.
//
// Inputs are raw Buffers (same as archive-extractor). Zero dependencies.
// All outputs are plain JSON-safe objects for direct chat-card injection.
//
// Supported:
//   • IFC  — walls (length/area/volume), doors/windows (type counts),
//            slabs (area), aggregated per storey (floor) + project totals.
//            Reads IfcQuantityLength/Area/Volume + IfcRelDefinesByProperties
//            + IfcRelContainedInSpatialStructure. Handles IFC2x/IFC4 orders.
//   • DXF  — per-layer: LINE true lengths, LWPOLYLINE perimeters,
//            CIRCLE circumferences, INSERT block counts (door/window blocks
//            surface automatically).
//   • PDF text-layer schedule sniffer — counts "D01 / W01"-style legend codes.
// ══════════════════════════════════════════════════════════════════════════════

// ── IFC helpers ──────────────────────────────────────────────────────────────

// Parse one IFC entity line "#12=IFCTYPE(a,b,...);" → {id, type, args}
function _ifcEntities(raw) {
  const out = [];
  const re = /#(\d+)\s*=\s*(IFC[A-Z0-9_]*)\s*\(([^;]*)\);/g;
  let m;
  let guard = 0;
  // biome-ignore lint/suspicious/noAssignInExpressions: standard regex iteration idiom
  while ((m = re.exec(raw)) && guard++ < 500000) {
    out.push({ id: "#" + m[1], type: m[2], args: m[3] });
  }
  return out;
}

// Split top-level IFC args (respects nesting + quoted strings)
function _splitArgs(s) {
  const parts = [];
  let depth = 0,
    cur = "",
    inStr = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      cur += ch;
      if (ch === "'") inStr = false;
      continue;
    }
    if (ch === "'") {
      inStr = true;
      cur += ch;
      continue;
    }
    if (ch === "(") {
      depth++;
      cur += ch;
      continue;
    }
    if (ch === ")") {
      depth--;
      cur += ch;
      continue;
    }
    if (ch === "," && depth === 0) {
      parts.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

// A wall/window/door element list string "(#12,#13)" → ["#12","#13"]
function _refList(s) {
  const inner = String(s || "").trim();
  if (!inner.startsWith("(")) return inner?.startsWith("#") ? [inner] : [];
  return inner
    .slice(1, -1)
    .split(",")
    .map((x) => x.trim())
    .filter((x) => x.startsWith("#"));
}

function _num(s) {
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : 0;
}

// ── IFC Quantity Takeoff ─────────────────────────────────────────────────────
//
// ── IFC parser mechanisms (single owners, hoisted from summarizeIfcQuantities
//    to keep its Cognitive Complexity inside the 30 budget — logic byte-identical,
//    same pattern as the DXF owners below) ──

// Entity index: id → entity plus a per-type tally of every parsed entity.
function _ifcIndex(ents) {
  const byId = new Map();
  const counts = {};
  for (const e of ents) {
    byId.set(e.id, e);
    counts[e.type] = (counts[e.type] || 0) + 1;
  }
  return { byId, counts };
}

// 1) Quantity sets: IfcElementQuantity → {length, area, volume} per set id
function _ifcQuantitySets(ents, byId) {
  const qSets = new Map(); // setId -> {length, area, volume}
  for (const e of ents) {
    if (e.type !== "IFCELEMENTQUANTITY") continue;
    const args = _splitArgs(e.args);
    // Quantities attr position varies by schema - find the ref-list arg robustly
    const qListArg = args.find((a2) => /^\(.*#/.test(a2)) || "()";
    const qList = _refList(qListArg);
    const q = { length: 0, area: 0, volume: 0 };
    for (const ref of qList) {
      const qe = byId.get(ref);
      if (!qe) continue;
      const qa = _splitArgs(qe.args);
      // Position-agnostic: name = first quoted string, value = last numeric arg
      const nq = qa.find((a2) => /^'[^']*'$/.test(a2)) || "";
      const nm = nq.replace(/^'|'$/g, "").toLowerCase();
      const val = _num(qa[qa.length - 1]);
      if (qe.type === "IFCQUANTITYLENGTH" && nm === "length") q.length += val;
      else if (qe.type === "IFCQUANTITYAREA" && (nm === "area" || nm === "netarea" || nm === "grossarea"))
        q.area += val;
      else if (qe.type === "IFCQUANTITYVOLUME" && (nm === "volume" || nm === "netvolume" || nm === "grossvolume"))
        q.volume += val;
    }
    qSets.set(e.id, q);
  }
  return qSets;
}

// 2) RelDefinesByProperties: wall/door/window → quantity set
function _ifcElementQuantities(ents, qSets) {
  const elQty = new Map(); // elementId -> {length, area, volume}
  for (const e of ents) {
    if (e.type !== "IFCRELDEFINESBYPROPERTIES") continue;
    const args = _splitArgs(e.args);
    const objs = _refList(args[4] || "()");
    const prop = (args[5] || "").trim();
    const q = qSets.get(prop);
    if (!q) continue;
    for (const o of objs) elQty.set(o, q);
  }
  return elQty;
}

// 3) RelContainedInSpatialStructure: element → storey
function _ifcElementStoreys(ents) {
  const elStorey = new Map(); // elementId -> storeyId
  for (const e of ents) {
    if (e.type !== "IFCRELCONTAINEDINSPATIALSTRUCTURE") continue;
    const args = _splitArgs(e.args);
    const objs = _refList(args[4] || "()");
    const storey = (args[5] || "").trim();
    for (const o of objs) elStorey.set(o, storey);
  }
  return elStorey;
}

// 4) Storey names (position-agnostic first quoted non-GUID arg)
function _ifcIsGuid(v) {
  return v && v.length === 22 && /^[0-9A-Za-z_$]{22}$/.test(v);
}

function _ifcFirstName(e) {
  const args = _splitArgs(e.args);
  for (const a of args) {
    let v = a.replace(/^'|'$/g, "");
    const lab = v.match(/^IFCLABEL\('(.*)'\)$/);
    if (lab) v = lab[1];
    if (v && !_ifcIsGuid(v) && !v.startsWith("#") && !/^\$/.test(v) && !/^IFC[A-Z]/.test(v)) return v;
  }
  return null;
}

function _ifcStoreyNames(ents) {
  const storeyName = new Map();
  for (const e of ents) {
    if (e.type === "IFCBUILDINGSTOREY") storeyName.set(e.id, _ifcFirstName(e) || "Level");
  }
  return storeyName;
}

// Door/window type tally: count by name with the "(...)" suffix stripped
// (single owner — was two verbatim copies in the door and window branches).
function _ifcTallyByType(byType, e, fallback) {
  const nm = _ifcFirstName(e) || fallback;
  const key = nm.replace(/\s*\(.*$/, "").trim();
  byType[key] = (byType[key] || 0) + 1;
}

// 5) Aggregate elements into floors
const IFC_WALL_TYPES = new Set(["IFCWALLSTANDARDCASE", "IFCWALL"]);
const IFC_DOOR_TYPES = new Set(["IFCDOOR"]);
const IFC_WIN_TYPES = new Set(["IFCWINDOW"]);
const IFC_SLAB_TYPES = new Set(["IFCSLAB"]);
const IFC_SKIP_TYPES = new Set([
  "IFCRELAGGREGATES",
  "IFCRELCONTAINEDINSPATIALSTRUCTURE",
  "IFCRELDEFINESBYPROPERTIES",
  "IFCRELASSOCIATESMATERIAL",
  "IFCRELDEFINESBYTYPE",
]);

function _ifcAggregateFloors(ents, elQty, elStorey, storeyName) {
  const floors = new Map(); // storeyId -> {name, walls:{...}, doors, windows, slabs}
  const _floor = (sid) => {
    if (!floors.has(sid))
      floors.set(sid, {
        name: storeyName.get(sid) || "Unassigned",
        walls: { count: 0, length: 0, area: 0, volume: 0, quantified: 0 },
        doors: { count: 0, byType: {} },
        windows: { count: 0, byType: {} },
        slabs: { count: 0, area: 0, quantified: 0 },
      });
    return floors.get(sid);
  };

  const totals = { walls: 0, doors: 0, windows: 0, slabs: 0, wallLength: 0, wallArea: 0, wallVolume: 0, slabArea: 0 };
  for (const e of ents) {
    if (IFC_SKIP_TYPES.has(e.type)) continue;
    const isWall = IFC_WALL_TYPES.has(e.type),
      isDoor = IFC_DOOR_TYPES.has(e.type),
      isWin = IFC_WIN_TYPES.has(e.type),
      isSlab = IFC_SLAB_TYPES.has(e.type);
    if (!isWall && !isDoor && !isWin && !isSlab) continue;

    const sid = elStorey.get(e.id) || "__none__";
    const f = _floor(sid);
    const q = elQty.get(e.id);

    if (isWall) {
      f.walls.count++;
      totals.walls++;
      if (q) {
        f.walls.length += q.length;
        f.walls.area += q.area;
        f.walls.volume += q.volume;
        f.walls.quantified++;
      }
    } else if (isDoor) {
      f.doors.count++;
      totals.doors++;
      _ifcTallyByType(f.doors.byType, e, "Door");
    } else if (isWin) {
      f.windows.count++;
      totals.windows++;
      _ifcTallyByType(f.windows.byType, e, "Window");
    } else if (isSlab) {
      f.slabs.count++;
      totals.slabs++;
      if (q) {
        f.slabs.area += q.area;
        f.slabs.quantified++;
      }
    }
  }
  for (const f of floors.values()) {
    totals.wallLength += f.walls.length;
    totals.wallArea += f.walls.area;
    totals.wallVolume += f.walls.volume;
    totals.slabArea += f.slabs.area;
  }
  return { floors, totals };
}

// 6) JSON-safe result object (0.1 rounding happens here at the edge, not in storage)
function _ifcResult(ents, counts, floors, totals) {
  const r1 = (n) => Math.round(n * 10) / 10;
  const out = {
    format: "IFC",
    entityCount: ents.length,
    floors: Array.from(floors.values()).map((f) => ({
      name: f.name,
      walls: {
        count: f.walls.count,
        length_m: r1(f.walls.length),
        area_m2: r1(f.walls.area),
        volume_m3: r1(f.walls.volume),
        quantified: f.walls.quantified,
      },
      doors: { count: f.doors.count, byType: f.doors.byType },
      windows: { count: f.windows.count, byType: f.windows.byType },
      slabs: { count: f.slabs.count, area_m2: r1(f.slabs.area), quantified: f.slabs.quantified },
    })),
    totals: {
      walls: totals.walls,
      wallLength_m: r1(totals.wallLength),
      wallArea_m2: r1(totals.wallArea),
      wallVolume_m3: r1(totals.wallVolume),
      doors: totals.doors,
      windows: totals.windows,
      slabs: totals.slabs,
      slabArea_m2: r1(totals.slabArea),
    },
    entityTally: counts,
  };
  return out;
}

// Thin orchestrator: parse → index → four mapping passes → aggregate → result.
function summarizeIfcQuantities(buffer) {
  const ents = _ifcEntities(buffer.toString("utf8"));
  if (!ents.length) return null;
  const { byId, counts } = _ifcIndex(ents);
  const qSets = _ifcQuantitySets(ents, byId);
  const elQty = _ifcElementQuantities(ents, qSets);
  const elStorey = _ifcElementStoreys(ents);
  const storeyName = _ifcStoreyNames(ents);
  const { floors, totals } = _ifcAggregateFloors(ents, elQty, elStorey, storeyName);
  return _ifcResult(ents, counts, floors, totals);
}

// Human-readable card block for chat injection
function formatIfcQtoCard(q) {
  if (!q?.floors) return "";
  const L = [];
  L.push("📊 Quantity Takeoff — " + q.floors.length + (q.floors.length === 1 ? " level" : " levels"));
  for (const f of q.floors) {
    const w = f.walls;
    const dTypes = Object.entries(f.doors.byType)
      .map(([k, v]) => k + "×" + v)
      .join(", ");
    const wTypes = Object.entries(f.windows.byType)
      .map(([k, v]) => k + "×" + v)
      .join(", ");
    L.push(
      "• " +
        f.name +
        ": walls " +
        w.count +
        " (" +
        w.length_m +
        "m, " +
        w.area_m2 +
        "m², " +
        w.volume_m3 +
        "m³)" +
        " | doors " +
        f.doors.count +
        (dTypes ? " (" + dTypes + ")" : "") +
        " | windows " +
        f.windows.count +
        (wTypes ? " (" + wTypes + ")" : "") +
        " | slabs " +
        f.slabs.count +
        (f.slabs.area_m2 ? " " + f.slabs.area_m2 + "m²" : ""),
    );
  }
  const t = q.totals;
  L.push(
    "TOTAL: " +
      t.walls +
      " walls " +
      t.wallLength_m +
      "m / " +
      t.wallArea_m2 +
      "m² / " +
      t.wallVolume_m3 +
      "m³ · " +
      t.doors +
      " doors · " +
      t.windows +
      " windows · " +
      t.slabs +
      " slabs " +
      t.slabArea_m2 +
      "m²",
  );
  return L.join("\n");
}

// ── DXF Quantity Takeoff ─────────────────────────────────────────────────────

// ── DXF parser mechanisms (single owners, hoisted from summarizeDxfQuantities
//    to keep its Cognitive Complexity inside the 30 budget — logic byte-identical) ──

// Layer accumulator: layers Map gets a zeroed stats row on first sight.
function _dxfLayer(layers, layer) {
  if (!layers.has(layer)) layers.set(layer, { lines: 0, length: 0, polylines: 0, plength: 0, circles: 0, inserts: 0 });
  return layers.get(layer);
}

function _dxfDist(x1, y1, x2, y2) {
  return Math.sqrt((x2 - x1) * (x2 - x1) + (y2 - y1) * (y2 - y1));
}

// Complete the entity being accumulated: tally its geometry into its layer.
function _dxfFinish(st) {
  if (!st.cur) return;
  const stat = _dxfLayer(st.layers, st.curLayer);
  if (st.curType === "LINE") {
    stat.lines++;
    stat.length += _dxfDist(st.cur.x10 || 0, st.cur.y20 || 0, st.cur.x11 || 0, st.cur.y21 || 0);
  } else if (st.curType === "LWPOLYLINE") {
    stat.polylines++;
    const pts = st.cur.pts || [];
    let per = 0;
    for (let i = 1; i < pts.length; i++) per += _dxfDist(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
    if (st.cur.closed && pts.length > 2)
      per += _dxfDist(pts[pts.length - 1][0], pts[pts.length - 1][1], pts[0][0], pts[0][1]);
    stat.plength += per;
  } else if (st.curType === "CIRCLE") {
    stat.circles++;
    stat.length += 2 * Math.PI * (st.cur.r40 || 0);
  } else if (st.curType === "INSERT") {
    stat.inserts++;
    const bn = (st.cur.block2 || "BLOCK").trim();
    st.blocks[bn] = (st.blocks[bn] || 0) + 1;
    st.lastBlockName = bn;
    st.attribActive = true;
  }
  st.cur = null;
}

// Group-code 0 dispatch: ATTRIB run bookkeeping + finish previous + start next.
function _dxfEntityStart(st, value) {
  if (st.attribActive && value === "SEQEND") st.attribActive = false;
  if (st.attribActive && value === "ATTRIB") {
    _dxfFinish(st);
    return;
  } // ATTRIB follows INSERT; keep collecting
  if (st.attribActive && value !== "ATTRIB" && value !== "SEQEND") st.attribActive = false;
  _dxfFinish(st);
  if (value === "LINE" || value === "LWPOLYLINE" || value === "CIRCLE" || value === "INSERT") {
    st.curType = value;
    st.curLayer = "0";
    st.cur = { type: value, pts: [] };
  } else {
    st.curType = "";
    st.cur = null;
  }
}

// ATTRIB pair capture (inside an INSERT's ATTRIB run): tag then numeric size.
function _dxfAttribPair(st, c, value) {
  if (c === 2) st.curAttribTag = String(value).toUpperCase();
  else if (c === 1 && st.curAttribTag) {
    const num = parseFloat(value);
    if (!Number.isNaN(num)) {
      const tag = st.curAttribTag.replace(/[^A-Z]/g, "");
      // biome-ignore lint/suspicious/noAssignInExpressions: memoising map builder — assignment IS the intent
      const grp = st.blockSizes[st.lastBlockName] || (st.blockSizes[st.lastBlockName] = { w: [], h: [] });
      if (/W$|WID|WIDTH|WDTH|LEN/.test(tag)) grp.w.push(num);
      else if (/H$|HEI|HEIGHT|HGHT/.test(tag)) grp.h.push(num);
    }
    st.curAttribTag = "";
  }
}

// Geometry pair capture for the entity being built.
function _dxfGeomPair(st, c, value) {
  if (c === 8) st.curLayer = value || "0";
  else if (c === 2 && st.curType === "INSERT") st.cur.block2 = value;
  else if (c === 40 && st.curType === "CIRCLE") st.cur.r40 = _num(value);
  else if (c === 70 && st.curType === "LWPOLYLINE") st.cur.closed = (_num(value) & 1) === 1;
  else if ((c === 10 || c === 11) && (st.curType === "LINE" || st.curType === "CIRCLE" || st.curType === "INSERT"))
    st.cur["x" + c] = _num(value);
  else if ((c === 20 || c === 21) && st.curType === "LINE") st.cur["y" + c] = _num(value);
  else if (c === 10 && st.curType === "LWPOLYLINE") st.cur.pts.push([_num(value), 0]);
  else if (c === 20 && st.curType === "LWPOLYLINE" && st.cur.pts.length)
    st.cur.pts[st.cur.pts.length - 1][1] = _num(value);
}

// Layer rows for the result card: drop Defpoints, round to 0.1 m, rank, top 12.
function _dxfLayerStats(layers) {
  const r1 = (n) => Math.round(n * 10) / 10;
  return Array.from(layers.entries())
    .filter(([k, v]) => k !== "Defpoints")
    .map(([layer, v]) => ({
      layer,
      lines: v.lines,
      lineLength_m: r1(v.length),
      polylines: v.polylines,
      polylineLength_m: r1(v.plength),
      circles: v.circles,
      inserts: v.inserts,
    }))
    .sort((a, b) => b.lineLength_m + b.polylineLength_m - (a.lineLength_m + a.polylineLength_m))
    .slice(0, 12);
}

// Block counts ranked by frequency, top 15.
function _dxfBlockCounts(blocks) {
  return Object.entries(blocks)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([name, count]) => ({ name, count }));
}

// ATTRIB-derived block sizes: per-block W/H medians, top 15, sized blocks only.
function _dxfBlockSizes(blockSizes) {
  const med = (arr) => {
    if (!arr.length) return null;
    const s2 = arr.slice().sort((x, y) => x - y);
    const m = Math.floor(s2.length / 2);
    return s2.length % 2 ? s2[m] : Math.round(((s2[m - 1] + s2[m]) / 2) * 100) / 100;
  };
  return Object.entries(blockSizes)
    .slice(0, 15)
    .map(([name, g]) => ({ name, width_m: med(g.w), height_m: med(g.h), samples: g.w.length + g.h.length }))
    .filter((s) => s.samples > 0);
}

function summarizeDxfQuantities(buffer) {
  const raw = buffer.toString("latin1");
  const lines = raw.split(/\r?\n/);
  const st = {
    layers: new Map(), // layer -> {lines, length, polylines, plen, circles, inserts}
    blocks: {}, // blockName -> count
    blockSizes: {}, // blockName -> { w:[], h:[] } from ATTRIB tags
    attribActive: false, // inside an INSERT's ATTRIB run (until SEQEND)
    lastBlockName: "", // last INSERT block name (for ATTRIB grouping)
    curAttribTag: "",
    cur: null, // current entity accumulator
    curType: "",
    curLayer: "0",
  };

  const PAIR_CAP = 400000;
  const lim = Math.min(lines.length - 1, PAIR_CAP * 2);
  for (let i = 0; i < lim; i += 2) {
    const code = String(lines[i] || "").trim();
    const value = String(lines[i + 1] || "").trim();
    if (code === "") continue;
    const c = parseInt(code, 10);
    if (Number.isNaN(c)) continue;
    if (c === 0) _dxfEntityStart(st, value);
    else if (st.attribActive && st.cur === null) _dxfAttribPair(st, c, value);
    else if (st.cur) _dxfGeomPair(st, c, value);
  }
  _dxfFinish(st);

  const layerStats = _dxfLayerStats(st.layers);
  const totalLen = layerStats.reduce((a, s) => a + s.lineLength_m + s.polylineLength_m, 0);
  return {
    format: "DXF",
    layerCount: st.layers.size,
    totalDrawnLength_m: Math.round(totalLen * 10) / 10,
    layers: layerStats,
    blockCounts: _dxfBlockCounts(st.blocks),
    blockSizes: _dxfBlockSizes(st.blockSizes),
  };
}

function formatDxfQtoCard(q) {
  if (!q?.layers) return "";
  const L = [];
  L.push("📊 DXF Quantity Takeoff — " + q.layerCount + " layers, total drawn length " + q.totalDrawnLength_m + "m");
  for (const s of q.layers) {
    const parts = [];
    if (s.lines) parts.push(s.lines + " lines " + s.lineLength_m + "m");
    if (s.polylines) parts.push(s.polylines + " plines " + s.polylineLength_m + "m");
    if (s.circles) parts.push(s.circles + " circles");
    if (s.inserts) parts.push(s.inserts + " inserts");
    if (parts.length) L.push("• " + s.layer + ": " + parts.join(", "));
  }
  if (q.blockCounts.length) {
    L.push("Blocks: " + q.blockCounts.map((b) => b.name + "×" + b.count).join(", "));
  }
  const sized = (q.blockSizes || []).filter((s) => s.width_m || s.height_m);
  if (sized.length) {
    L.push(
      "Block sizes (from ATTRIB): " +
        sized
          .map(
            (s) =>
              s.name +
              ": " +
              (s.width_m ? s.width_m + "m wide" : "") +
              (s.width_m && s.height_m ? " × " : "") +
              (s.height_m ? s.height_m + "m high" : ""),
          )
          .join("; "),
    );
  }
  return L.join("\n");
}

// ── PDF schedule sniffer (text layer legends like "D01 Single leaf door x 12") ──

function sniffPdfSchedule(text) {
  if (!text || text.length < 40) return null;
  // Legend codes: D01, W-01, WD2, DT3 ... followed by a description
  const re = /\b([DWMF])[-\s]?(\d{1,3})\b(?=[\s:]*[A-Za-z\u4e00-\u9fff])/g;
  const counts = {};
  let m;
  let guard = 0;
  // biome-ignore lint/suspicious/noAssignInExpressions: standard regex iteration idiom
  while ((m = re.exec(text)) && guard++ < 2000) {
    const code = m[1] + m[2].padStart(2, "0");
    counts[code] = (counts[code] || 0) + 1;
  }
  const entries = Object.entries(counts);
  if (!entries.length) return null;
  return {
    format: "PDF-schedule",
    items: entries
      .sort()
      .map(([code, count]) => ({ code, mentions: count }))
      .slice(0, 40),
    note: "Legend codes found in text layer — counts are mention-frequency, verify against drawing before pricing.",
  };
}

module.exports = {
  summarizeIfcQuantities,
  formatIfcQtoCard,
  summarizeDxfQuantities,
  formatDxfQtoCard,

};
