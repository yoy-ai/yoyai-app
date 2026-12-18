/**
 * relay-mission-methods.js — Mission abort band extracted from relay.js (AME C491).
 *
 * Owns abortCurrentMission — the user-facing "stop the mission" entry point that
 * fans out across every abort surface: active AutoLoop sessions, the YAR agent's
 * AbortController, active child processes (toolExecutor.killActivePids), and the
 * legacy _taskAbortController — then flips _missionKilled for a 5s window so
 * in-flight pipeline checkpoints bail out (see the tail guard in relay.js
 * _processMessage). Verbatim move from relay.js L320 @ pin 185e4ac80 (42L/1.5KB).
 *
 * Class-less prototype mixin (same idiom as relay-desktop-notify.js / C490).
 * r92 G3 previously pinned this band's adjacency to _processMessage inside
 * relay.js; the guard was re-pointed at this file at the C491 cut. Mixin is
 * applied at the bottom of relay.js.
 */
const logger = require("../runtime/logger");

function applyMissionMethods(proto) {
  proto.abortCurrentMission = function () {
    let stopped = false;
    // 0. Abort any active AutoLoop sessions first
    if (this.autoLoop) {
      try {
        const active = this.autoLoop.listActive();
        if (active.length > 0) {
          this.autoLoop.abortAll();
          stopped = true;
          logger.debug(`[Relay] AutoLoop aborted ${active.length} session(s)`);
        }
      } catch (_) {
        if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
      }
    }
    // 1. Abort via the agent's AbortController (the real one that works)
    if (this.yar && typeof this.yar.abort === "function") {
      stopped = this.yar.abort("user-stop") || stopped;
      logger.debug("[Relay] yar.abort() result:", stopped);
    }
    // 2. Kill any active child processes (shell_exec, etc.) that ignore abort signal
    if (this.yar?.toolExecutor && typeof this.yar.toolExecutor.killActivePids === "function") {
      const killed = this.yar.toolExecutor.killActivePids();
      if (killed > 0) {
        stopped = true;
        logger.info("[Relay] Killed " + killed + " child process(es) on user abort");
      }
    }
    // 3. Also try legacy controller
    if (this._taskAbortController) {
      this._taskAbortController.abort();
      this._taskAbortController = null;
      stopped = true;
    }
    // 3. Force-kill any pending Promise by rejecting
    // [A5 FIX 2026-11-23] tag the kill source + token, so the 5s timer cannot clobber a
    // LATER kill and so a fresh user send can invalidate THIS window (relay.js _processMessage).
    this._missionKilled = true;
    this._missionKillSource = "user-stop";
    const _killTok = (this._missionKillToken = (this._missionKillToken || 0) + 1);
    setTimeout(() => {
      if (this._missionKillToken !== _killTok) return;
      this._missionKilled = false;
      this._missionKillSource = null;
    }, 5000);
    return stopped;
  };

  /**
   * [A5 FIX 2026-11-23] Called at the top of every new user turn (_processMessage).
   * A user-stop kill window is scoped to the turn that was stopped: a fresh send must
   * not inherit it, or the new answer's pipeline checkpoints bail out and the user sees
   * a hang/empty bubble after Stop-then-send-within-5s. Smart-merge kills are left alone
   * (their suppression protects the merge re-run and is already scoped per topic).
   * @returns {boolean} true when a stale user-stop kill was cleared
   */
  proto._clearUserStopKillOnNewTurn = function () {
    if (!this._missionKilled || this._missionKillSource !== "user-stop") return false;
    this._missionKilled = false;
    this._missionKillSource = null;
    if (this._missionKilledByTopic) this._missionKilledByTopic.clear();
    return true;
  };
}

module.exports = { applyMissionMethods };
