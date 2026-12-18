/**
 * whenReady BOOT DIAGNOSTICS: build-identity + auto-restart — extracted from src/main.js
 * (AME C188, HugoDay). Body VERBATIM from main.js Zone A @ 53745e40 (2026-10-22,
 * content-anchored 'Build identity: version...' .. before 'logger.debug("YOY starting...")').
 * Statement order unchanged. DI per whenready-lifecycle C187 idiom — ctx:
 * { YOY_RELEASE_VERSION } single key (const string binding, stable, direct pass).
 * Lazy require paths adjusted ./ -> ../ (this module lives one level deeper than main.js).
 */
const logger = require("../runtime/logger.js");
'use strict';

module.exports = function createWhenreadyBootDiag(ctx) {
  const { YOY_RELEASE_VERSION } = ctx;
  return function initWhenreadyBootDiag() {
  // Build identity: version + commit hash + drift vs origin/main.
  // Makes deploy lag visible — a pushed-but-not-loaded fix can no longer hide.
  try {
    const { formatBuildLine, getBuildInfo } = require("../runtime/build-info");
    const _bi = getBuildInfo();
    logger.debug(`[BUILD] ${formatBuildLine()}`);
    logger.debug(`[BUILD] branch=${_bi.branch} ahead=${_bi.ahead} behind=${_bi.behind} startedAt=${_bi.startedAt}`);
    if (_bi.behind > 0) {
      logger.debug(
        `[BUILD] ⚠️ WARNING: running code is ${_bi.behind} commit(s) BEHIND origin/main — restart to load latest fixes`,
      );
    }
  } catch (_e) {
    logger.debug(`Starting YOY AI v${YOY_RELEASE_VERSION}...`);
  }
  // Auto-restart (deploy-lag killer): verify last auto-restart actually loaded
  // the expected code, then watch origin/main — if we fall behind while idle,
  // self-restart instead of silently running stale code for days.
  try {
    const { AutoRestart } = require("../runtime/auto-restart");
    const _ar = new AutoRestart({ log: console.log });
    _ar.verifyOnBoot();
    const _arStart = _ar.start();
    if (!_arStart.started) {
      logger.debug(`[AutoRestart] not armed: ${_arStart.reason || "unknown"} — manual restarts still required`);
    }
  } catch (_e) {
    console.log(`[AutoRestart] unavailable in this environment: ${_e && _e.message}`);
  }
  };
};
