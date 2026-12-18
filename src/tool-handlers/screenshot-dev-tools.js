/**
 * Screenshot + Dev-Mode Tools Mixin
 * Extracted from tool-executor.js — Wave 3 split phase 4
 * Methods: entry bands + probes (see screenshot-entry-band.js / -capture-engine.js / -devmode-band.js)
 *
 * nut.js screen capture: uses this.__nut (live binding from tool-executor.js)
 * Electron desktopCapturer fallback for headless/QA contexts.
 */

let logger;
try { logger = require("../runtime/logger"); } catch (e) { logger = console; }
const fs = require("fs");
const path = require("path");
const { getPath: _getPath } = require("../runtime/paths"); // canonical path map

// [C521] capture-engine family (W106 logical screen + W96 region crop + P3-140 native
// tier + P3-161 tier budgets + window rect + grid SVG + silent frames) moved verbatim
// to sibling module screenshot-capture-engine.js (single direction, no cycle).
// _emptyScreenSourcesMessage (P3-81 wording contract) moved with the family and is
// imported back below so the entry bands keep their verbatim call sites.
const { applyScreenshotCaptureEngineMixin, _emptyScreenSourcesMessage } = require("./screenshot-capture-engine");
// [C522] devMode band (_buildAndDeploy) verbatim lift — applied below
const { applyScreenshotDevModeBandMixin } = require("./screenshot-devmode-band");
const { applyScreenshotEntryBandMixin } = require("./screenshot-entry-band"); // [C523] entry bands

function applyScreenshotDevMixin(ToolExecutor) {
const _p = ToolExecutor.prototype;
  applyScreenshotCaptureEngineMixin(ToolExecutor); // [C521] engine family (self-applying)
  applyScreenshotDevModeBandMixin(ToolExecutor); // [C522] devMode band (self-applying)
  applyScreenshotEntryBandMixin(ToolExecutor); // [C523] entry bands (self-applying)


// Probe: can this process see ANY window? Returns the count, or null when the
// probe itself is unavailable (no electron module / no desktopCapturer).
_p._countCapturableWindows = async function _countCapturableWindows() {
  try {
    const { desktopCapturer } = require("electron");
    if (!desktopCapturer) return null;
    const wins = await desktopCapturer.getSources({
      types: ["window"],
      thumbnailSize: { width: 1, height: 1 },
    });
    return Array.isArray(wins) ? wins.length : null;
  } catch (_e) {
    return null;
  }
};

// [P3-140] The one probe that actually names the cause. Independent of
// desktopCapturer, and never throws: returns "granted" | "denied" |
// "restricted" | "not-determined" | "unknown".
_p._screenRecordingStatus = function _screenRecordingStatus() {
  try {
    const { systemPreferences } = require("electron");
    if (!systemPreferences || typeof systemPreferences.getMediaAccessStatus !== "function")
      return "unknown";
    const s = systemPreferences.getMediaAccessStatus("screen");
    return typeof s === "string" && s ? s : "unknown";
  } catch (_e) {
    return "unknown";
  }
};

// Native tier gate. Only meaningful inside the Electron app: a node/vitest run
// must never silently grab the real screen (privacy + determinism).
_p._nativeTierAllowed = function _nativeTierAllowed() {
  return !!(process.versions && process.versions.electron);
};

// Whole-screen capture through the OS binary — the tier that works when
// Electron's desktopCapturer does not (P3-140). timeoutMs is threaded through so
// the caller can bound this tier instead of letting it eat the tool's own guard.
_p._nativeScreenCapture = async function _nativeScreenCapture(destPath, timeoutMs) {
  if (!this._nativeTierAllowed()) {
    return {
      success: false,
      error: "not running under Electron, so the native capture tier was skipped",
    };
  }
  try {
    const { captureWithScreencapture } = require("./screencapture-native");
    return await captureWithScreencapture({ destPath, platform: process.platform, timeoutMs });
  } catch (e) {
    return { success: false, error: `native screencapture threw: ${(e && e.message) || e}` };
  }
};

// Same probe, formatted for the agent.
_p._describeEmptyScreenSources = async function _describeEmptyScreenSources(nativeError) {
  return _emptyScreenSourcesMessage(await this._countCapturableWindows(), {
    mediaStatus: this._screenRecordingStatus(),
    nativeError,
  });
};
// ============================================
// [C523] SCREENSHOT ENTRY BANDS — _takeScreenshot (approval + 10s hang guard),
// _doTakeScreenshot (nut.js -> Electron -> native fallback), _doTakeScreenshotRegion
// (W96 region/zoom/grid + W106 logical->physical) moved verbatim to sibling module
// screenshot-entry-band.js (single direction, no cycle); self-applies via
// applyScreenshotEntryBandMixin above.
// ============================================
// [C522] DEV MODE TOOLS band (_buildAndDeploy, HQ devMode-only pipeline)
// moved verbatim to sibling module screenshot-devmode-band.js (single direction,
// no cycle); self-applies inside applyScreenshotDevMixin above.
}

module.exports = { applyScreenshotDevMixin };
