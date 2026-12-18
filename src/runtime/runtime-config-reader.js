/**
 * runtime-config-reader.js — Electron-free config reader (cycle-breaker)
 * ─────────────────────────────────────────────────────────────────────
 * WHY THIS EXISTS:
 *   src/tools/cdp-browser.js used `require('../main').loadConfig?.()` — but
 *   main.js has NO module.exports, so that ALWAYS returned undefined. The
 *   custom CDP port (ports.cdp) and real-profile mode (security.browserMode)
 *   silently never worked, AND the require created 3 circular-dependency
 *   cycles (cdp-browser → main → relay → tool-executor → browser-cascade →
 *   cdp-browser).
 *
 * WHAT THIS DOES:
 *   Reads system/config.json directly from disk — no Electron dependency,
 *   no main.js require, no cycles. Data dir resolution matches main.js:
 *     1. YOY_DATA_DIR env override (HQ builds / testing)
 *     2. Electron app.getPath("userData") when inside the main process
 *     3. paths.js getDataDir() canonical fallback
 *
 *   No caching — reads disk on every call, same freshness semantics as
 *   main.js loadConfig(). API keys stay _encrypted here; readers needing
 *   plaintext keys must use the injected loadConfig. This reader is for
 *   non-secret config only (ports, security mode, feature flags).
 */



const fs = require("fs");

function resolveDataDir() {
  // 1. Env overrides — same precedence as main.js / paths.js
  //    YOY_DATA_DIR: explicit override (testing)
  //    YOY_DATA_ROOT: HQ build signal, inherited by child processes where
  //                   require("electron") fails (set by main.js top-level)
  if (process.env.YOY_DATA_DIR) return process.env.YOY_DATA_DIR;
  if (process.env.YOY_DATA_ROOT) return process.env.YOY_DATA_ROOT;

  // 2. Inside the Electron main process: userData is the truth
  try {
    const electron = require("electron");
    if (electron?.app?.getPath) {
      const p = electron.app.getPath("userData");
      if (p) return p;
    }
  } catch (_) { /* not inside Electron — fall through */ }

  // 3. Canonical fallback (same as paths.js getDataDir)
  const { getDataDir } = require("./paths");
  return getDataDir();
}

/**
 * Read system/config.json WITHOUT Electron. Returns {} on any failure.
 * Safe to require from any module — introduces zero cycles.
 */
function readConfig() {
  try {
    const dataDir = resolveDataDir();
    const { getPath } = require("./paths");
    const configFile = getPath("config", dataDir);
    if (!fs.existsSync(configFile)) return {};
    return JSON.parse(fs.readFileSync(configFile, "utf8"));
  } catch (_) {
    return {};
  }
}

module.exports = { readConfig };
