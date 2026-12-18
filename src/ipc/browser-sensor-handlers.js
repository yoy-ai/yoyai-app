/**
 * browser-sensor-handlers.js — [p29-u005, ported from p28-u006] Browser Sensor panel IPC bridge (macOS)
 * ─────────────────────────────────────────────────────────────────
 * Two channels:
 *   browser-sensor:scan     → discover() + enrichReport() with a REAL CDP
 *                             captureFn (u005 shipped the enrich layer but its
 *                             production captureFn was never wired — closed here),
 *                             thumbnails inlined as capped data URIs.
 *   browser-sensor:command  → resolveTarget + executeCommand. EVERY command is
 *                             addressed by targetId (never "active tab").
 *                             close is double-gated: confirmClose===true from
 *                             the renderer AND executeCommand's own
 *                             allowDestructive check.
 *
 * Deps injectable for unit tests (sensor / transports / captureFn / thumbDir /
 * reportProvider). Production wiring: src/main/ipc-wiring.js.
 */
"use strict";

const path = require("path");
const os = require("os");

const { MacBrowserSensor } = require("../tools/browser-sensor-mac"); // p29-u005: macOS discovery layer (platform-neutral pipeline otherwise)
const { enrichReport } = require("../tools/browser-sensor-enrich");
const { resolveTarget, executeCommand, makeWsTransports } = require("../tools/browser-addressed-commands");
const boundary = require("../runtime/util/boundary-fs");
const logger = require("../runtime/logger"); // 2026-11-17 debt: bounded trail for best-effort catches

const THUMB_INLINE_MAX_BYTES = 200 * 1024; // panel thumbs travel as data URIs, capped
const CDP_TIMEOUT_MS = 6000;

function defaultThumbDir() {
  // Per-user location, never a hard-coded workstation path: the panel writes
  // throwaway thumbnails and must not assume any named home directory exists.
  // Priority: $YOY_DATA_ROOT (HQ builds only — main.js sets it there) → OS temp dir.
  const root = process.env.YOY_DATA_ROOT || os.tmpdir();
  return path.join(root, "browser-sensor", "thumbs");
}

/**
 * Production captureFn for enrichReport: attaches to the tab's own page WS
 * endpoint (no focus steal) and grabs a small jpeg.
 * Tabs are stamped with debugPort by scan() first — enrichReport only passes
 * the tab object, but the port lives on the parent browser entry.
 */
function makeCaptureFn(transports) {
  return async (tab) => {
    const port = tab.debugPort;
    if (!port) throw new Error("tab has no debugPort (sensor report not stamped)");
    const res = await transports.sendToTab(port, tab.targetId, {
      method: "Page.captureScreenshot",
      params: { format: "jpeg", quality: 55 },
    });
    if (!res || res.error) throw new Error((res && res.error) || "capture returned nothing");
    return res.result && res.result.data; // base64 jpeg
  };
}

/**
 * Full scan pipeline → panel payload. Never throws (errors → { ok:false }).
 */
async function scan(deps = {}) {
  const t0 = Date.now();
  const sensor = deps.sensor || new MacBrowserSensor();
  const transports = deps.transports || makeWsTransports(CDP_TIMEOUT_MS);
  const report = await sensor.discover();

  // stamp tabs with their browser's debugPort so captureFn can address them
  for (const b of report.browsers || []) {
    for (const t of b.tabs || []) t.debugPort = b.debugPort;
  }

  await enrichReport(report, {
    thumbDir: deps.thumbDir || defaultThumbDir(),
    maxThumbs: deps.maxThumbs || 6,
    captureFn: deps.captureFn || makeCaptureFn(transports),
  });

  // inline small thumbs as data URIs; strip disk paths before crossing IPC
  for (const b of report.browsers || []) {
    for (const t of b.tabs || []) {
      if (!t.thumbPath) continue;
      try {
        const buf = boundary.read(t.thumbPath);
        if (buf.length > 0 && buf.length <= THUMB_INLINE_MAX_BYTES) {
          t.thumbDataUri = "data:image/jpeg;base64," + buf.toString("base64");
        }
      } catch (_) {
        // 2026-11-17 debt: catch body was comment-only (errors vanished) — bounded trail, no behaviour change.
        logger.debug("[BrowserSensor] thumb inline skipped (best-effort):", _?.message || _);
      }
      delete t.thumbPath;
    }
  }

  return { ...report, ok: !report.error, ms: Date.now() - t0 };
}

/**
 * targetId-addressed command. payload: { targetId | selector, cmd, params, confirmClose }.
 * Never throws.
 */
async function command(payload, deps = {}) {
  const p = payload || {};
  if (!p.cmd) return { ok: false, error: "no cmd" };
  try {
    const report = deps.reportProvider
      ? await deps.reportProvider()
      : await (deps.sensor || new MacBrowserSensor()).discover();
    const resolved = resolveTarget(report, p.selector || { targetId: p.targetId });
    if (!resolved || resolved.error || !resolved.tab) {
      return {
        ok: false,
        error: (resolved && resolved.error) || "target not found",
        candidates: (resolved && resolved.candidates) || null,
      };
    }
    return await executeCommand(resolved.browser, resolved.tab, p.cmd, p.params || {}, {
      sendToTab: (deps.transports || makeWsTransports(CDP_TIMEOUT_MS)).sendToTab,
      sendToBrowser: (deps.transports || makeWsTransports(CDP_TIMEOUT_MS)).sendToBrowser,
      allowDestructive: p.cmd === "close" && p.confirmClose === true,
      thumbDir: deps.thumbDir || defaultThumbDir(),
    });
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
}

function registerBrowserSensorHandlers(ipcMain, deps = {}) {
  ipcMain.handle("browser-sensor:scan", async () => {
    try {
      return await scan(deps);
    } catch (e) {
      return { ok: false, browsers: [], error: (e && e.message) || String(e) };
    }
  });
  ipcMain.handle("browser-sensor:command", async (_event, payload) => command(payload, deps));
}

module.exports = { registerBrowserSensorHandlers, _internals: { scan, command, makeCaptureFn, defaultThumbDir } };
