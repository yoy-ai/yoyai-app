/**
 * Webhook port resolution - single owner.
 *
 * History (2026-11-21): chatroom-init read `ctx.HQ_CONFIG?.ports?.webhook ?? loadConfig()...  ?? 3847`.
 * In the current ctx shape the build config is reached through `ctx.getHQ_CONFIG()`, not
 * `ctx.HQ_CONFIG`, so the first term was always undefined and every non-HQ instance silently
 * fell through to 3847 - the first instance's port. Fleet evidence: Jason (HugoDay, config
 * ports.webhook=3848) booted on 3847, hit EADDRINUSE, spent 10s retrying, then relocated to
 * 3849 and logged "Listening on 3849, NOT the configured 3847"; the canary instance configured
 * 3849 did the same in reverse. Cloudflare tunnels then dialled a port nobody was on.
 *
 * Priority (highest first):
 *   1. HQ / build config ports.webhook   (YOY_BUILD_CONFIG, per-instance)
 *   2. app config.json ports.webhook     (user setting)
 *   3. default (3847)
 */
"use strict";

const DEFAULT_WEBHOOK_PORT = 3847;

/**
 * Read ports.webhook straight from the YOY_BUILD_CONFIG file. Deliberately dependency-free and
 * fail-open: a missing/broken file must never stop a boot, it just leaves the next priority to
 * decide. Cached per path+mtime so repeated calls (chatroom init runs once, but IPC handlers may
 * ask) do not re-read the disk.
 */
let _fileCache = { path: null, mtimeMs: 0, port: null };
function _readBuildConfigFile(env, warn) {
  const file = env && env.YOY_BUILD_CONFIG;
  if (!file || typeof file !== "string") return null;
  try {
    const fs = require("fs");
    const st = fs.statSync(file);
    if (_fileCache.path === file && _fileCache.mtimeMs === st.mtimeMs) return _fileCache.port;
    const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
    const port = _validPort(cfg && cfg.ports && cfg.ports.webhook);
    _fileCache = { path: file, mtimeMs: st.mtimeMs, port };
    if (!port) warn(`[Webhook] build config ${file} has no ports.webhook`);
    return port;
  } catch (err) {
    warn(`[Webhook] build config file unreadable (${file}): ${err && err.message ? err.message : String(err)}`);
    return null;
  }
}

function _validPort(value) {
  const n = typeof value === "string" ? Number.parseInt(value, 10) : value;
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : null;
}

/**
 * @param {object} deps
 * @param {Function} [deps.getHqConfig] returns the build config (may throw)
 * @param {object}   [deps.hqConfig]    already-resolved build config
 * @param {Function} [deps.loadConfig]  returns app config
 * @param {number}   [deps.defaultPort]
 * @param {Function} [deps.warn]        logger
 * @returns {{port:number, source:"build-config"|"app-config"|"default"}}
 */
function resolveWebhookPort(deps = {}) {
  const warn = typeof deps.warn === "function" ? deps.warn : () => {};

  let hq = deps.hqConfig || null;
  if (!hq && typeof deps.getHqConfig === "function") {
    try {
      hq = deps.getHqConfig() || null;
    } catch (err) {
      warn(`[Webhook] build config unavailable: ${err && err.message ? err.message : String(err)}`);
      hq = null;
    }
  }

  const fromBuild = _validPort(hq && hq.ports && hq.ports.webhook);
  if (fromBuild) return { port: fromBuild, source: "build-config" };

  // 1b. The build config file itself. ctx.getHQ_CONFIG() is often not wired yet when the
  // webhook server is constructed, so a fleet instance silently lost its per-instance port and
  // fell through to the stale app config in <dataRoot>/system/config.json. Live evidence
  // 2026-11-21: Ivan's build config says 3869, his app config still says 3878 (written Nov 9),
  // and he listened on 3878 while three siblings fought over 3847/3848/3849.
  const fromEnv = _readBuildConfigFile(deps.env || process.env, warn); // callers rarely pass env - default to the real one
  if (fromEnv) return { port: fromEnv, source: "build-config-file" };

  let appConfig = null;
  if (typeof deps.loadConfig === "function") {
    try {
      appConfig = deps.loadConfig() || null;
    } catch (err) {
      warn(`[Webhook] app config unavailable: ${err && err.message ? err.message : String(err)}`);
      appConfig = null;
    }
  }
  const fromApp = _validPort(appConfig && appConfig.ports && appConfig.ports.webhook);
  if (fromApp) return { port: fromApp, source: "app-config" };

  return { port: _validPort(deps.defaultPort) || DEFAULT_WEBHOOK_PORT, source: "default" };
}

module.exports = { resolveWebhookPort, DEFAULT_WEBHOOK_PORT, _readBuildConfigFile };
