/**
 * chart-cjk-glyph.test.js — CJK-TOFU REGRESSION GUARD
 *
 * BUG (reported repeatedly, fixed 2026-10-24 / commit ac89309b):
 * every create_chart render showed boxes instead of CJK text because the
 * Skia canvas engine (@napi-rs/canvas) had NO CJK font registered and
 * chart.js defaulted to a Helvetica stack with zero CJK glyphs.
 *
 * This test renders a real chart through the production handler and then
 * compares glyph bitmaps. Tofu produces N IDENTICAL boxes; correct CJK
 * produces N DISTINCT shapes. It fails loudly if the registration ever
 * regresses (engine swap, font path change, chart.js upgrade).
 *
 * Run: node src/tests/chart-cjk-glyph.test.js
 */
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.join(__dirname, "..", "..");

(async () => {
  const { applyCreativePythonTools } = require(path.join(ROOT, "src/tool-handlers/creative-python-tools"));
  const { ensureChartCjkFonts } = require(path.join(ROOT, "src/runtime/canvas-cjk-fonts"));
  const { createCanvas, loadImage } = require("@napi-rs/canvas");

  const reg = ensureChartCjkFonts({ create: (w, h) => createCanvas(w, h) });
  assert(reg && reg.ok, "CJK font registration must succeed on this platform");
  assert(reg.family && reg.family.indexOf("YOY CJK") !== -1, "registered family must lead with the CJK alias");

  class TE {}
  TE.prototype._downloadsDir = () => os.tmpdir();
  applyCreativePythonTools(TE);

  const out = path.join(os.tmpdir(), "cjk-glyph-test-" + Date.now() + ".png");
  const res = await new TE()._createChart({
    chart_type: "bar",
    title: "\u9999\u6e2f\u5e02\u5834\u5b63\u5ea6\u71df\u696d\u984d\u6e2c\u8a66",
    data: {
      labels: ["\u7b2c\u4e00\u5b63", "\u7b2c\u4e8c\u5b63", "\u7b2c\u4e09\u5b63", "\u7b2c\u56db\u5b63"],
      datasets: [{ label: "\u71df\u696d\u984d", data: [120, 185, 160, 210] }],
    },
    style: "professional",
    output_path: out,
    suppress_notify: true,
  });
  assert(res && res.success, "chart render failed: " + JSON.stringify(res));

  const img = await loadImage(out);
  const W = img.width;
  const H = img.height;
  const cv = createCanvas(W, H);
  const ctx = cv.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, W, H);
  ctx.drawImage(img, 0, 0);
  const d = ctx.getImageData(0, 0, W, H).data;

  const ink = (x, y) => {
    const i = (y * W + x) * 4;
    return d[i + 3] > 40 && 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2] < 170;
  };

  const rowInk = [];
  for (let y = 0; y < Math.min(200, H); y++) {
    let c = 0;
    for (let x = 0; x < W; x++) if (ink(x, y)) c++;
    rowInk.push(c);
  }
  let densest = 0;
  for (let y = 1; y < rowInk.length; y++) if (rowInk[y] > rowInk[densest]) densest = y;
  assert(rowInk[densest] > 5, "chart title text must be present in the render");

  const y0 = Math.max(0, densest - 18);
  const y1 = Math.min(H, densest + 18);
  const cols = [];
  for (let x = 0; x < W; x++) {
    let c = 0;
    for (let y = y0; y < y1; y++) if (ink(x, y)) c++;
    cols.push(c);
  }
  const segs = [];
  let s = -1;
  for (let x = 0; x < W; x++) {
    if (cols[x] > 0 && s < 0) s = x;
    else if (cols[x] === 0 && s >= 0) {
      if (x - s >= 2) segs.push([s, x - 1]);
      s = -1;
    }
  }
  if (s >= 0) segs.push([s, W - 1]);

  const shapes = segs.map((ab) => {
    const a = ab[0];
    const b = ab[1];
    let bits = "";
    for (let y = y0; y < y1; y++) for (let x = a; x <= b; x++) bits += ink(x, y) ? "1" : "0";
    return crypto.createHash("md5").update(bits).digest("hex").slice(0, 6);
  });
  const uniq = new Set(shapes).size;

  console.log("[chart-cjk] components=" + segs.length + " uniqueShapes=" + uniq + " font=" + reg.source);

  assert(segs.length >= 8, "expected >=8 glyph components in title, got " + segs.length);
  assert(uniq > 2, "TOFU DETECTED: " + segs.length + " glyphs but only " + uniq + " unique shape(s)");

  fs.unlinkSync(out);
  console.log("PASS chart-cjk-glyph: CJK renders correctly (no tofu)");
})().catch((e) => {
  console.error("FAIL chart-cjk-glyph:", e.message);
  throw e;
});
