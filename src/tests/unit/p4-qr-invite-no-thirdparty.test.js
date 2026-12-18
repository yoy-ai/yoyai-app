// W-row: yoy-link QR invite must never leave the device (2026-11-25)
//
// Defect (found in code review by Fay, verified independently by Charles):
//   src/ipc/ai-engine-handlers.js — `yoy-link-regenerate` catch swallowed the
//   QR render error and still answered `success: true` with no `qrDataUrl`.
//   src/renderer/js/channel-functions.js `_renderQRInSection` then fell back to
//   `https://api.qrserver.com/...&data=<invite URL>`, shipping a ONE-TIME SECRET
//   (room+invite+exp) to a third party, silently.
//
// Acceptance (app-level, cause -> effect, no model in the loop):
//   1. qrSourceFor() returns the local data URL when one exists.
//   2. qrSourceFor() never returns a network URL when one does not.
//   3. The renderer file contains no third-party QR host at all.
//   4. The renderer's failure path is user-visible (error element + toast).
//   5. Both QR IPC handlers report `qrError` instead of a bare success.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const rendererPath = path.join(ROOT, "src/renderer/js/channel-functions.js");
const sourcePath = path.join(ROOT, "src/renderer/js/qr-source.js");
const ipcPath = path.join(ROOT, "src/ipc/ai-engine-handlers.js");
const indexHtmlPath = path.join(ROOT, "src/renderer/index.html");

const DATA_URL = "data:image/png;base64,AAA";

function loadQrSourceFor() {
  const src = fs.readFileSync(sourcePath, "utf8");
  const win = {};
  const fn = new Function("window", "module", `${src}\nreturn window.qrSourceFor;`);
  return fn(win, undefined);
}

describe("yoy-link QR — invite secret stays on device", () => {
  it("uses the local data URL when the main process rendered one", () => {
    const qrSourceFor = loadQrSourceFor();
    const out = qrSourceFor(DATA_URL);
    expect(out.ok).toBe(true);
    expect(out.src).toBe(DATA_URL);
    expect(out.error).toBeNull();
  });

  it("returns an honest error (no src) when no data URL was provided", () => {
    const qrSourceFor = loadQrSourceFor();
    for (const bad of [undefined, null, "", "   "]) {
      const out = qrSourceFor(bad);
      expect(out.ok).toBe(false);
      expect(out.src).toBeNull();
      expect(out.error).toMatch(/Copy Link/i);
      expect(JSON.stringify(out)).not.toMatch(/https?:\/\//);
    }
  });

  it("has no third-party QR host anywhere in the renderer path", () => {
    const renderer = fs.readFileSync(rendererPath, "utf8");
    const source = fs.readFileSync(sourcePath, "utf8");
    for (const blob of [renderer, source]) {
      expect(blob).not.toContain("api.qrserver.com");
      expect(blob).not.toContain("chart.googleapis.com");
      expect(blob).not.toContain("quickchart.io");
    }
  });

  it("renders a visible error element and toasts on QR failure", () => {
    const renderer = fs.readFileSync(rendererPath, "utf8");
    const fnStart = renderer.indexOf("function _renderQRInSection");
    expect(fnStart).toBeGreaterThan(-1);
    const fnBody = renderer.slice(fnStart, fnStart + 2600);
    expect(fnBody).toContain("qrSourceFor");
    expect(fnBody).toContain("yoy-qr-error");
    expect(fnBody).toContain("showToast");
    expect(fnBody).toMatch(/if \(!resolved\.ok\)/);
  });

  it("both QR handlers report qrError instead of a clean success", () => {
    const ipc = fs.readFileSync(ipcPath, "utf8");
    const regen = ipc.slice(ipc.indexOf('ipcMain.handle("yoy-link-regenerate"'));
    const regenBody = regen.slice(0, regen.indexOf('ipcMain.handle("yoy-link-qr-data"'));
    expect(regenBody).toContain("qrError");
    const qrData = ipc.slice(ipc.indexOf('ipcMain.handle("yoy-link-qr-data"'));
    expect(qrData.slice(0, 2000)).toContain("qrError");
  });

  it("loads qr-source.js before channel-functions.js", () => {
    const html = fs.readFileSync(indexHtmlPath, "utf8");
    const a = html.indexOf("js/qr-source.js");
    const b = html.indexOf("js/channel-functions.js");
    expect(a).toBeGreaterThan(-1);
    expect(b).toBeGreaterThan(-1);
    expect(a).toBeLessThan(b);
  });
});
