// [AME C483] nut.js loader family — extracted verbatim from tool-executor.js (C224 live-getter idiom)
// Lazy-loads nut.js (fork first, premium fallback) so desktop automation degrades
// gracefully to AppleScript/shell when the native package is not installed.
const logger = require("../runtime/logger");
const { tryRequireResult } = require("../runtime/util/optional-module");

// Design Intelligence removed — will be replaced by MCP UI/UX Max Pro plugin
// nut.js imports — lazy loaded to avoid crash if not installed
let nutMouse, nutKeyboard, nutScreen, nutStraightTo, nutPoint, nutButton, nutKey;
let nutLoaded = false;
let nutLoadAttempted = false;
let nutLoadPromise = null;

function bindNutJs(nutjs) {
  nutMouse = nutjs.mouse;
  nutKeyboard = nutjs.keyboard;
  nutScreen = nutjs.screen;
  nutStraightTo = nutjs.straightTo;
  nutPoint = nutjs.Point;
  nutButton = nutjs.Button;
  nutKey = nutjs.Key;
  if (nutMouse?.config) {
    nutMouse.config.autoDelayMs = 80;
    // P0 app-control (UI-TARS NutJSOperator): fast deliberate mouse — 3600
    // px/s moves instantly-ish but still lands human-readable on screen.
    nutMouse.config.mouseSpeed = 3600;
  }
  if (nutKeyboard?.config) nutKeyboard.config.autoDelayMs = 30;
  nutLoaded = true;
  logger.debug("[ToolExecutor] nut.js loaded successfully");
  return true;
}

async function ensureNutJsLoaded() {
  if (nutLoaded) return true;
  if (nutLoadPromise) return nutLoadPromise;

  nutLoadAttempted = true;
  nutLoadPromise = (async () => {
    // Try fork first (original package deprecated/removed from npm)
    const candidates = ["@nut-tree/nut-js", "@nut-tree-fork/nut-js"]; // Premium first, fork fallback
    for (const pkg of candidates) {
      try {
        const _cjs = tryRequireResult(pkg);
        if (_cjs.ok) return bindNutJs(_cjs.module);
        const requireError = _cjs.error;
        if (!String(requireError?.message || "").includes("ES Module")) {
          if (requireError && requireError.code === "MODULE_NOT_FOUND") continue; // try next
          throw requireError;
        }
        const nutjsModule = await import(pkg);
        return bindNutJs(nutjsModule);
      } catch (e) {
        if (e.code === "MODULE_NOT_FOUND") continue;
        // Other errors — log and try next
        logger.debug(`[ToolExecutor] ${pkg} load failed:`, e.message);
      }
    }
    // nut.js not available — desktop automation uses AppleScript/shell fallback
    return false;
  })();

  return nutLoadPromise;
}

function loadNutJs() {
  if (nutLoaded) return true;
  if (!nutLoadAttempted) {
    ensureNutJsLoaded().catch((e) => logger.debug("[ToolExecutor] nut.js load error:", e.message));
  }
  return nutLoaded;
}

// Key mapping for nut.js
function getNutKey(keyName) {
  if (!nutKey) return null;
  const map = {
    enter: nutKey.Enter,
    return: nutKey.Enter,
    tab: nutKey.Tab,
    escape: nutKey.Escape,
    esc: nutKey.Escape,
    space: nutKey.Space,
    backspace: nutKey.Backspace,
    delete: nutKey.Delete,
    up: nutKey.Up,
    down: nutKey.Down,
    left: nutKey.Left,
    right: nutKey.Right,
    home: nutKey.Home,
    end: nutKey.End,
    pageup: nutKey.PageUp,
    pagedown: nutKey.PageDown,
    f1: nutKey.F1,
    f2: nutKey.F2,
    f3: nutKey.F3,
    f4: nutKey.F4,
    f5: nutKey.F5,
    f6: nutKey.F6,
    f7: nutKey.F7,
    f8: nutKey.F8,
    f9: nutKey.F9,
    f10: nutKey.F10,
    f11: nutKey.F11,
    f12: nutKey.F12,
    f13: nutKey.F13,
    f14: nutKey.F14,
    f15: nutKey.F15,
    f16: nutKey.F16,
    f17: nutKey.F17,
    f18: nutKey.F18,
    f19: nutKey.F19,
    f20: nutKey.F20,
    f21: nutKey.F21,
    f22: nutKey.F22,
    f23: nutKey.F23,
    f24: nutKey.F24,
    ctrl: nutKey.LeftControl,
    control: nutKey.LeftControl,
    alt: nutKey.LeftAlt,
    shift: nutKey.LeftShift,
    win: nutKey.LeftSuper,
    super: nutKey.LeftSuper,
    meta: nutKey.LeftSuper,
    a: nutKey.A,
    b: nutKey.B,
    c: nutKey.C,
    d: nutKey.D,
    e: nutKey.E,
    f: nutKey.F,
    g: nutKey.G,
    h: nutKey.H,
    i: nutKey.I,
    j: nutKey.J,
    k: nutKey.K,
    l: nutKey.L,
    m: nutKey.M,
    n: nutKey.N,
    o: nutKey.O,
    p: nutKey.P,
    q: nutKey.Q,
    r: nutKey.R,
    s: nutKey.S,
    t: nutKey.T,
    u: nutKey.U,
    v: nutKey.V,
    w: nutKey.W,
    x: nutKey.X,
    y: nutKey.Y,
    z: nutKey.Z,
    0: nutKey.Num0,
    1: nutKey.Num1,
    2: nutKey.Num2,
    3: nutKey.Num3,
    4: nutKey.Num4,
    5: nutKey.Num5,
    6: nutKey.Num6,
    7: nutKey.Num7,
    8: nutKey.Num8,
    9: nutKey.Num9,
  };
  const resolved = map[keyName.toLowerCase()];
  return resolved !== undefined && resolved !== null ? resolved : null;
}

// Live getters — mutable state must stay live across require boundary (C224)
module.exports = {
  bindNutJs,
  ensureNutJsLoaded,
  loadNutJs,
  getNutKey,
  get nutMouse() {
    return nutMouse;
  },
  get nutKeyboard() {
    return nutKeyboard;
  },
  get nutScreen() {
    return nutScreen;
  },
  get nutStraightTo() {
    return nutStraightTo;
  },
  get nutPoint() {
    return nutPoint;
  },
  get nutButton() {
    return nutButton;
  },
  get nutKey() {
    return nutKey;
  },
  get nutLoaded() {
    return nutLoaded;
  },
  get nutLoadAttempted() {
    return nutLoadAttempted;
  },
  get nutLoadPromise() {
    return nutLoadPromise;
  },
};
