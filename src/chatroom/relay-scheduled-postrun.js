// Scheduled task post-run policy family.
// Dependencies are injected so this family does not capture relay module state.

// ─────────────────────────────────────────────────────────────────────────────
// [AME W1109 2026-11-09] Post-run error reporting — bounded.
// Before this band had 3 unobservable failure paths: two EMPTY catches
// (idleStreak reset, cancelTask during AUTO_PAUSE) and a fatal catch that
// logged only `e.message`. Consequences: (a) an idle-streak reset that keeps
// failing is invisible, so a task can be auto-paused on a stale streak with no
// trace of why; (b) `e.message` is leak-prone — Electron/fs messages embed
// absolute paths and channel tokens (D26-F001) — and it lands in a diag log
// that outlives the session.
// Bounded exactly like relay-scheduled-tasks.js logError(): one line per code,
// max 8 distinct codes per process, so a stuck 10-min recurring task can never
// flood the diag log. Never throws — this runs on the error path.
// ─────────────────────────────────────────────────────────────────────────────
const _POSTRUN_ERR_MAX_CODES = 8;
const _postrunErrCodes = new Set();
let _postrunDiagFailures = 0;

function logError(diag, code, err, ctx = "") {
  if (_postrunErrCodes.has(code)) return;
  if (_postrunErrCodes.size >= _POSTRUN_ERR_MAX_CODES) return;
  _postrunErrCodes.add(code);
  const name = (err && (err.name || (err.constructor && err.constructor.name))) || "Error";
  const errno = (err && (err.code || err.errno)) || "n/a";
  try {
    diag(`POSTRUN_ERR code=${code} name=${name} errno=${errno}${ctx ? ` ctx=${ctx}` : ""}`);
  } catch (_) {
    // A throwing logger (e.g. diag rotation on a full disk) must never break the
    // fire cycle. Counted rather than swallowed blind, so the condition stays
    // observable without re-entering the logger.
    _postrunDiagFailures += 1;
  }
}

function makeRelayPostRun({ diag, relayFailStreaks, schedIdleFlags, relayFailTtlMs }) {
  const _diag = diag;
  const _relayFailStreaks = relayFailStreaks;
  const _RELAY_FAIL_TTL_MS = relayFailTtlMs;

  return async function (task, success) {
    try {
      if (!task?.id || !this.scheduler) return;
      if (success) {
        _relayFailStreaks.delete(task.id);
        // IDLE STREAK: a fire that did real work (no idle report) clears the count.
        try {
          const _idleReported = this.__schedIdleFlags && this.__schedIdleFlags.get(task.id);
          if (!_idleReported) {
            const _liveT = this.scheduler.store?.getTasks?.().find((x) => x.id === task.id);
            if (_liveT && Number(_liveT.idleStreak || 0) > 0) {
              this.scheduler.store.updateTask(task.id, { idleStreak: 0 });
              _diag(`IDLE_STREAK_RESET id=${task.id} (real work done)`);
            }
          }
        } catch (e) {
          // A failed reset only means the streak survives one more cycle — the
          // chain-next and delivery paths below must still run.
          logError(_diag, "postrun_idle_reset", e, `id=${task.id}`);
        }
        // D4: chain the next fire +2min for relay-class intervals only.
        // Daily/weekly/monitor tasks keep their exact schedules.
        const iv = task.intervalMs;
        if (iv && iv > 0 && iv <= 30 * 60 * 1000) {
          const next = Date.now() + 120000;
          const live = this.scheduler.store?.getTasks?.().find((x) => x.id === task.id);
          if (live && live.active !== false && (!live.nextFireAt || live.nextFireAt > next)) {
            this.scheduler.store.updateTask(task.id, { nextFireAt: next });
            this.scheduler._armRecurring({ ...live, nextFireAt: next });
            _diag(`CHAIN_NEXT id=${task.id} nextFireAt=+2min (relay back-to-back)`);
          }
        }
        return;
      }
      const cur = _relayFailStreaks.get(task.id) || { n: 0, ts: Date.now() };
      if (Date.now() - cur.ts > _RELAY_FAIL_TTL_MS) cur.n = 0;
      cur.n += 1;
      cur.ts = Date.now();
      _relayFailStreaks.set(task.id, cur);
      if (cur.n >= 5) {
        _relayFailStreaks.delete(task.id);
        let cancelled = false;
        try {
          cancelled = this.scheduler.cancelTask(task.id) !== undefined;
        } catch (e) {
          // The auto-pause message is still delivered below, so Boss learns about
          // the pause even if the scheduler-level cancel itself failed.
          logError(_diag, "postrun_cancel_task", e, `id=${task.id}`);
        }
        _diag(`AUTO_PAUSE id=${task.id} streak=5 cancelled=${cancelled}`);
        const pauseMsg =
          "\ud83d\uded1 **Auto-paused: " +
          String(task?.message || task?.label || task.id).slice(0, 60) +
          "** \u2014 5 consecutive fire failures (model/API lane down). " +
          "Re-arm with manage_schedule_task once the lane is healthy.";
        await this._deliverScheduledResult(task, pauseMsg, "auto-pause");
      }
    } catch (e) {
      // Never log e.message (absolute paths / channel tokens, D26-F001).
      logError(_diag, "postrun_fatal", e, `id=${task?.id || "?"}`);
    }
  };
}

module.exports = { makeRelayPostRun };
// Test/pin surface: number of times the injected diag itself threw.
module.exports.__diagFailures = () => _postrunDiagFailures;
