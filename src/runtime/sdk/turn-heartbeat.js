"use strict";
// [P3-85 2026-10-29] Turn heartbeat — a fresh file means "a turn is LIVE right now".
// deploy-main-sync.sh checks this BEFORE kickstarting an agent, so a teammate
// push can never kill an in-flight turn (the last remaining mid-task stop
// cause on the shared MacBook — the 2026-10-29 restart wave kickstarted
// Brian/David every ~15-30 min while commits landed).
//
// Written at: run start, every step finish, every tool dispatch, and before
// each turn-resume wait. Readers treat it as advisory: absence/staleness
// never blocks anything; freshness defers restarts (busy-signal).
// Never throws into the turn — failures are logged at debug level.

const fs = require("fs");
const path = require("path");
const logger = require("../logger.js");
const { getPath } = require("../paths.js");

const HEARTBEAT_FRESH_MS = 180_000;

function heartbeatPath(dataDir) {
  return dataDir ? path.join(getPath("systemDir", dataDir), "run-heartbeat") : null;
}

/** Advisory liveness touch. Cheap (two fs ops). Safe to call per step/tool. */
function touch(dataDir) {
  const p = heartbeatPath(dataDir);
  if (!p) return;
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, String(Date.now()));
  } catch (e) {
    logger.debug(`[TurnHeartbeat] touch skipped: ${e && e.message ? e.message : e}`);
  }
}

/** True when a heartbeat was written within the freshness window. */
function isFresh(dataDir, maxAgeMs = HEARTBEAT_FRESH_MS) {
  const p = heartbeatPath(dataDir);
  if (!p) return false;
  try {
    const ms = parseInt(fs.readFileSync(p, "utf8").trim(), 10);
    if (!Number.isFinite(ms)) return false;
    return Date.now() - ms < maxAgeMs;
  } catch (e) {
    logger.debug(`[TurnHeartbeat] read skipped: ${e && e.message ? e.message : e}`);
    return false;
  }
}

module.exports = { touch, isFresh, heartbeatPath, HEARTBEAT_FRESH_MS };
