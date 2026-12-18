/**
 * canvas-cjk-fonts.js — one-time CJK font registration for Skia canvas engines
 *
 * ROOT-CAUSE FIX (2026-10-24): charts rendered via @napi-rs/canvas + chart.js
 * showed tofu boxes (□□□) for every CJK glyph. chart.js's default font family
 * is "Helvetica Neue, Helvetica, Arial, sans-serif" and neither engine had a
 * CJK font REGISTERED, so Skia fell back to .notdef glyphs for 中文/日本語/한국어.
 *
 * This module registers the first available system CJK font under the alias
 * "YOY CJK" (idempotent, cached per engine) and returns a CSS font-family
 * string that puts CJK-capable families BEFORE Helvetica so Latin text keeps
 * its look while CJK finally renders.
 *
 * Never throws — a missing font just means we keep the old behaviour.
 */

const fs = require("fs");

// Alias under which the registered font is exposed to the canvas.
const CJK_ALIAS = "YOY CJK";

// Font-family string: CJK-capable families first, Latin fallbacks after.
// "YOY CJK" resolves only when registration succeeded below; the other names
// help engines with real system fallback (puppeteer/Chromium for mermaid).
const CJK_FAMILY_STRING =
  '"' +
  CJK_ALIAS +
  '","PingFang SC","Hiragino Sans GB","Microsoft YaHei",' +
  '"Noto Sans CJK SC","Helvetica Neue",Helvetica,Arial,sans-serif';

// Candidate CJK font files, best first, per platform. TTC collections are
// supported by @napi-rs/canvas GlobalFonts.registerFromPath (v1.0.6+).
const CANDIDATES = {
  darwin: [
    "/System/Library/Fonts/PingFang.ttc",
    "/System/Library/Fonts/Hiragino Sans GB.ttc", // confirmed present on this machine
    "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
    "/System/Library/Fonts/STHeiti Light.ttc",
  ],
  win32: [
    "C:\\Windows\\Fonts\\msyh.ttc", // Microsoft YaHei
    "C:\\Windows\\Fonts\\msjh.ttc", // Microsoft JhengHei (TC)
    "C:\\Windows\\Fonts\\simhei.ttf",
  ],
  linux: [
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc",
  ],
};

const _state = { done: false, ok: false, alias: null, source: null, engine: null };

function _registerNapi() {
  let GlobalFonts;
  try {
    ({ GlobalFonts } = require("@napi-rs/canvas"));
  } catch (_) {
    return false;
  }
  if (!GlobalFonts || typeof GlobalFonts.registerFromPath !== "function") return false;
  for (const p of CANDIDATES[process.platform] || []) {
    try {
      if (!fs.existsSync(p)) continue;
      if (GlobalFonts.registerFromPath(p, CJK_ALIAS)) {
        _state.source = p;
        return true;
      }
    } catch (_) {
      /* try next candidate */
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    }
  }
  return false;
}

function _registerSkiaCanvas() {
  let FontLibrary;
  try {
    ({ FontLibrary } = require("skia-canvas"));
  } catch (_) {
    return false;
  }
  if (!FontLibrary || typeof FontLibrary.use !== "function") return false;
  for (const p of CANDIDATES[process.platform] || []) {
    try {
      if (!fs.existsSync(p)) continue;
      FontLibrary.use({ [CJK_ALIAS]: [p] });
      _state.source = p;
      return true;
    } catch (_) {
      /* try next candidate */
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    }
  }
  return false;
}

/**
 * Ensure a CJK font is registered for the active canvas engine.
 * @param {{name?: string}} [engine] engine descriptor from _resolveChartCanvasEngine()
 * @returns {{ok: boolean, alias: string|null, family: string|null, source: string|null}}
 */
function ensureChartCjkFonts(engine) {
  if (_state.done) {
    return {
      ok: _state.ok,
      alias: _state.ok ? CJK_ALIAS : null,
      family: _state.ok ? CJK_FAMILY_STRING : null,
      source: _state.source,
    };
  }
  _state.done = true;
  _state.engine = (engine && engine.name) || "";
  // Order follows _resolveChartCanvasEngine quality order.
  _state.ok =
    _state.engine === "skia-canvas"
      ? _registerSkiaCanvas() || _registerNapi()
      : _registerNapi() || _registerSkiaCanvas();
  return {
    ok: _state.ok,
    alias: _state.ok ? CJK_ALIAS : null,
    family: _state.ok ? CJK_FAMILY_STRING : null,
    source: _state.source,
  };
}

/** The CSS family string (also useful for mermaid/SVG themes) even before
 *  registration is attempted — harmless if "YOY CJK" is unresolved there. */
function cjkFamilyString() {
  return CJK_FAMILY_STRING;
}

module.exports = { ensureChartCjkFonts, cjkFamilyString, CJK_ALIAS };
