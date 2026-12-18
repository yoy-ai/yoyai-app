/**
 * AME Wave G11 — Runtime Bridge
 *
 * ─────────────────────────────────────────────────────────────────────────
 * BOSS DIRECTIVE (verbatim intent):
 *   "唔好用 set 死時間。當一個 pass / section 完全做完，先至自動（隔約 5 秒）
 *    再 fire 另一個 … 完成後先至出街 — 唔係定時 … 而家好多 workflow 都要
 *    user 一路督 … 我希望 telegram / desktop 真正零督。"
 *
 * This is the wiring that makes the engine live: it binds the AME
 * MissionScheduler (G10, event-driven completion chain) into the runtime
 * TaskScheduler (src/runtime/scheduler) so a mission self-drives from a real
 * runtime fire — no fixed timer, no hand-holding.
 *
 * Contract:
 *   - A task of `kind: "mission"` (or carrying a `missionId`) is ROUTED to a
 *     MissionHost instead of the one-shot LLM execution path.
 *   - MissionHost.run() drives the G10 chain to completion (session →
 *     completed → ~5s idle → next session). It NEVER fires mid-work.
 *   - The chain stops cleanly on COMPLETE / REVIEW / DEAD-END / LOCKED /
 *     ABORT / BUDGET and (except LOCKED / NOT_ACTIVE / ABORT) notifies the
 *     human — "有需要停嘅時候真係識得停".
 *   - Single-run per missionId: two fires can never double-drive the same
 *     mission (mirrors the G1 Single-Runner Lock at the host layer).
 */

const path = require("path");
const fs = require("fs");
const { MissionScheduler, DECISION } = require("./mission-scheduler");
const { runMission } = require("./continuation-host");
const { MissionStore, MISSION_STATUS } = require("./mission-store");
const UR = require("./user-report");

const MISSION_KIND = "mission";

/**
 * Is this a mission task (vs a normal reminder / recurring / monitor task)?
 * @param {object} task
 * @returns {boolean}
 */
function isMissionTask(task) {
  if (!task || typeof task !== "object") return false;
  if (task.kind === MISSION_KIND) return true;
  return typeof task.missionId === "string" && task.missionId.length > 0;
}

/**
 * Host: owns the live mission chains for a runtime TaskScheduler.
 */
class MissionHost {
  /**
   * @param {object} opts
   * @param {object}   [opts.scheduler]   - the runtime TaskScheduler (for events/notify)
   * @param {string}   [opts.missionsDir] - root dir holding <missionId>/ ledgers
   * @param {Function} [opts.getRun]      - (missionId) => per-unit worker (non-serialisable)
   * @param {Function} [opts.notify]      - (msg) => void human-facing message
   * @param {Function} [opts.runSession]  - override runSession (tests / embedders)
   * @param {number}   [opts.idleMs]      - inter-session idle (default G10: 5000)
   * @param {number}   [opts.maxSessions] - chain runaway guard
   * @param {number}   [opts.maxTotalMs]  - chain wall-clock guard
   * @param {number}   [opts.maxUnits]    - per-session unit cap
   * @param {number}   [opts.maxWallClockMs] - per-session wall-clock cap
   */
  constructor(opts = {}) {
    this.scheduler = opts.scheduler || null;
    this.missionsDir = opts.missionsDir || null;
    this.getRun = typeof opts.getRun === "function" ? opts.getRun : null;
    this._runSession = opts.runSession || runMission;
    this.idleMs = opts.idleMs;
    this.maxSessions = opts.maxSessions;
    this.maxTotalMs = opts.maxTotalMs;
    this.maxUnits = opts.maxUnits;
    this.maxWallClockMs = opts.maxWallClockMs;
    this._notify =
      typeof opts.notify === "function"
        ? opts.notify
        : this.scheduler && typeof this.scheduler._notify === "function"
          ? (m) => this.scheduler._notify(m)
          : () => {};
    this._active = new Map(); // missionId → chain promise
    this._lastResult = new Map(); // missionId → chain summary
    // [LaneB 2026-11-09 §5] the presentation/observability sinks below used
    // to swallow throws with zero trace. Keep the no-throw contract, but
    // count every failure and report via hook / bounded warn-once.
    this.emitErrors = 0;
    this._emitWarned = false;
    this._onEmitError =
      typeof opts.onEmitError === "function" ? opts.onEmitError : null;
  }

  /**
   * [LaneB 2026-11-09 §5] Surface a failed presentation/observability sink
   * WITHOUT breaking the no-throw contract. Counts every failure; optional
   * onEmitError(where, err) hook; default = bounded console.warn (once).
   * The error reporter itself must never become the error.
   */
  _sinkError(where, err) {
    this.emitErrors += 1;
    try {
      if (this._onEmitError) {
        this._onEmitError(where, err);
      } else if (!this._emitWarned) {
        this._emitWarned = true;
        console.warn(
          `[MissionHost] presentation sink "${where}" failed (${this.emitErrors} so far): ${String((err && err.message) || err).slice(0, 120)}`,
        );
      }
    } catch (_) {
      /* the error reporter must never become the error */
    }
  }

  _dirFor(missionId) {
    if (!this.missionsDir) throw new Error("MissionHost: missionsDir not set");
    return path.join(this.missionsDir, missionId);
  }

  _chain(desc) {
    const run = desc.run || (this.getRun ? this.getRun(desc.missionId) : null);
    if (typeof run !== "function")
      throw new Error(`MissionHost: no run worker for mission "${desc.missionId}"`);
    const dir = desc.dir || this._dirFor(desc.missionId);
    return new MissionScheduler({
      dir,
      run,
      runSession: this._runSession,
      idleMs: this.idleMs,
      maxSessions: this.maxSessions,
      maxTotalMs: this.maxTotalMs,
      maxUnits: this.maxUnits,
      maxWallClockMs: this.maxWallClockMs,
      onEvent: (ev) => this._emit({ missionId: desc.missionId, ...ev }),
    });
  }

  isRunning(missionId) {
    return this._active.has(missionId);
  }

  activeMissions() {
    return [...this._active.keys()];
  }

  lastResult(missionId) {
    return this._lastResult.get(missionId) || null;
  }

  /**
   * Kick a mission chain. Idempotent per missionId while in flight —
   * a second call returns the SAME promise (no double-drive).
   * @param {object} desc { missionId, dir?, run? }
   * @returns {Promise<object>} chain summary
   */
  run(desc = {}) {
    const missionId = desc.missionId;
    if (!missionId) throw new Error("MissionHost.run: missionId is required");
    if (this._active.has(missionId)) {
      // ── [G13] DEDUP GUARD: never spawn a second chain for an in-flight
      // mission. Return the SAME promise and tell the user it is already
      // running (stops user-driven duplicate chaos).
      try {
        const d = UR.dedupCheck(this, missionId);
        if (d && d.message) this._notify(d.message);
      } catch (e) {
        // [LaneB §5] duplicate-fire still returns the same promise — but the
        // user-facing "已經喺度跑緊" line must not die in silence.
        this._sinkError("run.dedup", e);
      }
      return this._active.get(missionId);
    }

    const p = (async () => {
      let summary;
      try {
        const out = await this._chain(desc).run();
        summary = {
          missionId,
          decision: out && out.stopped ? out.stopped.decision : DECISION.STOP_ERROR,
          reason: (out && out.stopped && out.stopped.reason) || "",
          sessions: (out && out.sessions) || 0,
          elapsedMs: (out && out.elapsedMs) || 0,
          log: (out && out.log) || [],
        };
      } catch (e) {
        summary = {
          missionId,
          decision: DECISION.STOP_ERROR,
          reason: e && e.message ? e.message : String(e),
          sessions: 0,
          elapsedMs: 0,
          log: [],
        };
      } finally {
        this._active.delete(missionId);
      }
      this._lastResult.set(missionId, summary);
      this._onStop(summary);
      return summary;
    })();

    this._active.set(missionId, p);
    return p;
  }

  _onStop(summary) {
    const d = summary.decision;
    if (d === DECISION.STOP_COMPLETE)
      this._notify(`✅ Mission「${summary.missionId}」已完成（${summary.sessions} 個 session）。`);
    else if (d === DECISION.STOP_REVIEW)
      this._notify(`🖐 Mission「${summary.missionId}」有結果等你 review 先再繼續。`);
    else if (d === DECISION.STOP_DEADEND)
      this._notify(
        `⛔ Mission「${summary.missionId}」卡死 —— 剩返嘅工作全部都塞喺 parked/blocked 後面，需要你介入先做得落去。`,
      );
    else if (d === DECISION.STOP_ERROR)
      this._notify(`⚠️ Mission「${summary.missionId}」出錯：${summary.reason || "unknown"}`);
    else if (d === DECISION.STOP_BUDGET)
      this._notify(
        `⏱ Mission「${summary.missionId}」到咗上限（${summary.sessions} session）—— 已安全停低。`,
      );
    // STOP_LOCKED / STOP_NOT_ACTIVE / STOP_ABORTED → silent (no user noise)
  }

  _emit(ev) {
    try {
      if (this.scheduler && typeof this.scheduler.emit === "function")
        this.scheduler.emit("mission-event", ev);
    } catch (e) {
      // [LaneB §5] a broken sink must not blind the mission-event stream —
      // count it, report once, keep the chain alive.
      this._sinkError("emit.scheduler", e);
    }
    // G13 / P1: surface in-flight progress so the user sees movement AND
    // direction — not a bare "Session 3 · 5/12" tick. A session-end event
    // carries the human re-entry brief (what done / what next) + counts, so we
    // emit a substantive pass summary; otherwise fall back to the compact
    // heartbeat so every genuine unit still shows movement.
    try {
      const e = ev || {};
      const passLine =
        e.type === "session-end" && (e.summary || e.counts)
          ? UR.formatPassSummary({
              missionId: e.missionId,
              session: e.session,
              counts: e.counts,
              summary: e.summary,
            })
          : null;
      const line = passLine || UR.formatHeartbeat(e);
      if (line) this._notify(line);
    } catch (e) {
      // [LaneB §5] G13/P1 user-facing progress line died silently when the
      // formatter or notify threw — count it, report once, chain unbroken.
      this._sinkError("emit.notify", e);
    }
  }
}

/**
 * Wrap a TaskScheduler executionFn so mission-kind tasks route to the host
 * (fire-and-forget the chain) while everything else uses the original path.
 * @param {object} opts
 * @param {Function} [opts.original]    - the pre-existing executionFn
 * @param {MissionHost} opts.host
 * @param {Function} [opts.resolveDesc] - (task) => { missionId, dir?, run? }
 * @returns {Function} executionFn
 */
function createMissionAwareExecutionFn({ original, host, resolveDesc } = {}) {
  if (!host) throw new Error("createMissionAwareExecutionFn: host is required");
  return async function missionAwareExecutionFn(task) {
    if (isMissionTask(task)) {
      const desc =
        typeof resolveDesc === "function"
          ? resolveDesc(task)
          : { missionId: task.missionId, dir: task.dir };
      const promise = host.run(desc); // fire-and-forget: don't block the scheduler tick
      return { success: true, mission: desc.missionId, chained: true, promise };
    }
    return typeof original === "function" ? original(task) : undefined;
  };
}

/**
 * Attach a MissionHost to a live TaskScheduler instance.
 * @param {object} scheduler
 * @param {object} opts - passed to MissionHost (missionsDir, getRun, notify, …)
 * @returns {MissionHost}
 */
function installMissionSupport(scheduler, opts = {}) {
  if (!scheduler) throw new Error("installMissionSupport: scheduler is required");
  const host = new MissionHost({ scheduler, ...opts });
  scheduler.missionHost = host;
  return host;
}

/**
 * Boot-resume: scan the missions dir and kick every ACTIVE mission.
 * @param {MissionHost} host
 * @param {object} [opts]
 * @param {string} [opts.missionsDir]
 * @param {Function} [opts.getRun]
 * @returns {Array<{missionId:string, promise:Promise}>}
 */
function resumeActiveMissions(host, opts = {}) {
  const missionsDir = opts.missionsDir || host.missionsDir;
  if (!missionsDir || !fs.existsSync(missionsDir)) return [];
  const getRun = opts.getRun || host.getRun;
  const kicked = [];
  // [LaneB 2026-11-09] §5: boot-resume skips were silent — a corrupt ledger meant
  // a mission would never resume and nobody would know. Count + warn-once.
  let statSkipped = 0;
  let ledgerFailed = 0;
  let lastResumeError = "";
  for (const name of fs.readdirSync(missionsDir)) {
    const dir = path.join(missionsDir, name);
    let stat;
    try {
      stat = fs.statSync(dir);
    } catch (_) {
      statSkipped += 1;
      continue;
    }
    if (!stat.isDirectory()) continue;
    let data = null;
    try {
      data = new MissionStore({ dir, id: name }).load();
    } catch (e) {
      // Structural throw (store normally warns + returns null instead).
      ledgerFailed += 1;
      lastResumeError = `${name}: ${String((e && e.message) || e).slice(0, 120)}`;
      continue;
    }
    if (!data) {
      // [LaneB 2026-11-09] §5: torn/unreadable JSON lands HERE (load warns
      // internally, returns null) — count the skip so the summary below sees it.
      ledgerFailed += 1;
      lastResumeError = lastResumeError || name;
      continue;
    }
    if (!data || data.status !== MISSION_STATUS.ACTIVE) continue;
    if (getRun && typeof getRun(name) !== "function") continue;
    kicked.push({ missionId: name, promise: host.run({ missionId: name, dir }) });
  }
  if (statSkipped > 0 || ledgerFailed > 0) {
    console.warn(
      `[resumeActiveMissions] skipped=${statSkipped} statFail, ${ledgerFailed} unreadable ledger(s) (fail-open); last: ${lastResumeError || "unknown"}`
    );
  }
  return kicked;
}

module.exports = {
  MISSION_KIND,
  isMissionTask,
  MissionHost,
  createMissionAwareExecutionFn,
  installMissionSupport,
  resumeActiveMissions,
};
