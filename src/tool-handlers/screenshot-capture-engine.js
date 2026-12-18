/**
 * Screenshot Capture Engine Mixin — [AME C521]
 * Verbatim lift of the capture-engine band from the screenshot mixin:
 * _detectLogicalScreen (W106), _runCaptureTier + _describeCaptureTiers (P3-161),
 * _captureFullNative (P3-140 native tier), _doTakeScreenshotRegion (W96),
 * _resolveWindowRect, _buildGridSvg, _captureScreenFrameSilent, and the module
 * helper _emptyScreenSourcesMessage (P3-81 wording contract; also exported for
 * the entry bands that still call it verbatim).
 *
 * ctx contract — this.*: __nut (live nut.js binding), _captureTierMs() (test hook,
 * optional), _lastCaptureTiers (written trail), _nativeScreenCapture /
 * _describeEmptyScreenSources (prototype-resolved from the entry bands).
 * No closure capture of caller locals; _p assignments only.
 */

const { parseExternalJson } = require("../runtime/safe-json"); // W58 owner: labelled external parse
let logger;
let _loggerFallbackNoted = false;
try {
  logger = require("../runtime/logger");
} catch (e) {
  logger = console;
  // [W1109 2026-11-09] The console fallback is deliberate (the logger module is
  // absent in headless QA harnesses) but it used to be invisible: every
  // degraded-path line below would quietly land on console instead of the
  // runtime log, so a support ticket saying "screenshots fail" had no trail to
  // grep. Say it once, identity only — never e.message, which is path-bearing.
  if (!_loggerFallbackNoted) {
    _loggerFallbackNoted = true;
    console.warn(
      "[screenshot-capture-engine] logger module unavailable — console fallback (%s)",
      (e && (e.code || e.name)) || "unknown",
    );
  }
}

// [W1109 §5] Bounded, redacted trail for the screenshot capture degradations.
// Every probe in this module (Electron Display, system_profiler, thumbnail
// scale, frame dir, nut temp cleanup) is ALLOWED to fail — that is normal on a
// headless Mac or a non-Electron process. What was not acceptable: six of them
// failed with an empty catch, so "screenshot came back black / wrong resolution"
// had zero evidence behind it. One line per code per process (cap 10), identity
// only — never err.message, which can carry the user's absolute paths, and
// never a throw: a failing trail must not break a capture.
const _SHOT_FAIL_SEEN = new Set();
let _shotFailNotes = 0;
const _SHOT_FAIL_MAX = 10;
function logError(code, err) {
  if (_SHOT_FAIL_SEEN.has(code)) return;
  if (_shotFailNotes >= _SHOT_FAIL_MAX) return;
  _SHOT_FAIL_SEEN.add(code);
  _shotFailNotes += 1;
  try {
    const id = (err && (err.code || err.name)) || "unknown";
    const sink = logger && typeof logger.warn === "function" ? logger : console;
    sink.warn(`[screenshot_capture] degraded: ${code} (${id})`);
  } catch (_logErr) {
    _shotFailNotes += 1; // honest counter: a failing logger must never kill a capture
  }
}
const cfs = require("../runtime/util/capture-fs"); // single owner for frame-file IO
const path = require("path");

// ── [P3-81 2026-10-29 fleet audit] "No screen sources found" is a dead end ────
// Fleet evidence (DavidParker, 2026-10-28T21:53:36Z and 22:17:17Z, both
// `take_screenshot {"app":"Preview"}`): `No screen sources found`. Six words,
// zero diagnosis, zero next step — the turn ended with the agent unable to look
// at the screen and no way to tell the user WHAT to fix. The same string is a
// symptom of four very different causes:
//
//   1. the display is asleep / the session is locked
//   2. this Mac is headless or has no monitor attached  (nothing at all)
//   3. macOS TCC never granted Screen Recording to YOY
//   4. `electron` resolved into a non-Electron context  (desktopCapturer absent)
//   5. Electron's capture path is broken in this build while the OS can still
//      capture (the case that actually happened — see P3-140 below)
//
// [P3-140 2026-10-31] P3-81 guessed between (1) and (2)/(3) from the WINDOW
// source count: "windows listed but no screen ⇒ the display is asleep/locked,
// one `caffeinate -u` away; NOT a permission problem". Measured on the same
// machine minutes after five live rows: 5 window sources with EVERY thumbnail
// 0x0 / 0 bytes, 0 screen sources, getMediaAccessStatus("screen") = "granted",
// and `/usr/sbin/screencapture -x -t png` producing a 3420x2214 PNG. The window
// list enumerates even when capture is completely dead, so it is not evidence
// of anything; the display was awake; permission was granted. Brian obeyed that
// wrong diagnosis three times in three minutes and stayed blind.
// The cause is now measured (getMediaAccessStatus) and the capability is
// restored by a native tier that does not depend on Electron (P3-140, below).
// Is there a display nut.js could capture from? Linux with neither DISPLAY nor
// WAYLAND_DISPLAY (a headless CI runner) has none: nutScreen.capture() dies with
// SIGSEGV there, at call time, and a signal is not catchable by the try/catch
// around the call, so the whole process goes down (same fault class as the
// action-verifier guard, #5092). The caller must skip the nut tier BEFORE the
// call and fall through to Electron / the native tier. Only Linux can run
// without a display; macOS and Windows always have a display server, so their
// behaviour is decided here exactly as before.
function _hasDisplayToCapture() {
  if (process.platform !== "linux") return true;
  return Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
}
function _emptyScreenSourcesMessage(windowCount, opts = {}) {
  const head = "take_screenshot found ZERO capturable displays — Electron desktopCapturer returned no screen sources.";
  const _native = opts.nativeError
    ? ` A native \`screencapture -x\` fallback was tried as well and produced no frame either (${opts.nativeError}).`
    : "";
  const _status = opts.mediaStatus;
  const _win =
    typeof windowCount === "number" && windowCount > 0
      ? ` ${windowCount} window source(s) are listed, but that is NOT evidence that capture works — they enumerate with empty thumbnails even while the screen path is dead.`
      : windowCount === 0
        ? " No window sources are listed either."
        : " The window probe itself failed, so the cause below is unconfirmed.";
  const _tail =
    "Do not retry the capture and do not claim you saw the screen: use the browser/CDP tools or read " +
    "the file you need, and TELL THE USER that screen capture is broken on this machine.";

  if (_status === "granted") {
    return (
      head +
      _native +
      _win +
      " macOS reports Screen Recording = granted for this process, so there is no permission to grant " +
      "and waking the display will not help — Electron's capture pipeline is dead in this build." +
      _tail
    );
  }
  if (_status === "denied" || _status === "restricted" || _status === "not-determined") {
    return (
      head +
      _native +
      _win +
      ` macOS reports Screen Recording = ${_status} for this process: grant it in System Settings → ` +
      "Privacy & Security → Screen Recording, then relaunch YOY." +
      _tail
    );
  }
  return (
    head +
    _native +
    _win +
    " Screen Recording status could not be read, so the cause is unconfirmed: either YOY lacks the " +
    "permission (System Settings → Privacy & Security → Screen Recording, then relaunch) or this " +
    "Mac exposes no display." +
    _tail
  );
}

function applyScreenshotCaptureEngineMixin(ToolExecutor) {
  const _p = ToolExecutor.prototype;

  // ── W106: logical screen size, from THREE independent sources ────────────
  // The model only ever speaks logical points, so this mapping has to be right
  // in EVERY process that can capture: the Electron app, the SDK agent, and a
  // headless QA/eval runner. Order: Electron DIP → macOS system_profiler →
  // null (caller infers from the bitmap).
  _p.detectLogicalScreen = _p._detectLogicalScreen = async function _detectLogicalScreen() {
    // 1) Electron — Display.size is already DIP (logical points).
    try {
      const { screen } = require("electron");
      const d = screen.getPrimaryDisplay();
      if (d && d.size && d.size.width && d.size.height) {
        return {
          width: d.size.width,
          height: d.size.height,
          scaleFactor: d.scaleFactor || 1,
          source: "electron",
        };
      }
    } catch (_e) {
      // not an Electron process: expected on headless/QA hosts, but worth one trail line
      logError("electron_display_probe", _e);
    }

    // 2) macOS — the active display MODE, e.g. "1710 x 1107 @ 60.00Hz".
    //    `_spdisplays_pixels` is the backing store (3420x2214); the mode is
    //    what the OS reports to apps as points. Cached: the probe costs ~1s.
    if (process.platform === "darwin") {
      try {
        if (!this.__logicalScreenCache) {
          const { execFileSync } = require("child_process");
          const raw = execFileSync("system_profiler", ["SPDisplaysDataType", "-json"], {
            timeout: 5000,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
          });
          this.__logicalScreenCache = _mainDisplayFromSpdisplays(raw);
        }
        if (this.__logicalScreenCache) return this.__logicalScreenCache;
      } catch (_e) {
        // system_profiler absent/throttled: caller infers from the bitmap, trail it
        logError("system_profiler_probe", _e);
      }
    }
    return null;
  };

  // [P3-161 2026-11-01] PER-TIER BUDGETS — the reason the P3-140 tier was
  // unreachable in practice.
  //
  // Fleet evidence (Brian 05:20-05:37Z, David 12:27Z, all on this Mac): five
  // take_screenshot calls returned "HUNG for 10s … the display is asleep, run
  // caffeinate and retry ONCE" — four of them with a region or `app`, i.e. calls
  // that already go through _captureFullNative, i.e. calls whose third tier is the
  // native screencapture that P3-140 measured working on this exact machine.
  // Brian retried three times in 17 minutes and stayed blind.
  //
  // The tiers below used to be awaited with NO deadline of their own, so one
  // wedged tier (nut.js capture, or desktopCapturer getSources — the documented
  // Electron hang) consumed the whole 10s outer guard and killed the command
  // before the tier that works was ever called. A budget per tier is what makes
  // "fall through to the next tier" true instead of aspirational: worst case is
  // 2.5 + 2.0 + 4.0 = 8.5s, still inside the 10s guard, and the trail of what each
  // tier did is reported back so a real failure is not disguised as "asleep".
  const CAPTURE_TIER_MS = { nut: 2500, electron: 2000, native: 4000 };

  // Run one capture tier under its own deadline. Never throws and never leaves a
  // rejected promise behind: whatever the tier does later, this resolves once.
  _p.runCaptureTier = _p._runCaptureTier = function _runCaptureTier(label, ms, fn) {
    return new Promise((resolve) => {
      let settled = false;
      let timer = null;
      const finish = (r) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve({ tier: label, budgetMs: ms, ...r });
      };
      timer = setTimeout(() => finish({ ok: false, timedOut: true }), ms);
      if (timer && typeof timer.unref === "function") timer.unref();
      Promise.resolve()
        .then(fn)
        .then(
          (v) => finish({ ok: true, value: v }),
          (e) => finish({ ok: false, error: String((e && e.message) || e) }),
        );
    });
  };

  // system_profiler SPDisplaysDataType JSON -> logical size of the MAIN display
  // (pure: string in, {width,height,source} | null out). Hoisted out of
  // _detectLogicalScreen — the picker loops were what pushed it past the
  // cognitive-complexity budget; the method now only decides WHEN to probe.
  function _mainDisplayFromSpdisplays(rawJson) {
    const parsed = parseExternalJson(rawJson, "screenshot-capture-engine:spdisplays");
    const gpus = Array.isArray(parsed?.SPDisplaysDataType) ? parsed.SPDisplaysDataType : [];
    const ndrvs = gpus.flatMap((gpu) => gpu.spdisplays_ndrvs || []);
    const picked =
      ndrvs.find((dsp) => dsp.spdisplays_main === "spdisplays_yes") || gpus[0]?.spdisplays_ndrvs?.[0] || null;
    if (!picked) return null;
    const m = /(\d+)\s*x\s*(\d+)/.exec(String(picked._spdisplays_resolution || ""));
    if (!m) return null;
    return {
      width: parseInt(m[1], 10),
      height: parseInt(m[2], 10),
      source: "system_profiler",
    };
  }

  // One line per tier for the failure text, so the agent (and the next reader of
  // the failure log) can see which capability is actually dead.
  _p._describeCaptureTiers = function _describeCaptureTiers(trail) {
    if (!Array.isArray(trail) || !trail.length) return "no capture tier was attempted";
    return trail
      .map((t) => `${t.tier}: ${t.timedOut ? `no frame within ${t.budgetMs}ms (hung)` : t.detail}`)
      .join("; ");
  };

  // Full-screen capture at NATIVE resolution (no downscale) into destPath.
  _p.captureFullNative = _p._captureFullNative = async function _captureFullNative(destPath) {
    // Instance hook so tests can drive the same budgets in milliseconds.
    const TIER_MS = typeof this._captureTierMs === "function" ? this._captureTierMs() : CAPTURE_TIER_MS;
    const trail = [];
    this._lastCaptureTiers = trail;

    // 1) nut.js — native retina pixels
    const _nutLoaded = Boolean(this.__nut?.load());
    if (_nutLoaded && _hasDisplayToCapture()) {
      const t = await this._runCaptureTier("nut", TIER_MS.nut, async () => {
        const nutScreen = this.__nut.screen;
        const dir = path.dirname(destPath);
        const base = path.basename(destPath, path.extname(destPath));
        nutScreen.config.resourceDirectory = dir;
        const produced = await nutScreen.capture(base);
        if (!produced) return { success: false, detail: "returned no path" };
        const p = String(produced);
        const abs = path.isAbsolute(p) ? p : path.join(dir, p);
        if (!cfs.frameExistsSync(abs)) return { success: false, detail: "wrote no file" };
        if (abs !== destPath) cfs.adoptFrameSync(abs, destPath);
        return { success: true, path: destPath, via: "nut", detail: "captured" };
      });
      if (t.ok && t.value?.success) return t.value;
      trail.push({
        tier: "nut",
        budgetMs: TIER_MS.nut,
        timedOut: !!t.timedOut,
        detail: t.timedOut ? "" : t.error || t.value?.detail || "no frame",
      });
      logger.debug("[ToolExecutor] native capture (nut) failed:", JSON.stringify(trail[trail.length - 1]));
    } else {
      trail.push({
        tier: "nut",
        budgetMs: TIER_MS.nut,
        detail: _nutLoaded ? "no display to capture from" : "not loaded",
      });
    }

    // 2) Electron — request a HIGH thumbnailSize so nothing is downscaled
    let _electronErr = null;
    const eTier = await this._runCaptureTier("desktopCapturer", TIER_MS.electron, async () => {
      const { desktopCapturer, screen } = require("electron");
      let tw = 5120;
      let th = 3200;
      try {
        const d = screen.getPrimaryDisplay();
        const sf = d.scaleFactor || 1;
        tw = Math.max(1920, Math.round(d.size.width * sf));
        th = Math.max(1080, Math.round(d.size.height * sf));
      } catch (_e) {
        logError("thumbnail_scale_probe", _e);
      }
      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: tw, height: th },
      });
      if (!sources.length) return { success: false, detail: "returned no screen sources" };
      cfs.writeFrameSync(destPath, sources[0].thumbnail.toPNG());
      return { success: true, path: destPath, via: "electron", detail: "captured" };
    });
    if (eTier.ok && eTier.value?.success) return eTier.value;
    _electronErr = eTier.timedOut
      ? `desktopCapturer hung (>${TIER_MS.electron}ms)`
      : eTier.error || eTier.value?.detail || "no frame";
    trail.push({
      tier: "desktopCapturer",
      budgetMs: TIER_MS.electron,
      timedOut: !!eTier.timedOut,
      detail: eTier.timedOut ? "" : _electronErr,
    });
    logger.debug("[ToolExecutor] electron screen capture failed:", _electronErr);

    // 3) [P3-140 2026-10-31] The OS binary. Measured on this fleet: Electron
    //    34.4.0 on macOS 26 returns 0 screen sources and 0x0 window thumbnails
    //    while `screencapture -x` produces a full 3420x2214 PNG on the same
    //    machine with Screen Recording granted. Without this tier every
    //    take_screenshot / perceive on the host was a blind retry loop.
    const native = await this._nativeScreenCapture(destPath, TIER_MS.native);
    if (native.success) return native;
    trail.push({ tier: "screencapture", budgetMs: TIER_MS.native, detail: native.error || "no frame" });

    if (native.error && /not running under Electron/i.test(native.error)) {
      // Non-Electron context (tests, CLI): keep the historical messages.
      if (/desktopCapturer|getSources|Cannot find module 'electron'/i.test(String(_electronErr || "")))
        return { success: false, error: _emptyScreenSourcesMessage(null) };
    }
    if (/desktopCapturer|getSources|Cannot find module 'electron'/i.test(String(_electronErr || ""))) {
      return { success: false, error: await this._describeEmptyScreenSources(native.error) };
    }
    return {
      success: false,
      error:
        "Native capture failed: " +
        String(_electronErr || "no frame from any tier") +
        (native.error ? ` (${native.error})` : "") +
        ` [tiers — ${this._describeCaptureTiers(trail)}]`,
    };
  };

  // Front-window bounds for an app (macOS). Returns logical {x,y,width,height}.
  _p.resolveWindowRect = _p._resolveWindowRect = async function _resolveWindowRect(appName) {
    if (process.platform !== "darwin") return null;
    let execFile;
    try {
      ({ execFile } = require("child_process"));
    } catch (_e) {
      return null;
    }
    const safe = String(appName).replace(/["\\]/g, "");
    const run = (cmd) =>
      new Promise((resolve) => {
        try {
          execFile("osascript", ["-e", cmd], { timeout: 4000 }, (err, stdout) =>
            resolve(err ? null : String(stdout).trim()),
          );
        } catch (_e) {
          resolve(null);
        }
      });
    const pos = await run(`tell application "System Events" to tell process "${safe}" to get position of window 1`);
    const size = await run(`tell application "System Events" to tell process "${safe}" to get size of window 1`);
    if (!pos || !size) return null;
    const p = pos.split(",").map((n) => parseInt(n.trim(), 10));
    const s = size.split(",").map((n) => parseInt(n.trim(), 10));
    if (p.length < 2 || s.length < 2) return null;
    if ([p[0], p[1], s[0], s[1]].some((n) => Number.isNaN(n))) return null;
    if (s[0] <= 0 || s[1] <= 0) return null;
    return { x: p[0], y: p[1], width: s[0], height: s[1] };
  };

  // Labelled coordinate grid — logical coordinates so the model can name exact
  // positions ("the plaque sits at x≈1180 y≈640") instead of guessing.
  _p.buildGridSvg = _p._buildGridSvg = function _buildGridSvg(w, h, originX, originY, logicalW, logicalH, scale) {
    const targetPx = 110; // aim for a line every ~110 physical px, never cluttered
    const rawStep = targetPx / (scale || 1);
    const niceSteps = [25, 50, 100, 200, 250, 500, 1000];
    let step = niceSteps.find((n) => n >= rawStep) || 1000;

    const parts = [];
    parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">`);
    const stroke = 'stroke="rgba(220,0,0,0.45)" stroke-width="1"';
    const txt =
      'font-family="Menlo,monospace" font-size="13" fill="#d00000" ' +
      'stroke="#ffffff" stroke-width="3" paint-order="stroke"';

    for (let gx = 0; gx <= logicalW + 1; gx += step) {
      const px = Math.round(gx * scale);
      if (px > w) break;
      parts.push(`<line x1="${px}" y1="0" x2="${px}" y2="${h}" ${stroke}/>`);
      if (px + 6 < w) {
        parts.push(`<text x="${px + 3}" y="16" ${txt}>${originX + gx}</text>`);
      }
    }
    for (let gy = 0; gy <= logicalH + 1; gy += step) {
      const py = Math.round(gy * scale);
      if (py > h) break;
      parts.push(`<line x1="0" y1="${py}" x2="${w}" y2="${py}" ${stroke}/>`);
      if (py + 18 < h) {
        parts.push(`<text x="${3}" y="${py + 15}" ${txt}>${originY + gy}</text>`);
      }
    }
    // Corner stamp: absolute origin of this crop, so coords are unambiguous.
    parts.push(
      `<rect x="0" y="${Math.max(0, h - 26)}" width="${Math.min(w, 300)}" height="26" fill="rgba(0,0,0,0.72)"/>`,
    );
    parts.push(
      `<text x="6" y="${Math.max(16, h - 8)}" font-family="Menlo,monospace" font-size="13" fill="#ffffff">origin ${originX},${originY} · ${logicalW}x${logicalH}</text>`,
    );
    parts.push("</svg>");
    return parts.join("");
  };

  // ============================================
  // WATCH_SCREEN FRAME PROVIDER — silent in-process capture
  // ============================================
  // watch_screen needs MANY frames in a row. _doTakeScreenshot() is the wrong
  // primitive for that: it writes into projects/screenshots, pushes every file to
  // the chat and re-runs the approval gate on each call — an 8-frame window would
  // mean 8 permission prompts and 8 chat attachments. This variant writes exactly
  // where the caller asks and never notifies.
  _p.captureScreenFrameSilent = _p._captureScreenFrameSilent = async function _captureScreenFrameSilent(destPath) {
    if (!destPath) return { success: false, error: "destPath required" };
    try {
      cfs.ensureFrameDirSync(path.dirname(destPath));
    } catch (_e) {
      // dir may already exist — EEXIST is not fatal here
      logError("frame_dir_create", _e);
    }

    // 1) nut.js (native, fastest)
    if (this.__nut && this.__nut.load() && _hasDisplayToCapture()) {
      try {
        const nutScreen = this.__nut.screen;
        const dir = path.dirname(destPath);
        const base = path.basename(destPath, path.extname(destPath));
        nutScreen.config.resourceDirectory = dir;
        const produced = await nutScreen.capture(base);
        if (produced) {
          const p = String(produced);
          const abs = path.isAbsolute(p) ? p : path.join(dir, p);
          if (cfs.frameExistsSync(abs)) {
            if (abs !== destPath) {
              cfs.copyFrameSync(abs, destPath);
              try {
                cfs.removeTmpFrameSync(abs);
              } catch (_rm) {
                // leftover copy is harmless; tmp sweep will collect it
                logError("nut_tmp_cleanup", _rm);
              }
            }
            return { success: true, path: destPath, via: "nut" };
          }
        }
      } catch (e) {
        logger.debug("[ToolExecutor] nut silent capture failed, falling back to Electron:", e.message);
      }
    }

    // 2) Electron desktopCapturer
    let _electronErr = null;
    try {
      const { desktopCapturer } = require("electron");
      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: 1280, height: 800 },
      });
      if (!sources.length) {
        _electronErr = "desktopCapturer returned no screen sources";
      } else {
        cfs.writeFrameSync(destPath, sources[0].thumbnail.toPNG());
        return { success: true, path: destPath, via: "electron" };
      }
    } catch (e) {
      _electronErr = (e && e.message) || String(e);
      logger.debug("[ToolExecutor] electron frame capture failed:", _electronErr);
    }

    // 3) [P3-140] OS binary — watch_screen frames died with the same broken
    //    Electron capture path. Silence is a feature here, so this tier only
    //    swaps the source of the frame, never adds a chat message.
    const native = await this._nativeScreenCapture(destPath);
    if (native.success) return native;
    return {
      success: false,
      error: await this._describeEmptyScreenSources(native.error || _electronErr),
    };
  };
}

module.exports = { applyScreenshotCaptureEngineMixin, _emptyScreenSourcesMessage, _hasDisplayToCapture };
