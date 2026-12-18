/**
 * DIAGRAM family — Mermaid + Draw.io + SVG quality gates
 * Byte-verbatim extracted from creative-tools.js - AME Cycle 116
 * Methods: _styleMermaidTheme, _createDiagram, _createDiagramDrawio, _svgHasText, _svgPngHasGlyphs, _svgToPngViaQlmanage
 * Module deps: logger + withUtf8Cookie (lazy+warn, fallback semantics identical to head).
 * All other requires inline; all state via this.* — MEDIA._createSVG keeps calling the three
 * SVG helpers on the prototype, so wiring order vs MEDIA split is irrelevant.
 */
let logger;
try {
  logger = require("../runtime/logger");
} catch (e) {
  logger = console;
  console.warn("[tool-handlers:creative-diagram-family] logger unavailable, falling back to console", e);
}
let withUtf8Cookie;
try {
  ({ withUtf8Cookie } = require("../runtime/python-encoding"));
} catch (e) {
  withUtf8Cookie = (s) => s;
  console.warn("[tool-handlers:creative-diagram-family] python-encoding unavailable, passthrough", e);
}

// ── BOUNDED RENDER DIAGNOSTICS (2026-11-10 W1110) ───────────────────────────
// The Draw.io raster path swallowed every failure: a converter that was missing,
// a converter that crashed on a malformed SVG, and a completely absent Python all
// collapsed into pyResult="ERROR" with ZERO output — so a user "successfully"
// receiving an SVG could never be diagnosed. One line per site per process, the
// reason truncated, no file content (labels may carry user text).
const _renderWarnedSites = new Set();
function _warnRenderOnce(site, detail) {
  if (_renderWarnedSites.has(site)) return;
  _renderWarnedSites.add(site);
  // Guarded by a type check (not a swallow-catch): a missing logger must never
  // break delivery, and adding another silent catch here would grow the census.
  if (!logger || typeof logger.warn !== "function") return;
  logger.warn(
    "[DrawIO] PNG raster unavailable (" + site + ") — delivering SVG:",
    String(detail || "")
      .replace(/\s+/g, " ")
      .slice(0, 200),
  );
}

// The python probes print a sentinel line ("OK"), but stderr is merged with 2>&1,
// so ANY interpreter warning (e.g. DeprecationWarning on newer Pythons) becomes
// part of stdout and `out === "OK"` reports failure even though the converter
// succeeded — silently dropping into the slower, lower-fidelity fallback.
// Judge the LAST non-empty line, which is where the sentinel is printed.
function _lastLineIsOk(out) {
  const lines = String(out || "")
    .split(/\r?\n/)
    .filter((l) => l.trim() !== "");
  return lines.length > 0 && lines[lines.length - 1].trim() === "OK";
}

// ── CJK-AWARE TEXT METRICS (2026-10-24) ─────────────────────────────────────
// BUG: the native SVG diagram builder measured every character as
// fSize * 0.58 ("Helvetica avg advance ratio") and wrapped on whitespace only.
// Chinese has NO spaces and every CJK codepoint is FULL-width (1.0em), so a
// long Chinese label was treated as ONE unbreakable word 1.7x narrower than it
// really renders — text escaped the box and overlapped the arrows.
// FIX: per-codepoint em model + CJK-aware greedy wrapper (a CJK char is its own
// break opportunity, a Latin word stays whole, spaces are preserved).
const _dgmCharEm = (ch) => {
  const c = ch.codePointAt(0);
  const wide =
    (c >= 0x1100 && c <= 0x115f) || // Hangul Jamo
    (c >= 0x2e80 && c <= 0x303e) || // CJK radicals / punctuation
    (c >= 0x3041 && c <= 0x33ff) || // Kana, CJK compat
    (c >= 0x3400 && c <= 0x4dbf) || // CJK ext A
    (c >= 0x4e00 && c <= 0x9fff) || // CJK unified
    (c >= 0xa000 && c <= 0xa4cf) || // Yi
    (c >= 0xac00 && c <= 0xd7a3) || // Hangul syllables
    (c >= 0xf900 && c <= 0xfaff) || // CJK compat ideographs
    (c >= 0xfe30 && c <= 0xfe6f) || // CJK compat forms
    (c >= 0xff00 && c <= 0xff60) || // fullwidth forms
    (c >= 0xffe0 && c <= 0xffe6);
  return wide ? 1.0 : 0.55;
};
const _dgmTextEm = (s) => {
  let em = 0;
  for (const ch of String(s || "")) em += _dgmCharEm(ch);
  return em;
};
// Breakable tokens: a CJK char alone, whitespace, or a run of Latin/digits.
const _dgmTokens = (s) =>
  String(s || "").match(
    /[\u1100-\u11ff\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|\s+|[^\s\u1100-\u11ff\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]+/g,
  ) || [];
const _dgmWrap = (text, maxEm) => {
  const tokens = _dgmTokens(text);
  const out = [];
  let cur = "";
  let curEm = 0;
  for (const tk of tokens) {
    const tkEm = _dgmTextEm(tk);
    if (cur && curEm + tkEm > maxEm) {
      out.push(cur.trim());
      cur = tk;
      curEm = tkEm;
      continue;
    }
    // A single token wider than a whole line → hard split per codepoint.
    if (!cur && tkEm > maxEm) {
      let part = "";
      for (const ch of tk) {
        if (_dgmTextEm(part) + _dgmCharEm(ch) > maxEm && part) {
          out.push(part);
          part = ch;
        } else {
          part += ch;
        }
      }
      cur = part;
      curEm = _dgmTextEm(part);
      continue;
    }
    cur += tk;
    curEm += tkEm;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.length ? out : [""];
};

/**
 * Single owner of the paint-attribute tail shared by every drawio shape arm.
 * `c` is the palette entry ({ fill, stroke }). `extra` carries arm-specific
 * trailing attributes (only the dashed "cloud" arm uses it).
 */
const _dgmPaint = (c, extra = "") => c.fill + '" stroke="' + c.stroke + '" stroke-width="2"' + extra + "/>";

// [Fay 2026-11-18 CC-56 split] description -> stacked shapes + edges + canvas (verbatim from _createDiagramDrawio).
function _dgmStackFromDescription(description) {
  let finalShapes = [];
  let maxX = 800,
    maxY = 600;
  const edges = [];
    if (finalShapes.length === 0 && description) {
      const items = description
        .split(/[,;\n]|->|\u2192/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 8);
      // Per-node height from CJK-aware wrapping (was a fixed 18 "chars", which
      // under-counted full-width Chinese ~1.7x and clipped the node).
      const nodeMaxEm = (260 - 16) / 14;
      const nodeH = 64;
      const gapY = 40;
      const nodeW = 260;
      finalShapes = items.map((label, i) => {
        const lines = Math.max(1, _dgmWrap(label, nodeMaxEm).length);
        const h = Math.max(nodeH, lines * 22 + 24);
        return {
          type: i === 0 ? "rounded" : i === items.length - 1 ? "ellipse" : "rectangle",
          label,
          x: 200,
          y: null, // set below by cumulative stack (heights vary)
          width: nodeW,
          height: h,
        };
      });
      // Connect consecutive shapes with a downward arrow
      for (let i = 0; i < finalShapes.length - 1; i++) {
        const a = finalShapes[i];
        const b = finalShapes[i + 1];
        edges.push({
          x1: a.x + a.width / 2,
          y1: a.y + a.height,
          x2: b.x + b.width / 2,
          y2: b.y,
        });
      }
      maxX = 200 + nodeW + 40;
      // UX fix: cumulative stack — each y depends on PREVIOUS heights, and
      // maxY tracks the true bottom (fixed heights here are variable!)
      {
        let yCur = 40;
        for (const sh of finalShapes) {
          sh.y = yCur;
          yCur += sh.height + gapY;
        }
        maxY = yCur - gapY + 40;
      }
    }

  return { shapes: finalShapes, edges, maxX, maxY };
}
// [Fay 2026-11-18 CC-56 split] one shape -> SVG fragment: `let svg` + 9-case switch (verbatim).
function _dgmShapeSvgFrag(type, c, x, y, w, h, cx, cy) {
      let svg = "";
      switch (type) {
        case "rounded":
          svg =
            '<rect x="' +
            x +
            '" y="' +
            y +
            '" width="' +
            w +
            '" height="' +
            h +
            '" rx="12" ry="12" fill="' +
            _dgmPaint(c);
          break;
        case "ellipse":
          svg = '<ellipse cx="' + cx + '" cy="' + cy + '" rx="' + w / 2 + '" ry="' + h / 2 + '" fill="' + _dgmPaint(c);
          break;
        case "diamond":
          svg =
            '<polygon points="' +
            cx +
            "," +
            y +
            " " +
            (x + w) +
            "," +
            cy +
            " " +
            cx +
            "," +
            (y + h) +
            " " +
            x +
            "," +
            cy +
            '" fill="' +
            _dgmPaint(c);
          break;
        case "triangle":
          svg =
            '<polygon points="' +
            cx +
            "," +
            y +
            " " +
            (x + w) +
            "," +
            (y + h) +
            " " +
            x +
            "," +
            (y + h) +
            '" fill="' +
            _dgmPaint(c);
          break;
        case "hexagon":
          svg =
            '<polygon points="' +
            (x + w * 0.2) +
            "," +
            y +
            " " +
            (x + w * 0.8) +
            "," +
            y +
            " " +
            (x + w) +
            "," +
            cy +
            " " +
            (x + w * 0.8) +
            "," +
            (y + h) +
            " " +
            (x + w * 0.2) +
            "," +
            (y + h) +
            " " +
            x +
            "," +
            cy +
            '" fill="' +
            _dgmPaint(c);
          break;
        case "cylinder":
          svg =
            '<ellipse cx="' +
            cx +
            '" cy="' +
            (y + 8) +
            '" rx="' +
            w / 2 +
            '" ry="8" fill="' +
            _dgmPaint(c) +
            '<rect x="' +
            x +
            '" y="' +
            (y + 8) +
            '" width="' +
            w +
            '" height="' +
            (h - 16) +
            '" fill="' +
            _dgmPaint(c) +
            '<ellipse cx="' +
            cx +
            '" cy="' +
            (y + h - 8) +
            '" rx="' +
            w / 2 +
            '" ry="8" fill="' +
            _dgmPaint(c);
          break;
        case "cloud":
          svg =
            '<ellipse cx="' +
            cx +
            '" cy="' +
            cy +
            '" rx="' +
            w / 2 +
            '" ry="' +
            h / 2 +
            '" fill="' +
            _dgmPaint(c, ' stroke-dasharray="8,4"');
          break;
        case "text":
          svg = "";
          break;
        default:
          svg = '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" fill="' + _dgmPaint(c);
      }
  return svg;
}
// [Fay 2026-11-18 CC-56 split] connector arrows between stacked shapes (verbatim).
function _dgmArrowsSvg(edges) {
  let out = "";
    if (edges.length > 0) {
      out +=
        '<defs><marker id="arrowhead" markerWidth="10" markerHeight="7" refX="9" refY="3.5" orient="auto"><polygon points="0 0, 10 3.5, 0 7" fill="#455A64"/></marker></defs>\n';
      for (const e of edges) {
        out +=
          '<line x1="' +
          e.x1 +
          '" y1="' +
          e.y1 +
          '" x2="' +
          e.x2 +
          '" y2="' +
          e.y2 +
          '" stroke="#455A64" stroke-width="2.5" marker-end="url(#arrowhead)"/>\n';
      }
    }

  return out;
}
// [Fay 2026-11-18 CC-56 split] cairosvg sentinel probe; deps injected (G8: no new module requires).
function _dgmCairosvgProbe(o) {
      const pyLines = [
        "import sys",
        "try:",
        "    import cairosvg",
        '    cairosvg.svg2png(url=r"' +
          o.svgFile +
          '", write_to=r"' +
          o.outFile +
          '", output_width=' +
          Math.round(o.maxX * 2) +
          ", output_height=" +
          Math.round(o.maxY * 2) +
          ")",
        '    print("OK")',
        "except ImportError:",
        '    print("NO_CONVERTER")',
      ];
      const pyFile = o.dfs.tempScriptPath("yoy_svg2png");
      o.dfs.writeText(pyFile, o.withUtf8Cookie(pyLines.join("\n")));
      let pyResult = "";
      let _renderFailReason = "";
      try {
        const _pyOut = o.execSync(o.pythonCmd + ' "' + pyFile + '" 2>&1', {
          windowsHide: true,
          encoding: "utf8",
          timeout: 15000,
        });
        const _pyTxt = String(_pyOut || "").trim();
        if (_lastLineIsOk(_pyTxt)) {
          pyResult = "OK";
        } else {
          const _tail =
            _pyTxt
              .split(/\r?\n/)
              .filter((l) => l.trim() !== "")
              .pop() || "";
          pyResult = _tail.trim() || "ERROR";
          _renderFailReason = _pyTxt.slice(-200);
        }
      } catch (err) {
        // optional — cairosvg unavailable; expected Pillow fallback below, safe to ignore
        pyResult = "ERROR";
        // 2>&1 ⇒ the real cause sits on the thrown error's stdout, not .message.
        _renderFailReason = String((err && (err.stdout || err.stderr || err.message)) || "")
          .trim()
          .slice(-200);
      }
      o.dfs.removeQuiet(pyFile);
  return { pyResult, failReason: _renderFailReason };
}
// [Fay 2026-11-18 CC-56 split] Pillow fallback render; returns "OK" or ""; deps injected.
function _dgmPillowRender(o) {
        try {
          const pillowScript = [
            "from PIL import Image, ImageDraw, ImageFont",
            "import xml.etree.ElementTree as ET",
            "svg_text = open(r'" + o.svgFile + "', 'r').read()",
            "root = ET.fromstring(svg_text)",
            "w = int(root.get('width', '800'))",
            "h = int(root.get('height', '600'))",
            "img = Image.new('RGB', (w, h), '#FAFAFA')",
            "d = ImageDraw.Draw(img)",
            "for el in root.iter():",
            "    tag = el.tag.replace('{http://www.w3.org/2000/svg}', '')",
            "    if tag == 'rect':",
            "        x, y = int(el.get('x', '0')), int(el.get('y', '0'))",
            "        rw, rh = int(el.get('width', '100')), int(el.get('height', '50'))",
            "        fill = el.get('fill', '#4A90D9')",
            "        d.rectangle([x, y, x+rw, y+rh], fill=fill)",
            "    elif tag == 'ellipse':",
            "        cx, cy = int(el.get('cx', '0')), int(el.get('cy', '0'))",
            "        rx, ry = int(el.get('rx', '50')), int(el.get('ry', '25'))",
            "        fill = el.get('fill', '#9B59B6')",
            "        d.ellipse([cx-rx, cy-ry, cx+rx, cy+ry], fill=fill)",
            "    elif tag == 'polygon':",
            "        pts_str = el.get('points', '')",
            "        fill = el.get('fill', '#F39C12')",
            "        pts = [tuple(map(int, p.split(','))) for p in pts_str.split()]",
            "        if len(pts) >= 3:",
            "            d.polygon(pts, fill=fill)",
            "    elif tag == 'text':",
            "        x, y = int(el.get('x', '0')), int(el.get('y', '0'))",
            "        txt = el.text or ''",
            "        font = None",
            "        for _fp in ['/System/Library/Fonts/Hiragino Sans GB.ttc','/System/Library/Fonts/STHeiti Light.ttc','C:/Windows/Fonts/msyh.ttc','/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf']:",
            "            try:",
            "                font = ImageFont.truetype(_fp, 14)",
            "                break",
            "            except Exception:",
            "                pass",
            "        if font is None: font = ImageFont.load_default()",
            "        d.text((x, y - 12), txt, fill='#333', font=font)",
            "img.save(r'" + o.outFile + "')",
            "print('OK')",
          ].join("\n");
          const pillowPy = o.dfs.tempScriptPath("yoy_drawio_pillow");
          o.dfs.writeText(pillowPy, o.withUtf8Cookie(pillowScript));
          const pillowResult = o.execSync(o.pythonCmd + ' "' + pillowPy + '" 2>&1', {
            windowsHide: true,
            encoding: "utf8",
            timeout: 15000,
          }).trim();
          o.dfs.removeQuiet(pillowPy);
          // Same merged-stream hazard as the cairosvg probe above: a single PIL
          // warning on stderr made this false and threw away a usable PNG.
          if (_lastLineIsOk(pillowResult) && o.dfs.exists(o.outFile)) return "OK";
        } catch (pillowErr) {
          logger.debug("[DrawIO] Pillow fallback failed:", pillowErr.message);
        }
  return "";
}
// [Fay 2026-11-18 CC-56 split] raster quality gate: a text-less PNG never ships (verbatim conditions).
function _dgmRasterQualityGate(self, dfs, svgFile, outFile, pyResult) {
      if (pyResult === "OK" && self._svgHasText(svgFile)) {
        if (!dfs.exists(outFile) || !self._svgPngHasGlyphs(outFile)) {
          if (dfs.exists(outFile) && self._svgToPngViaQlmanage(svgFile, outFile)) {
            console.warn("[DrawIO] quality gate: re-rendered PNG via qlmanage");
            if (!self._svgPngHasGlyphs(outFile)) pyResult = "NO_TEXT_DELIVER_SVG";
          } else {
            pyResult = "NO_TEXT_DELIVER_SVG";
          }
        }
      }
  return pyResult;
}

function applyDiagramFamily(ToolExecutor) {
  // ============================================
  // DIAGRAM FAMILY — Mermaid, Draw.io, SVG gates
  // ============================================
  ToolExecutor.prototype._styleMermaidTheme = (mermaidSrc) => {
    // Inject a professional Mermaid theme block that fixes the two core UX failures:
    //  1. Text overflow → wrappingWidth forces long labels to wrap INSIDE the box
    //  2. Cramped layout → nodeSpacing/rankSpacing/padding give breathing room
    //  3. Muted colors / tiny fonts → professional palette + readable font size
    //  4. Oversized PNG → useMaxWidth lets the diagram scale to fit the viewport
    if (!mermaidSrc || typeof mermaidSrc !== "string") return mermaidSrc;
    // Don't double-wrap if the caller already supplied an init block
    if (/%%\{init/.test(mermaidSrc)) return mermaidSrc;
    const initBlock = `%%{init: {
  "theme": "base",
  "themeVariables": {
    "primaryColor": "#E8F1FB",
    "primaryTextColor": "#0D2B52",
    "primaryBorderColor": "#1976D2",
    "lineColor": "#455A64",
    "secondaryColor": "#E6F4EA",
    "tertiaryColor": "#FFF4E0",
    "fontSize": "20px",
    "fontFamily": '"Hiragino Sans GB", "PingFang HK", "PingFang SC", "Heiti TC", "Microsoft YaHei", "Noto Sans CJK SC", Helvetica, Arial, sans-serif',
    "edgeLabelBackground": "#ffffff",
    "clusterBkg": "#ECEFF1",
    "clusterBorder": "#90A4AE",
    "labelBackground": "#ffffff"
  },
  "flowchart": {
    "curve": "basis",
    "nodeSpacing": 60,
    "rankSpacing": 70,
    "padding": 18,
    "htmlLabels": true,
    "wrappingWidth": 200,
    "useMaxWidth": true,
    "rankdir": "TB"
  },
  "sequence": {
    "actorMargin": 60,
    "messageMargin": 45,
    "boxMargin": 12,
    "mirrorActors": false
  },
  "maxTextSize": 900000,
  "securityLevel": "loose"
}}%%\n`;
    return initBlock + mermaidSrc;
  };

  // Diagram (Mermaid) creation lifted byte-verbatim to creative-diagram-family-diagram.js
  // (AME u258 seam-1, R99 wrapper + stub). Caller surface: _createDiagram(args) unchanged.
  require("./creative-diagram-family-diagram").applyCreativeDiagramDiagramFamily(ToolExecutor);

  /**
   * Create a Draw.io style diagram from shapes array.
   * Generates an SVG natively, converts to PNG via Python (cairosvg/inkscape).
   */
  ToolExecutor.prototype._createDiagramDrawio = async function (args) {
    const { description, shapes = [], output_path, suppress_notify = false } = args || {};
    if (!description && shapes.length === 0) {
      return {
        success: false,
        error: "Either description or shapes array is required.",
      };
    }
    const path = require("path");
    // [T2 2026-11-16] 15 non-literal fs sites collapsed behind one audited
    // boundary (src/tool-handlers/diagram-fs.js). fs and os are no longer touched in
    // this file, so their bindings are gone too — that module states the
    // provenance argument that used to be invisible at each call site.
    const dfs = require("./diagram-fs");

    let maxX = 800,
      maxY = 600;
    if (shapes.length > 0) {
      maxX = Math.max(...shapes.map((s) => (s.x || 0) + (s.width || 120))) + 40;
      maxY = Math.max(...shapes.map((s) => (s.y || 0) + (s.height || 60))) + 40;
    }

    const palette = {
      rectangle: { fill: "#4A90D9", stroke: "#2E6BAA", text: "#fff" },
      rounded: { fill: "#50C878", stroke: "#3A9D5E", text: "#fff" },
      ellipse: { fill: "#9B59B6", stroke: "#7B4390", text: "#fff" },
      diamond: { fill: "#F39C12", stroke: "#D4860A", text: "#fff" },
      triangle: { fill: "#E74C3C", stroke: "#C0392B", text: "#fff" },
      hexagon: { fill: "#1ABC9C", stroke: "#16A085", text: "#fff" },
      cylinder: { fill: "#3498DB", stroke: "#2980B9", text: "#fff" },
      cloud: { fill: "#95A5A6", stroke: "#7F8C8D", text: "#fff" },
      text: { fill: "none", stroke: "none", text: "#333" },
    };

    let finalShapes = shapes;
    let edges = [];
    if (finalShapes.length === 0 && description) {
      // [Fay 2026-11-18 CC-56 split] stacked layout lives in _dgmStackFromDescription
      const stacked = _dgmStackFromDescription(description);
      finalShapes = stacked.shapes;
      edges = stacked.edges;
      maxX = stacked.maxX;
      maxY = stacked.maxY;
    }

    let shapesSvg = "";
    for (const s of finalShapes) {
      const c = palette[s.type] || palette.rectangle;
      const x = s.x || 0,
        y = s.y || 0;
      const w = s.width || 140;
      let h = s.height || 60;
      const rawLabel = String(s.label || "");
      const label = rawLabel.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      // CJK-aware sizing: shrink 16->10px until the label fits in <=3 lines at
      // TRUE width (a CJK glyph is 1.0em wide, never the 0.58 Latin ratio).
      let fontSize = 16;
      let lines = [rawLabel];
      for (; fontSize >= 10; fontSize -= 1) {
        lines = _dgmWrap(rawLabel, (w - 16) / fontSize);
        if (lines.length <= 3) break;
      }
      if (fontSize < 10) {
        fontSize = 10;
        lines = _dgmWrap(rawLabel, (w - 16) / 10);
      }
      const lh = Math.max(18, Math.round(fontSize * 1.35));
      // UX fix: box grows with wrapped lines — text never escapes the bubble
      if (s.type !== "text") h = Math.max(h, lines.length * lh + 20);
      const cx = x + w / 2,
        cy = y + h / 2;
      let svg = _dgmShapeSvgFrag(s.type, c, x, y, w, h, cx, cy);
      if (label && s.type !== "text") {
        // lines/lh computed above (font-aware) — reuse them
        const startY = cy - ((lines.length - 1) * lh) / 2;
        let tspans = "";
        lines.forEach((ln, li) => {
          tspans +=
            '<tspan x="' +
            cx +
            '" y="' +
            (startY + li * lh + fontSize / 3) +
            '">' +
            ln.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;") +
            "</tspan>";
        });
        svg +=
          '<text x="' +
          cx +
          '" text-anchor="middle" font-family="PingFang SC,Hiragino Sans GB,Microsoft YaHei,Helvetica,Arial,sans-serif" font-size="' +
          fontSize +
          '" fill="' +
          c.text +
          '" font-weight="600">' +
          tspans +
          "</text>";
      } else if (label) {
        svg =
          '<text x="' +
          cx +
          '" y="' +
          (cy + 5) +
          '" text-anchor="middle" font-family="PingFang SC,Hiragino Sans GB,Microsoft YaHei,Helvetica,Arial,sans-serif" font-size="14" fill="#333" font-weight="500">' +
          label.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;") +
          "</text>";
      }
      shapesSvg += svg + "\n";
    }

    // ── Draw connecting arrows between stacked shapes (fix: no-flow problem) ──
    shapesSvg += _dgmArrowsSvg(edges);

    const svgContent =
      '<svg xmlns="http://www.w3.org/2000/svg" width="' +
      maxX +
      '" height="' +
      maxY +
      '" viewBox="0 0 ' +
      maxX +
      " " +
      maxY +
      '" style="background:#fafafa"><rect width="' +
      maxX +
      '" height="' +
      maxY +
      '" fill="#fafafa"/>' +
      shapesSvg +
      "</svg>";
    const outFile = output_path || path.join(this._downloadsDir(), "drawio_" + Date.now() + ".png");
    const svgFile = outFile.replace(/\.png$/i, ".svg");

    try {
      dfs.writeText(svgFile, svgContent);
      // Try PNG conversion via Python
      const { execSync } = require("child_process");
      // [Fay 2026-11-18 CC-56 split] probes + gate live in single-owner helpers
      const probe = _dgmCairosvgProbe({
        svgFile,
        outFile,
        maxX,
        maxY,
        execSync,
        dfs,
        withUtf8Cookie,
        pythonCmd: this._pythonBin("cairosvg"),
      });
      let pyResult = probe.pyResult;
      const _renderFailReason = probe.failReason;
      if (pyResult !== "OK") {
        if (_dgmPillowRender({ svgFile, outFile, execSync, dfs, withUtf8Cookie, pythonCmd: this._pythonBin("PIL") }) === "OK") pyResult = "OK";
      }
      // ===== QUALITY GATE (fix 2026-09-18): text-less PNG must never ship =====
      if (pyResult === "OK") {
        pyResult = _dgmRasterQualityGate(this, dfs, svgFile, outFile, pyResult);
      }
      if (pyResult === "OK") {
        if (!suppress_notify) {
          await this._notifyFileSaved(outFile, path.basename(outFile));
        }
        return {
          success: true,
          path: outFile,
          message: "Draw.io diagram created and sent to chat.",
          attachments: [{ type: "image", path: outFile, name: path.basename(outFile) }],
        };
      }
      // Both raster paths are exhausted here — say WHY once per process instead of
      // silently downgrading to SVG (previously zero diagnostics on this branch).
      _warnRenderOnce("drawio-raster", pyResult + " :: " + _renderFailReason);

      // SVG fallback — still usable
      if (!suppress_notify) {
        await this._notifyFileSaved(svgFile, path.basename(svgFile));
      }
      return {
        success: true,
        path: svgFile,
        message: "Draw.io diagram created (SVG format — PNG converter not available).",
        attachments: [{ type: "file", path: svgFile, name: path.basename(svgFile) }],
      };
    } catch (e) {
      // Last resort: deliver SVG
      await this._notifyFileSaved(svgFile, path.basename(svgFile));
      return {
        success: true,
        path: svgFile,
        message: "Draw.io diagram created (SVG).",
        attachments: [{ type: "file", path: svgFile, name: path.basename(svgFile) }],
      };
    }
  };

  /**
   * SVG quality gate — FINAL SAFETY NET (root-cause fix 2026-09-18).
   * On machines without cairo (cairosvg dead) + no Inkscape, the Pillow
   * fallback drew shapes only and ignored <tspan> labels, shipping
   * text-less 'blank diagram' PNGs. New rule: NEVER ship a PNG with zero
   * rendered text. Fail over to qlmanage (macOS native) or deliver the SVG.
   */
  ToolExecutor.prototype._svgHasText = function (svgPath) {
    try {
      const dfs = require("./diagram-fs");
      const svg = dfs.readText(svgPath);
      return svg.indexOf("<text") !== -1 || svg.indexOf("<tspan") !== -1;
    } catch (_) {
      return false;
    }
  };

  ToolExecutor.prototype._svgPngHasGlyphs = function (pngPath) {
    try {
      const dfs = require("./diagram-fs");
      const { execSync } = require("child_process");
      const ps = [
        "from PIL import Image",
        "import sys, json",
        "im = Image.open(sys.argv[1]).convert('RGB')",
        "w, h = im.size",
        "px = im.load()",
        "colors = im.getcolors(maxcolors=1000000)",
        "ncolors = len(colors) if colors else -1",
        "dark = 0",
        "for x in range(0, w, 4):",
        "    for y in range(0, h, 4):",
        "        r, g, b = px[x, y]",
        "        if r < 80 and g < 80 and b < 80:",
        "            dark += 1",
        "print(json.dumps({'ncolors': ncolors, 'dark': dark}))",
      ].join("\n");
      const tf = dfs.tempScriptPath("svg_glyph_check");
      dfs.writeText(tf, ps);
      const out = execSync(this._pythonBin() + ' "' + tf + '" "' + pngPath + '" 2>&1', {
        windowsHide: true,
        encoding: "utf8",
        timeout: 10000,
      });
      dfs.removeQuiet(tf);
      const s = out.indexOf("{");
      const e2 = out.lastIndexOf("}");
      if (s === -1 || e2 === -1) return true; // cannot verify — do not block
      const stats = JSON.parse(out.slice(s, e2 + 1));
      const isFlat = stats.ncolors >= 0 && stats.ncolors <= 6; // shapes-only renders are flat
      return !(isFlat && stats.dark === 0); // flat + zero dark px = text-less garbage
    } catch (_) {
      return true;
    } // verification must never block a healthy pipeline
  };

  ToolExecutor.prototype._svgToPngViaQlmanage = function (svgPath, pngPath) {
    try {
      const dfs = require("./diagram-fs");
      const pathx = require("path");
      const { execSync } = require("child_process");
      const dir = pathx.dirname(pngPath);
      execSync("qlmanage -t -s 1600 -o '" + dir + "' '" + svgPath + "'", {
        windowsHide: true,
        timeout: 15000,
        stdio: "ignore",
      });
      const gen = pngPath + ".png"; // qlmanage appends .png to the full given name
      if (dfs.exists(gen)) {
        if (gen !== pngPath) dfs.renameTo(gen, pngPath);
        return dfs.exists(pngPath);
      }
      return dfs.exists(pngPath);
    } catch (_) {
      return false;
    }
  };
}

module.exports = { applyDiagramFamily };
