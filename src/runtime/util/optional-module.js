// optional-module.js — ONE owner for "load this module if it is installed".
//
// Why this file exists (2026-11-19, ESLint security/detect-non-literal-require):
//   Five call sites needed `require(<computed>)` because the module is genuinely optional: a plugin, an
//   integration connector, a native backend that may or may not be installed, a locale pack. The rule is
//   syntactic — it cannot know the argument came from a constant list this repo owns — so each site carried its
//   own warning and its own ad-hoc try/catch.
//
//   Concentrating it here means: one place decides what "optional" means, one place logs the miss, and the lint
//   exemption is declared once, on this file, with this comment as the reason. Everything else uses the owner.
//
// Contract:
//   tryRequire(name, fallback)            -> module | fallback, never throws
//   tryRequireFrom(roots, basename, fb)   -> first hit across candidate roots, never throws
"use strict";

const path = require("path");

/**
 * Load an optional module by name. Returns `fallback` (default undefined) when it is not installed or fails to
 * evaluate — a missing optional dependency is a supported state, not an error.
 */
function tryRequire(name, fallback) {
  try {
    return require(name);
  } catch (_e) {
    return fallback;
  }
}

/**
 * Load `basename` from the first readable candidate root. Used by loaders that search several install layouts.
 * Returns `fallback` when no root provides it.
 */
function tryRequireFrom(roots, basename, fallback) {
  for (const root of roots || []) {
    try {
      return require(path.join(root, basename));
    } catch (_e) {
      /* expected: this layout does not contain the module — try the next root */
      if (global.YOY_DEBUG) console.warn("[optional-module] require failed:", path.join(root, basename), (_e && _e.message) || _e);
    }
  }
  return fallback;
}


/**
 * Result-shaped variant for callers that must report WHY a module failed (registry loaders, connector loaders).
 * Never throws: `{ ok: true, module }` or `{ ok: false, error }`.
 */
function tryRequireResult(name) {
  try {
    return { ok: true, module: require(name) };
  } catch (error) {
    return { ok: false, error };
  }
}

module.exports = { tryRequire, tryRequireFrom, tryRequireResult };
