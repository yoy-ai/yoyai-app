// creative-python-chart-family.js — chart / presentation / pdf family
// Extracted verbatim from creative-python-tools.js (AME C511).
// Same-directory extraction — all relative requires resolve identically.
// Applied from within applyCreativePythonTools (caller surface unchanged).
// Methods: _createChart / _createPresentation / _createPdf
// Band-only helpers: _resolveChartCanvasEngine / _glyphHash /
//   _familyCoversCjk / _resolveChartCjkFont + CJK font consts + caches
// Office family (_createPresentation/_createPdf) extracted to
// creative-python-office-family.js (AME C638). Chart family remains here.

// W1114 (2026-11-14): every keep-going catch leaves a bounded trail — one line
// per site, once per process. Probe chains (canvas engine, CJK font) stay
// quiet on repeat; the dedup-gate site keeps its full inline console.warn
// (W1110 precedent) so dedup misses stay visible on every occurrence.
// [debt 2026-11-16] duplicate trio (Set + emitter + inline msg extraction) ->
// shared owner. One bounded warn per site, once per process; output byte-identical.
const { makeWarnOnce, emsg } = require("../tools/warn-once-owner");
const _chartWarn = makeWarnOnce("chart-family");
const _warnOnce = (code, err) => _chartWarn(code, err ? `${code} (${emsg(err)})` : code);

let _safeStem;
try {
  ({ safeStem: _safeStem } = require("../runtime/filename-safe"));
} catch (e) {
  // expected: filename-safe helper absent — conservative inline stem fallback
  _safeStem = (n, f) => String(n || f || "file");
  _warnOnce("W1114-W1 filename-safe absent, inline stem stand-in", e);
}
const { applyCreativePythonOfficeFamily } = require("./creative-python-office-family");

function applyCreativePythonChartFamily(ToolExecutor, deps = {}) {
  // ── create_chart (chartjs-node-canvas — pure Node.js, no Python) ──
  // ── Chart canvas engine resolver ──
  // RESILIENCE: a single missing/mismatched native module must never break
  // chart rendering again. Lazy, cached, ordered by quality:
  //   @napi-rs/canvas (no GLib dep) -> skia-canvas -> actionable error.
  let __chartCanvasEngine = null;
  function _resolveChartCanvasEngine() {
    if (__chartCanvasEngine) return __chartCanvasEngine;
    try {
      const { createCanvas } = require("@napi-rs/canvas");
      __chartCanvasEngine = {
        name: "@napi-rs/canvas",
        create: (w, h) => createCanvas(w, h),
        toBuffer: async (c) => c.toBuffer("image/png"),
      };
      return __chartCanvasEngine;
    } catch (_) {
      // expected: @napi-rs/canvas missing — skia-canvas tried next
      _warnOnce("W1114-W2 @napi-rs/canvas absent — skia-canvas tried next", _);
    }
    try {
      const { Canvas } = require("skia-canvas");
      __chartCanvasEngine = {
        name: "skia-canvas",
        create: (w, h) => new Canvas(w, h),
        toBuffer: async (c) => await c.toBuffer("png"),
      };
      return __chartCanvasEngine;
    } catch (_) {
      // expected: skia-canvas also missing — actionable error thrown below
      _warnOnce("W1114-W3 skia-canvas also absent — engine error thrown below", _);
    }
    throw new Error("No chart canvas engine installed. Fix: cd ~/YOY/source && npm install @napi-rs/canvas");
  }

  // ── CJK-SAFE FONT RESOLVER (root-cause fix 2026-10-24) ──────────────────────
  // BUG: Chart.js defaults to font.family = "'Helvetica Neue', Helvetica, Arial,
  // sans-serif". Skia (@napi-rs/canvas) does NOT perform browser-style per-glyph
  // fallback: it resolves the FIRST family it can match (Helvetica), which has no
  // CJK glyphs, and draws .notdef for every Chinese codepoint. Every generated
  // chart therefore rendered Chinese labels as tofu boxes.
  // Measured proof: 24px "'Helvetica Neue',Helvetica,Arial" -> a 4-char CJK string
  // measures 12px/glyph (.notdef width); "Hiragino Sans GB" / "Heiti TC" measure
  // the correct 24px/glyph full-width advance.
  // FIX: resolve ONE installed family that PROVABLY covers CJK + Cantonese glyphs
  // (each probe glyph hash compared against the .notdef hash), force it on
  // Chart.js defaults and on every per-element font object.
  const CJK_FONT_CANDIDATES = [
    // macOS
    "Hiragino Sans GB",
    "Heiti TC",
    "Heiti SC",
    "Songti TC",
    "Arial Unicode MS",
    // Windows
    "Microsoft YaHei",
    "Microsoft JhengHei",
    "DengXian",
    "SimHei",
    // Linux
    "Noto Sans CJK SC",
    "Noto Sans CJK TC",
    "Noto Sans SC",
    "Source Han Sans SC",
    "WenQuanYi Micro Hei",
  ];
  const CJK_FONT_FILES = [
    "/System/Library/Fonts/Hiragino Sans GB.ttc",
    "/System/Library/Fonts/STHeiti Medium.ttc",
    "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
    "C:/Windows/Fonts/msyh.ttc",
    "C:/Windows/Fonts/simhei.ttf",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc",
  ];
  const CJK_PROBE = "嚓喺咗唔係冇嘐啲佢睇噉咁哋嘢圖表營業額增長率百分比測試粵語繁體中文";
  let __cjkFontCache = null;

  function _glyphHash(engine, family, ch) {
    const S = 48;
    const cv = engine.create(S, S);
    const ctx = cv.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, S, S);
    ctx.fillStyle = "#000";
    ctx.font = '32px "' + family + '"';
    ctx.textBaseline = "top";
    ctx.fillText(ch, 2, 2);
    const img = ctx.getImageData(0, 0, S, S).data;
    let h = 0;
    for (let i = 0; i < img.length; i += 4) h = (h * 31 + (img[i] < 128 ? 1 : 0)) >>> 0;
    return h;
  }

  function _familyCoversCjk(engine, family) {
    try {
      const notdef = _glyphHash(engine, family, "\uE000"); // PUA = guaranteed .notdef
      for (const ch of CJK_PROBE) {
        if (_glyphHash(engine, family, ch) === notdef) return false;
      }
      return true;
    } catch (_) {
      // expected: glyph probe beyond engine surface — family treated as not CJK-covering
      _warnOnce("W1114-W4 glyph probe failed — family rejected", _);
      return false;
    }
  }

  function _resolveChartCjkFont(engine) {
    if (__cjkFontCache) return __cjkFontCache;
    let families = [];
    try {
      const napi = require("@napi-rs/canvas");
      if (napi.GlobalFonts && Array.isArray(napi.GlobalFonts.families)) {
        families = napi.GlobalFonts.families.map((f) => f.family);
      }
    } catch (_) {
      // expected: @napi-rs absent — skia-canvas FontLibrary introspection tried next
      _warnOnce("W1114-W5 @napi-rs absent — skia-canvas FontLibrary tried next", _);
      try {
        const sk = require("skia-canvas");
        if (sk.FontLibrary) families = sk.FontLibrary.families || [];
      } catch (_) {
        // expected: no engine font introspection — family scan skipped, font-file registration below
        _warnOnce("W1114-W6 no engine font introspection — family scan skipped", _);
      }
    }
    const has = (n) => families.some((f) => String(f).toLowerCase() === n.toLowerCase());
    for (const fam of CJK_FONT_CANDIDATES) {
      if (!has(fam)) continue;
      if (_familyCoversCjk(engine, fam)) {
        __cjkFontCache = fam;
        return fam;
      }
    }
    // Not installed under a known family name - register a font file directly.
    try {
      const napi = require("@napi-rs/canvas");
      const boundary = require("../runtime/util/boundary-fs");
      if (napi.GlobalFonts && typeof napi.GlobalFonts.registerFromPath === "function") {
        for (const fp of CJK_FONT_FILES) {
          if (!boundary.exists(fp)) continue;
          const alias = "YOY CJK Sans";
          try {
            napi.GlobalFonts.registerFromPath(fp, alias);
            if (_familyCoversCjk(engine, alias)) {
              __cjkFontCache = alias;
              return alias;
            }
          } catch (_) {
            // expected: one font file failed to register — remaining candidate files still tried
            _warnOnce("W1114-W7 font file failed to register — trying remaining candidates", _);
          }
        }
      }
    } catch (_) {
      // optional: napi-rs absent — font-file registration skipped, sans-serif last resort below
      _warnOnce("W1114-W8 font-file registration skipped — sans-serif last resort", _);
    }
    __cjkFontCache = "sans-serif"; // last resort - still resolves a CJK-capable default
    return __cjkFontCache;
  }

  ToolExecutor.prototype._createChart = async function (args) {
    const { chart_type, title, data, style = "professional", output_path, suppress_notify = false } = args || {};
    if (!chart_type || !title || !data)
      return {
        success: false,
        error: "chart_type, title, and data are required.",
      };

    // ── [2026-11-05 G2] Deliverable dedup — same pre-flight gate as create_document ──
    // Short window (15 min): catches storm-scale same-session regeneration
    // (tokyo-storm duplicate PNGs) without blocking legit chart iteration later
    // in the day. Escape hatch: dedup:false.
    if (args?.dedup !== false) {
      try {
        const { check: _dedupCheck } = require("../runtime/deliverable-manifest.js");
        const gate = _dedupCheck({
          title,
          dedupHours: 0.25,
          outPath: output_path
            ? require("path").resolve(output_path.replace(/^~(?=$|[\/\\])/, require("os").homedir()))
            : undefined,
        });
        if (gate.action === "reuse") {
          return {
            success: true,
            deduped: true,
            reused: true,
            path: gate.existingPath,
            message: `📊 ${gate.message}`,
            attachments: [],
          };
        }
      } catch (_) {
        // best-effort: dedup must never block chart creation — leave a trail
        console.warn(`[chart] deliverable-dedup check unavailable, proceeding: ${_.message || _}`);
      }
    }

    const p = require("path");
    const boundary = require("../runtime/util/boundary-fs");
    const os = require("os");
    const outDir = this._downloadsDir();
    const safeName = _safeStem(title, "chart");
    const outFile = output_path
      ? (() => {
          const r = p.resolve(output_path.replace(/^~(?=$|[/\\])/, os.homedir()));
          return r.toLowerCase().endsWith(".png") ? r : r + ".png";
        })()
      : // STALE-CHART FIX (2026-10-18): title-only filename overwrote the previous PNG,
        // so old documents kept rendering a stale chart. Always mint a unique file.
        p.join(outDir, `${safeName}-${Date.now().toString(36)}.png`);
    if (output_path) boundary.mkdirp(p.dirname(outFile));

    try {
      // Render with chart.js + @napi-rs/canvas (Skia) instead of
      // chartjs-node-canvas/node-canvas. node-canvas bundles its own libgio
      // (GNotificationCenterDelegate), which collides with sharp's bundled
      // libvips at the ObjC runtime level when both load in one process.
      // @napi-rs/canvas has no GLib dependency and ships prebuilt N-API binaries.
      const engine = _resolveChartCanvasEngine();
      const { Chart, registerables } = require("chart.js");
      Chart.register(...registerables);
      // CJK tofu fix: Skia has no per-glyph fallback, so the CSS-style default
      // stack ('Helvetica Neue', Helvetica, Arial) drew boxes for every Chinese
      // glyph. Force a single proven CJK-capable family everywhere.
      const CJK_FONT = _resolveChartCjkFont(engine);
      try {
        Chart.defaults.font.family = CJK_FONT;
      } catch (_) {
        // optional: older chart.js without defaults.font — per-element fonts still applied below
        _warnOnce("W1114-W9 chart.js without defaults.font — per-element fonts applied", _);
      }

      // ── Color palettes per style ──
      const PALETTES = {
        professional: {
          bg: [
            "#0D47A1",
            "#1A237E",
            "#1565C0",
            "#42A5F5",
            "#0288D1",
            "#0277BD",
            "#0097A7",
            "#00838F",
            "#006064",
            "#263238",
          ],
          border: "#0D47A1",
          canvasBg: "#FFFFFF",
          textColor: "#212121",
          gridColor: "#E0E0E0",
        },
        modern: {
          bg: ["#6366F1", "#8B5CF6", "#EC4899", "#F59E0B", "#10B981", "#3B82F6", "#EF4444", "#14B8A6"],
          border: "#6366F1",
          canvasBg: "#FFFFFF",
          textColor: "#1F2937",
          gridColor: "#F3F4F6",
        },
        minimal: {
          bg: ["#374151", "#6B7280", "#9CA3AF", "#D1D5DB", "#4B5563", "#1F2937", "#111827", "#E5E7EB"],
          border: "#374151",
          canvasBg: "#FFFFFF",
          textColor: "#111827",
          gridColor: "#F9FAFB",
        },
        vivid: {
          bg: ["#FF1744", "#00E676", "#2979FF", "#FFD600", "#00BCD4", "#FF9100", "#00BFA5", "#F50057"],
          border: "#FF1744",
          canvasBg: "#FFFFFF",
          textColor: "#212121",
          gridColor: "#E0E0E0",
        },
        dark: {
          bg: ["#4FC3F7", "#FF8A65", "#81C784", "#FFD54F", "#E57373", "#BA68C8", "#4DD0E1", "#AED581"],
          border: "#4FC3F7",
          canvasBg: "#1E1E1E",
          textColor: "#E0E0E0",
          gridColor: "#333333",
        },
      };
      const theme = PALETTES[style] || PALETTES.professional;

      // ── Smart sizing + high-DPI rendering (UI quality fix) ──
      // Base canvas is 800x500. On high-DPI/retina displays and when embedded
      // into reports, a 1x PNG renders soft/blurry. Render at 2x the logical
      // size (i.e. double the canvas backing dimensions) for crisp output —
      // chartjs-node-canvas v5 exports at the exact canvas size with
      // responsive:false, so doubling width/height gives a 2x-resolution PNG.
      // Also auto-grow canvas width for charts with many labels so text never
      // crowds/overlaps.
      const nLabels = (data.labels || []).length;
      const logicalW = nLabels > 10 ? Math.min(nLabels * 70, 2000) : 800;
      const logicalH = 500 + (nLabels > 10 ? 40 : 0);
      const DPR = 2; // high-DPI multiplier for retina-sharp output
      const width = Math.max(800, logicalW) * DPR;
      const height = logicalH * DPR;
      // UX fix: fonts/padding must scale with DPR, else text reads at 50% size
      // when the 2x PNG is downscaled to fit chat/Telegram width (~800px)
      const fsz = (n) => Math.round(n * DPR); // font scaler
      const _canvas = engine.create(width, height);
      const _ctx = _canvas.getContext("2d");
      // Replicate chartjs-node-canvas's backgroundColour by filling first
      _ctx.fillStyle = theme.canvasBg;
      _ctx.fillRect(0, 0, width, height);

      const labels = data.labels || [];
      const datasets = (data.datasets || []).map((ds, i) => {
        const isPie = ["pie", "doughnut", "polar"].includes(chart_type);
        const baseConfig = {
          label: ds.label || `Dataset ${i + 1}`,
          data: ds.data || [],
          backgroundColor: isPie ? theme.bg.slice(0, (ds.data || []).length) : theme.bg[i % theme.bg.length],
          borderColor: ds.borderColor || theme.border,
          borderWidth: 2 * DPR,
        };

        // Type-specific overrides
        if (chart_type === "line" || chart_type === "area") {
          baseConfig.fill = chart_type === "area";
          baseConfig.tension = 0.3;
          baseConfig.pointRadius = 4 * DPR;
          baseConfig.pointBackgroundColor = theme.border;
        }
        if (chart_type === "scatter") {
          baseConfig.pointRadius = 6 * DPR;
          baseConfig.pointBackgroundColor = theme.bg[i % theme.bg.length];
        }
        if (chart_type === "bar" || chart_type === "horizontal_bar") {
          baseConfig.borderRadius = 4 * DPR;
        }
        return baseConfig;
      });

      // Map chart_type to Chart.js type
      const typeMap = {
        bar: "bar",
        line: "line",
        pie: "pie",
        doughnut: "doughnut",
        scatter: "scatter",
        area: "line",
        radar: "radar",
        polar: "polarArea",
        horizontal_bar: "bar",
      };
      const cjsType = typeMap[chart_type] || "bar";

      const config = {
        type: cjsType,
        data: { labels, datasets },
        options: {
          responsive: false,
          indexAxis: chart_type === "horizontal_bar" ? "y" : "x",
          plugins: {
            title: {
              display: true,
              text: title,
              color: theme.textColor,
              font: { size: fsz(18), weight: "bold", family: CJK_FONT },
              padding: { top: fsz(10), bottom: fsz(20) },
            },
            legend: {
              display: datasets.length > 1 || ["pie", "doughnut", "polar"].includes(chart_type),
              labels: { color: theme.textColor, font: { size: fsz(12), family: CJK_FONT } },
            },
          },
          scales: ["pie", "doughnut", "polar", "radar"].includes(chart_type)
            ? {}
            : {
                x: {
                  ticks: { color: theme.textColor, font: { size: fsz(12), family: CJK_FONT } },
                  grid: { color: theme.gridColor },
                },
                y: {
                  ticks: { color: theme.textColor, font: { size: fsz(12), family: CJK_FONT } },
                  grid: { color: theme.gridColor },
                  beginAtZero: true,
                },
              },
        },
      };

      // chartjs-node-canvas forced responsive:false + animation:false internally;
      // replicate that so chart.js renders in a single synchronous pass (no DOM).
      const _chartConfig = Object.assign({}, config, {
        options: Object.assign({}, config.options, {
          responsive: false,
          animation: false,
        }),
      });
      const _chart = new Chart(_ctx, _chartConfig);
      _chart.draw();
      const imageBuffer = await engine.toBuffer(_canvas);
      boundary.write(outFile, imageBuffer);

      // Push to chatroom/Telegram (skip when embedding into a DOCX/report)
      if (!suppress_notify) {
        await this._notifyFileSaved(outFile, p.basename(outFile));
      }

      const filePath = outFile.replace(new RegExp(`^${os.homedir()}`), "~");
      // [2026-11-05 G2] record for cross-session deliverable dedup
      try {
        const { record: _dedupRecord } = require("../runtime/deliverable-manifest.js");
        _dedupRecord({ title, filePath, source: "create_chart" });
      } catch (_) {
        // best-effort: dedup manifest record — chart already saved, must not fail the return
        _warnOnce("W1114-W10 dedup manifest record failed — chart already saved", _);
      }
      return {
        success: true,
        path: filePath,
        verified: true,
        outcome: "saved",
        message: `📊 Chart saved → ${p.basename(outFile)}`,
        attachments: [
          {
            type: "image",
            path: outFile,
            name: p.basename(outFile),
            mimeType: "image/png",
          },
        ],
      };
    } catch (e) {
      return { success: false, error: "create_chart error: " + e.message };
    }
  };
  applyCreativePythonOfficeFamily(ToolExecutor, deps);
}

module.exports = { applyCreativePythonChartFamily };
