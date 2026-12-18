/**
 * Screenshot Entry Bands Mixin
 * [AME C523] verbatim lift from the Wave-3 screenshot facade — single direction, no cycle.
 * _takeScreenshot (approval gate + 10s hang guard; _screenshotTimeout is fn-local),
 * _doTakeScreenshot (nut.js __nut -> Electron -> native fallback), _doTakeScreenshotRegion
 * (W96 region/zoom/grid + W106 logical->physical). _emptyScreenSourcesMessage (P3-81
 * wording contract) imported from screenshot-capture-engine.js.
 */
let logger;
try {
  logger = require("../runtime/logger");
} catch (e) {
  console.warn("[Screenshot] logger module unavailable:", (e && (e.code || e.name)) || "unknown");
  logger = console;
}
const path = require("path");
const { getPath: _getPath } = require("../runtime/paths"); // canonical path map
const { _emptyScreenSourcesMessage, _hasDisplayToCapture } = require("./screenshot-capture-engine");
const boundary = require("../runtime/util/boundary-fs");

// ── Degradation trail (W1119): a capture path must never fail in total silence.
// Bounded to TRAIL_CAP lines/sites; emits error CODE only — never a message,
// because capture paths carry user filesystem paths.
const TRAIL_CAP = 3;
const _trailSites = new Set();
function _trail(site, e) {
  if (_trailSites.has(site) || _trailSites.size >= TRAIL_CAP) return null;
  _trailSites.add(site);
  return `[Screenshot] ${site} degraded: ${(e && (e.code || e.name)) || "unknown"}`;
}

// ── W106 owner: logical→physical dpr ladder (probe > 2x-retina inference > 1:1). ──
function _computeDpr(imgW, imgH, logical, args) {
  let logicalW = Math.round(Number(logical && logical.width) || 0);
  let logicalH = Math.round(Number(logical && logical.height) || 0);
  let dprSource = logical ? logical.source : "inferred";

  if (!logicalW || !logicalH) {
    // Retina captures are (almost always) exactly 2x the logical size.
    if (imgW >= 2400 && imgW % 2 === 0) {
      logicalW = Math.round(imgW / 2);
      logicalH = Math.round(imgH / 2);
      dprSource = "inferred-2x";
    } else {
      logicalW = imgW;
      logicalH = imgH;
      dprSource = "1to1";
    }
  }

  // Snap the ratio to a REAL backing scale: the probe can legitimately disagree
  // with the bitmap (other display, synthetic QA screen, window on another
  // monitor). macOS backing scales are 1x or 2x — a "probable" 1.497 is not one,
  // and using it would shift every crop. So snap, and only accept a close snap.
  const rawRatio = (imgW / logicalW + imgH / logicalH) / 2;
  const _snapBackingScale = (ratio) => {
    if (!(ratio > 0.5 && ratio < 4)) return 1;
    let best = 1;
    let bestErr = Infinity;
    for (const cand of [1, 2]) {
      const err = Math.abs(ratio - cand);
      if (err < bestErr) {
        bestErr = err;
        best = cand;
      }
    }
    return Math.abs(ratio - best) / best <= 0.25 ? best : 1;
  };
  let dprX = _snapBackingScale(rawRatio);
  let dprY = dprX;
  if (Math.abs(rawRatio - dprX) > 0.01) dprSource += "+snapped";
  // Caller may force a scale when it knows better.
  const forcedDpr = Number(args.dpr) > 0 ? Number(args.dpr) : 0;
  if (forcedDpr) {
    dprX = forcedDpr;
    dprY = forcedDpr;
    dprSource = "caller";
  }

  return { logicalW, logicalH, dprX, dprY, dprSource };
}

// ── Region rect owner: coords > app window > fullscreen, then clamp-to-bitmap. ──
async function _resolveCropRect(self, args, dims) {
  const { imgW, imgH, logicalW, logicalH, dprX, dprY } = dims;
  let rx = args.x;
  let ry = args.y;
  let rw = args.width;
  let rh = args.height;
  let source = "region";

  if (rx === undefined && args.app) {
    const win = await self._resolveWindowRect(String(args.app));
    if (win) {
      rx = win.x;
      ry = win.y;
      rw = win.width;
      rh = win.height;
      source = "app";
    }
  }
  if (rx === undefined || rw === undefined) {
    rx = 0;
    ry = 0;
    rw = logicalW;
    rh = logicalH;
    source = "fullscreen";
  }

  rx = Math.max(0, Math.round(Number(rx) || 0));
  ry = Math.max(0, Math.round(Number(ry) || 0));
  rw = Math.round(Number(rw) || logicalW);
  rh = Math.round(Number(rh) || logicalH);

  const left = Math.min(Math.max(0, Math.round(rx * dprX)), Math.max(0, imgW - 1));
  const top = Math.min(Math.max(0, Math.round(ry * dprY)), Math.max(0, imgH - 1));
  const cw = Math.max(1, Math.min(Math.round(rw * dprX), imgW - left));
  const ch = Math.max(1, Math.min(Math.round(rh * dprY), imgH - top));

  return { rx, ry, rw, rh, left, top, cw, ch, source };
}

function applyScreenshotEntryBandMixin(ToolExecutor) {
  const _p = ToolExecutor.prototype;

  // ============================================
  // SCREENSHOT — nut.js native with Electron fallback
  // ============================================
  _p.takeScreenshot = _p._takeScreenshot = async function _takeScreenshot(args = {}) {
    // Issue #8/#9: Permission banner for sensitive screen-capture action
    if (this.approvalCallback) {
      const approved = await this.approvalCallback("take_screenshot", {
        description: "Capture a screenshot of your entire screen",
        sensitive: true,
        privacy: "Screen content may include personal data, passwords, or private information.",
      });
      if (!approved)
        return {
          success: false,
          error: "Screenshot cancelled — not approved by user.",
        };
    }
    // BUG-P4 fix: 10s timeout — desktopCapturer can hang in QA/headless contexts
    const SCREENSHOT_TIMEOUT_MS = 10000;
    let _screenshotTimeout;
    const timeoutGuard = new Promise((_, rej) => {
      _screenshotTimeout = setTimeout(
        () => rej(new Error("Screenshot unavailable in the current context.")),
        SCREENSHOT_TIMEOUT_MS,
      );
    });
    try {
      return await Promise.race([this._doTakeScreenshot(args), timeoutGuard]);
    } catch (e) {
      // [P3-81 2026-10-29] A hang and a "no sources" are different symptoms of the
      // same dead capability, and both used to end the turn with a phrase the model
      // could not act on ("Screenshot unavailable in the current context.").
      if (/Screenshot unavailable in the current context/i.test(String((e && e.message) || ""))) {
        // [P3-161 2026-11-01] This text used to assert a cause it never measured
        // ("the display is asleep … caffeinate and retry ONCE") and the fleet
        // obeyed it: five hangs today, four of them on Brian inside 17 minutes,
        // each retry re-running the identical tiers. What the tool can actually
        // report is the per-tier trail, so it reports that and says plainly that
        // a retry is a repeat, not a fix.
        const _trail = this._describeCaptureTiers(this._lastCaptureTiers);
        return {
          success: false,
          error:
            "take_screenshot HUNG for 10s and was abandoned — the capture never produced a frame." +
            (Array.isArray(this._lastCaptureTiers) && this._lastCaptureTiers.length
              ? ` Tiers attempted: ${_trail}.`
              : "") +
            " Re-calling take_screenshot re-runs the same tiers in the same order and hangs the" +
            " same way, so do NOT retry it this turn: work from the DOM/browser or CDP tools" +
            " instead of a screen grab, and tell the user the screen-capture path is wedged —" +
            " only they can grant Screen Recording (System Settings → Privacy & Security →" +
            " Screen Recording, then relaunch YOY). Do not claim you saw the screen.",
        };
      }
      return { success: false, error: e.message };
    } finally {
      clearTimeout(_screenshotTimeout);
    }
  };

  _p.doTakeScreenshot = _p._doTakeScreenshot = async function _doTakeScreenshot(args = {}) {
    const worksDir = path.join(_getPath("projects", this.dataDir), "screenshots");
    if (!boundary.exists(worksDir)) boundary.mkdir(worksDir, { recursive: true });
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const filename = `screenshot_${timestamp}`;

    // ── W96: REGION / ZOOM / GRID CAPTURE ────────────────────────────────
    // Old behaviour (no args) is untouched. Any region key routes to the
    // precise path: full native capture → crop → optional upscale / grid.
    const _regionKeys = ["x", "y", "width", "height", "scale", "grid", "app", "dpr"];
    if (args && _regionKeys.some((k) => args[k] !== undefined)) {
      return await this._doTakeScreenshotRegion(args);
    }

    // Try nut.js first (via __nut live binding from tool-executor.js)
    if (this.__nut && this.__nut.load() && _hasDisplayToCapture()) {
      try {
        const nutScreen = this.__nut.screen;
        nutScreen.config.resourceDirectory = worksDir;
        let filepath = await nutScreen.capture(filename);
        // [FIX 2026-08-30] nut.js capture() can ignore resourceDirectory and
        // write to process CWD. Normalize: if not inside worksDir, move it there.
        if (filepath && !String(filepath).startsWith(worksDir)) {
          try {
            const fname = require("path").basename(String(filepath));
            const dest = require("path").join(worksDir, fname);
            boundary.rename(String(filepath), dest);
            filepath = dest;
          } catch (_mv) {
            const _l = _trail("nut-path-normalize", _mv);
            if (_l) logger.warn(_l);
          }
        }
        logger.debug("[ToolExecutor] Screenshot (nut.js):", filepath);
        return {
          success: true,
          path: filepath,
          message: `Screenshot saved to ${filepath}`,
        };
      } catch (e) {
        logger.debug("[ToolExecutor] nut.js screenshot failed, trying Electron:", e.message);
      }
    }

    // Fallback: Electron desktopCapturer
    try {
      const { desktopCapturer } = require("electron");
      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: 1920, height: 1080 },
      });
      if (sources.length === 0) {
        // [P3-140] Electron returning zero screens is NOT proof that the screen is
        // unavailable — the OS tier can still capture it. Try that before telling
        // the agent it is blind.
        const screenshotPath = path.join(worksDir, filename + ".png");
        const native = await this._nativeScreenCapture(screenshotPath);
        if (native.success) {
          logger.debug("[ToolExecutor] Screenshot (native screencapture):", screenshotPath);
          // [UX FIX 2026-11-18, port of window #795] no auto-post: agent-internal artifact; show only via agent's reply.
          return {
            success: true,
            path: screenshotPath,
            via: "screencapture",
            message: `📸 Screenshot captured (native screencapture; Electron reported no screen sources).`,
          };
        }
        return {
          success: false,
          error: await this._describeEmptyScreenSources(native.error),
        };
      }
      const screenshotPath = path.join(worksDir, filename + ".png");
      const imageBuffer = sources[0].thumbnail.toPNG();
      boundary.write(screenshotPath, imageBuffer);
      logger.debug("[ToolExecutor] Screenshot (Electron):", screenshotPath);
      // Deliver screenshot to desktop chat + phone out-of-band
      // [UX FIX 2026-11-18, port of window #795] no auto-post: agent-internal artifact; show only via agent's reply.
      return {
        success: true,
        path: screenshotPath,
        message: `📸 Screenshot captured.`,
      };
    } catch (e) {
      // [P3-81] electron resolving outside Electron (or a broken install) makes
      // desktopCapturer undefined; relaying "Cannot read properties of undefined"
      // told the model nothing about what was broken or what to do next.
      if (/desktopCapturer|getSources|Cannot find module 'electron'/i.test(String((e && e.message) || "")))
        return { success: false, error: _emptyScreenSourcesMessage(null) };
      return { success: false, error: e.message };
    }
  };

  // ============================================
  // W96 — PRECISE CAPTURE: crop / zoom / coordinate grid / app window
  // ============================================
  // WHY: take_screenshot used to accept ZERO parameters. The model could only
  // ever get a whole-screen downscale — so reading a small sign, a chart legend
  // or one label in a photo was guesswork (the vision pass saw ~15% of the
  // detail it needed). It also had no way to learn WHERE something sits, so any
  // "zoom in" step was a blind re-capture of the same full screen.
  //
  // This adds the missing primitives:
  //   x / y / width / height  → logical screen coords (SAME space that
  //                             perceive / a11y_find / mouse_click use)
  //   scale                   → 1-6x upscale so tiny text becomes readable
  //   grid                    → labelled coordinate grid overlay, so the model
  //                             can read exact positions off the image instead
  //                             of estimating them
  //   app                     → capture just that window's bounds
  //
  // Capture is ALWAYS done at native resolution first, then cropped — detail is
  // never thrown away before the crop happens (the old electron path downscaled
  // to 1920x1080 up-front, which destroyed exactly the detail we now want).
  _p.doTakeScreenshotRegion = _p._doTakeScreenshotRegion = async function _doTakeScreenshotRegion(args = {}) {
    const worksDir = path.join(_getPath("projects", this.dataDir), "screenshots");
    try {
      boundary.mkdir(worksDir, { recursive: true });
    } catch (_e) {
      const _l = _trail("screenshots-mkdir", _e);
      if (_l) logger.warn(_l);
    }

    // Filenames must be unique per capture, not per SECOND. The old stamp
    // stopped at second precision, so two zooms in the same second wrote the
    // SAME path — the second silently overwrote the first, and a caller still
    // holding the first path was handed the wrong image (which reads to the
    // model as "my zoom did nothing"). Milliseconds + a short entropy suffix.
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 23);
    const uniq = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const baseName = `screenshot_region_${stamp}_${uniq}`;
    const tmpFull = path.join(worksDir, `.full_${stamp}_${uniq}.png`);

    const cap = await this._captureFullNative(tmpFull);
    if (!cap.success) return cap;

    try {
      const sharp = require("sharp");
      const meta = await sharp(tmpFull).metadata();
      const imgW = meta.width || 0;
      const imgH = meta.height || 0;
      if (!imgW || !imgH) {
        try {
          boundary.rm(tmpFull, { force: true });
        } catch (_e) {
          const _l = _trail("tmp-cleanup-no-dims", _e);
          if (_l) logger.warn(_l);
        }
        return { success: false, error: "Captured image had no dimensions." };
      }

      // ── W106: LOGICAL→PHYSICAL MAPPING (the "cropped the top-left" fix) ──
      // Model coordinates are LOGICAL points. The bitmap is PHYSICAL pixels
      const logical = await this._detectLogicalScreen();
      const { logicalW, logicalH, dprX, dprY, dprSource } = _computeDpr(imgW, imgH, logical, args);

      // Region rect: coords > app window > fullscreen (owner _resolveCropRect)
      const { rx, ry, rw, rh, left, top, cw, ch, source } = await _resolveCropRect(this, args, {
        imgW,
        imgH,
        logicalW,
        logicalH,
        dprX,
        dprY,
      });

      const scale = Math.min(6, Math.max(1, Number(args.scale) || 1));
      const wantGrid = args.grid === true || args.grid === "true" || args.grid === 1;

      const outPath = path.join(worksDir, baseName + ".png");
      const cropped = await sharp(tmpFull).extract({ left, top, width: cw, height: ch }).toBuffer();

      const gw = Math.round(cw * scale);
      const gh = Math.round(ch * scale);

      if (wantGrid) {
        const svg = this._buildGridSvg(gw, gh, rx, ry, rw, rh, scale);
        await sharp(cropped)
          .resize(gw, gh, { fit: "fill" })
          .composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
          .png()
          .toFile(outPath);
      } else if (scale > 1) {
        await sharp(cropped).resize(gw, gh, { fit: "fill" }).png().toFile(outPath);
      } else {
        await sharp(cropped).png().toFile(outPath);
      }

      const outMeta = await sharp(outPath).metadata();
      try {
        boundary.rm(tmpFull, { force: true });
      } catch (_e) {
        const _l = _trail("tmp-cleanup-ok", _e);
        if (_l) logger.warn(_l);
      }
      // [UX FIX 2026-11-18] no auto-post (agent-internal artifact).

      return {
        success: true,
        path: outPath,
        message:
          `📸 Region captured ${rw}x${rh} logical @ ${scale}x (${source}) → ${outPath}\n` +
          `region x=${rx} y=${ry} w=${rw} h=${rh}` +
          (wantGrid ? " · coordinate grid overlaid" : "") +
          (scale > 1 ? ` · upscaled ${scale}x` : ""),
        region: { x: rx, y: ry, width: rw, height: rh, source },
        outputPixels: { width: outMeta.width, height: outMeta.height },
        coordinateMapping: {
          dprX: Number(dprX.toFixed(3)),
          dprY: Number(dprY.toFixed(3)),
          logicalScreen: { width: logicalW, height: logicalH },
          capturePixels: { width: imgW, height: imgH },
          source: dprSource,
        },
        scale,
        grid: wantGrid,
      };
    } catch (e) {
      try {
        boundary.rm(tmpFull, { force: true });
      } catch (_e) {
        const _l = _trail("tmp-cleanup-fail", _e);
        if (_l) logger.warn(_l);
      }
      return { success: false, error: "Region capture failed: " + e.message };
    }
  };
}

module.exports = { applyScreenshotEntryBandMixin };
