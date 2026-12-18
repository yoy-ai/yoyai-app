/**
 * lgpl-canvas-removal.test.js — RED-first pin for the LGPL node-canvas removal.
 *
 * Row (2026-11-30 dispatch): node-canvas (MIT wrapper, STATICALLY embeds
 * Cairo = LGPL-2.1) + chartjs-node-canvas were declared dependencies, so the
 * LGPL-licensed native build shipped inside the signed DMG. Static linking
 * of LGPL obliges relinkable object files / source — the one component where
 * "dynamic linking, fine" does not hold. Both are removed; @napi-rs/canvas
 * (MIT, Skia) takes over BOTH call paths.
 *
 * Pins:
 *   C1  document.js requires @napi-rs/canvas, NOT canvas (PDF→PNG path)
 *   C2  package.json declares neither canvas nor chartjs-node-canvas
 *   C3  guard BANNED list covers canvas + chartjs-node-canvas (deps layer)
 *   C4  guard FAILS when canvas is physically present (node_modules teeth)
 *   C5  PDF path: renderPdfPages-equivalent — 2-page PDF renders real PNGs
 *       (signature + non-zero dims) through @napi-rs/canvas + pdfjs
 *   C6  chart path: exact-dimension PNG with valid signature (chart.js +
 *       @napi-rs/canvas, the post-swap renderer)
 *   C7  creative-python-chart-family never requires chartjs-node-canvas
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const REPO = path.resolve(__dirname, "..", "..", "..");
const DOC_JS = path.join(REPO, "src/runtime/sdk/attachment-content/document.js");
const GUARD = path.join(REPO, "scripts", "gpl-bundle-guard.js");

function pngInfo(buf) {
  const sig = buf.slice(0, 8).toString("hex");
  if (sig !== "89504e470d0a1a0a") throw new Error("not a PNG (sig=" + sig + ")");
  return { sig, w: buf.readUInt32BE(16), h: buf.readUInt32BE(20), size: buf.length };
}

describe("LGPL canvas removal (C1-C7)", () => {
  it("C1: document.js swaps node-canvas for @napi-rs/canvas", () => {
    const src = fs.readFileSync(DOC_JS, "utf8");
    expect(src).toContain('require("@napi-rs/canvas")');
    expect(src).not.toMatch(/require\(["']canvas["']\)/);
  });

  it("C2: package.json declares neither canvas nor chartjs-node-canvas", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8"));
    for (const t of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
      const tbl = pkg[t] || {};
      expect(tbl["canvas"], `${t}.canvas`).toBeUndefined();
      expect(tbl["chartjs-node-canvas"], `${t}.chartjs-node-canvas`).toBeUndefined();
    }
  });

  it("C3: guard BANNED list bans canvas + chartjs-node-canvas", () => {
    const src = fs.readFileSync(GUARD, "utf8");
    expect(src).toContain('{ name: "canvas"');
    expect(src).toContain('{ name: "chartjs-node-canvas"');
  });

  it("C4: guard FAILS when canvas is physically present (teeth)", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lgpl-teeth-"));
    fs.mkdirSync(path.join(tmp, "node_modules", "canvas"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "node_modules", "canvas", "index.js"), "module.exports={}");
    fs.writeFileSync(
      path.join(tmp, "package.json"),
      JSON.stringify({ name: "fake", version: "0.0.0", dependencies: { chartjs: "1" } }),
    );
    let rc = 0;
    let out = "";
    try {
      out = execFileSync("node", [GUARD], {
        env: { ...process.env, YOY_GPL_GUARD_ROOT: tmp, YOY_GPL_GUARD_NO_ASAR: "1" },
        encoding: "utf8",
        timeout: 20000,
      });
    } catch (e) {
      rc = e.status ?? 1;
      out = String(e.stdout || "") + String(e.stderr || "");
    }
    fs.rmSync(tmp, { recursive: true, force: true });
    expect(rc).not.toBe(0);
    expect(out).toContain("canvas");
  });

  it("C5: 2-page PDF renders real PNGs via @napi-rs/canvas + pdfjs (vision path)", async () => {
    const { PDFDocument, StandardFonts } = require("pdf-lib");
    const pdfDoc = await PDFDocument.create();
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
    for (const label of ["PAGE ONE", "PAGE TWO"]) {
      const pg = pdfDoc.addPage([595, 842]);
      pg.drawText(label, { x: 60, y: 700, size: 36, font });
    }
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lgpl-pdf-"));
    const pdfPath = path.join(tmpDir, "two.pdf");
    fs.writeFileSync(pdfPath, await pdfDoc.save());

    // Exact production path: pdfjs + @napi-rs/canvas, as in document.js
    const pdfjs = require("pdfjs-dist/legacy/build/pdf.js");
    const { createCanvas } = require("@napi-rs/canvas");
    const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(pdfPath)) }).promise;
    expect(doc.numPages).toBe(2);
    for (let i = 1; i <= 2; i++) {
      const page = await doc.getPage(i);
      const vp = page.getViewport({ scale: 1.5 });
      const cv = createCanvas(Math.round(vp.width), Math.round(vp.height));
      await page.render({ canvasContext: cv.getContext("2d"), viewport: vp }).promise;
      const buf = cv.toBuffer("image/png");
      const info = pngInfo(buf);
      expect(info.sig).toBe("89504e470d0a1a0a");
      expect(info.w).toBeGreaterThan(0);
      expect(info.h).toBeGreaterThan(0);
      expect(info.size).toBeGreaterThan(500);
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }, 30000);

  it("C6: chart path renders exact-dimension PNG with valid signature", async () => {
    // Same harness pattern as cjk-chart-font-tofu.test.js
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "lgpl-chart-"));
    const { applyCreativePythonTools } = require(path.join(REPO, "src/tool-handlers/creative-python-tools.js"));
    class FakeTE {}
    FakeTE.prototype._downloadsDir = () => outDir;
    FakeTE.prototype._notifyFileSaved = async () => {};
    FakeTE.prototype._pythonBin = () => "python3";
    FakeTE.prototype._appCtrl = () => ({ scan: async () => ({}) });
    applyCreativePythonTools(FakeTE);
    const te = new FakeTE();
    const res = await te._createChart({
      chart_type: "bar",
      title: "LGPL Removal Proof",
      data: { labels: ["A", "B", "C"], datasets: [{ label: "v", data: [1, 2, 3] }] },
      style: "professional",
      suppress_notify: true,
    });
    expect(res.success).toBe(true);
    expect(fs.existsSync(res.path)).toBe(true);
    const info = pngInfo(fs.readFileSync(res.path));
    expect(info.sig).toBe("89504e470d0a1a0a");
    // Contract: DPR=2 × logical 800x500 → exactly 1600x1000
    expect(info.w).toBe(1600);
    expect(info.h).toBe(1000);
    fs.rmSync(outDir, { recursive: true, force: true });
  }, 60000);

  it("C7: chart family source never requires chartjs-node-canvas", () => {
    const src = fs.readFileSync(path.join(REPO, "src/tool-handlers/creative-python-chart-family.js"), "utf8");
    expect(src).not.toMatch(/require\(["']chartjs-node-canvas["']/);
  });
});
