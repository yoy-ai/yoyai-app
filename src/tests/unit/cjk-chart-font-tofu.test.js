/**
 * CJK tofu regression guard (2026-10-24)
 * Root cause: Chart.js default font.family is
 * "'Helvetica Neue', 'Helvetica', 'Arial', sans-serif". Skia (@napi-rs/canvas)
 * has NO browser-style per-glyph fallback — it resolves the first match
 * (Helvetica), which has no CJK coverage, and draws .notdef for every Chinese
 * codepoint. Every generated chart therefore rendered Chinese labels as ◻ boxes.
 *
 * These tests FAIL if the chart renderer ever again draws CJK text with a
 * Helvetica/Arial-only stack.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const CANVAS_PATH = path.join(REPO, "node_modules/@napi-rs/canvas");

const CJK_SAFE =
  /Hiragino Sans GB|Heiti TC|Heiti SC|Songti|Arial Unicode|Microsoft YaHei|Microsoft JhengHei|DengXian|SimHei|Noto Sans( CJK)?|Source Han|WenQuanYi|YOY CJK/i;

describe("CJK chart font (tofu boxes regression)", () => {
  let recorded = [];
  // bounded trail for the ctx-tagging failure path (max 3 lines per run)
  let tagFailures = 0;
  let te;
  const outDir = path.join(os.tmpdir(), "yoy-cjk-font-test");

  beforeAll(() => {
    fs.mkdirSync(outDir, { recursive: true });
    let napi;
    try {
      napi = require(CANVAS_PATH);
    } catch (e) {
      napi = null;
    }
    if (napi && napi.createCanvas) {
      const origCreate = napi.createCanvas;
      napi.createCanvas = function (w, h) {
        const cv = origCreate(w, h);
        const origGet = cv.getContext.bind(cv);
        Object.defineProperty(cv, "getContext", {
          configurable: true,
          writable: true,
          value: function (type) {
            const ctx = origGet(type);
            if (type !== "2d" || ctx.__cjkSpy) return ctx;
            try {
              ctx.__cjkSpy = true;
            } catch (err) {
              // Without the tag the spy is re-installed on every getContext and
              // recorded[] can stay empty — surface WHY instead of failing blind.
              if (tagFailures < 3) {
                tagFailures++;
                console.error(
                  "[cjk-tofu] ctx.__cjkSpy tag rejected, spy not installed: " +
                    String((err && err.message) || err).slice(0, 200),
                );
              }
            }
            const origFill = ctx.fillText.bind(ctx);
            ctx.fillText = function (t, x, y, ...rest) {
              if (typeof t === "string" && /[\u3400-\u9fff]/.test(t)) {
                recorded.push({ text: t, font: ctx.font });
              }
              return origFill(t, x, y, ...rest);
            };
            return ctx;
          },
        });
        return cv;
      };
    }
    const { applyCreativePythonTools } = require(path.join(REPO, "src/tool-handlers/creative-python-tools.js"));
    class FakeTE {}
    FakeTE.prototype._downloadsDir = () => outDir;
    FakeTE.prototype._notifyFileSaved = async () => {};
    FakeTE.prototype._pythonBin = () => "python3";
    FakeTE.prototype._appCtrl = () => ({ scan: async () => ({}) });
    applyCreativePythonTools(FakeTE);
    te = new FakeTE();
  });

  it("renders every CJK label with a CJK-capable font family (never Helvetica/Arial)", async () => {
    recorded = [];
    const res = await te._createChart({
      chart_type: "bar",
      title: "營業額增長率 嘅百分比 測試",
      data: {
        labels: ["第一季", "第二季", "第三季", "第四季"],
        datasets: [
          { label: "收入（萬元）", data: [120, 180, 240, 300] },
          { label: "支出（萬元）", data: [80, 110, 150, 190] },
        ],
      },
      style: "professional",
      suppress_notify: true,
      dedup: false, // deterministic test render — must bypass the 2026-11-05 dedup gate
    });
    expect(res.success).toBe(true);
    expect(recorded.length).toBeGreaterThan(0);

    const fonts = [...new Set(recorded.map((r) => r.font))];
    const unsafe = fonts.filter((f) => !CJK_SAFE.test(f));
    expect(unsafe).toEqual([]);
  }, 60000);

  it("ships a source-level CJK resolver wired into chart defaults", () => {
    // [C513 re-pin] chart family extracted to creative-python-chart-family.js (verbatim) — read both halves
    const src =
      fs.readFileSync(path.join(REPO, "src/tool-handlers/creative-python-tools.js"), "utf8") +
      fs.readFileSync(path.join(REPO, "src/tool-handlers/creative-python-chart-family.js"), "utf8");
    expect(src).toContain("_resolveChartCjkFont");
    expect(src).toContain("Chart.defaults.font.family = CJK_FONT");
    // every per-element font object must carry the family
    expect(src).toContain("family: CJK_FONT");
    // the resolver must verify glyph coverage against the .notdef hash
    expect(src).toContain("_familyCoversCjk");
  });
});
