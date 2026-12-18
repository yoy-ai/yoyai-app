/**
 * AME Wave G8 — Continuation Host (runtime wiring)
 *
 * The composition root that binds the AME primitives into one callable
 * "run this mission for this session" entry point — the thing the runtime
 * (scheduler / agent) invokes. It wires:
 *
 *   MissionStore (ledger) → UnitExecutor (loop) → ContinuationDriver (relay)
 *   → SessionBoundary (checkpoint/handoff) → human-gate
 *
 * Contract highlights (Boss directive):
 *   - ONLY ACTIVE missions run (DRAFT awaits confirmation → never auto-runs).
 *   - Single-Runner Lock means a second concurrent tick cannot double-run.
 *   - On no-runnable work: escalate to the human (awaiting-review / final-
 *     sweep / complete) instead of spinning forever.
 *   - A context/budget boundary writes a handoff note for the next session,
 *     and the next session READS it (W1110-A35) before it builds its own.
 */

const { MissionStore, MISSION_STATUS } = require("./mission-store");
const { UnitExecutor } = require("./unit-executor");
const { ContinuationDriver } = require("./continuation-driver");
const SB = require("./session-boundary");
const { ContextWindowRegistry } = require("./context-window-registry");

// The driver's own default session budget. The boundary MUST compare against
// the same number the driver enforces — otherwise a session that stops on the
// 30-minute budget reports no handoff reason at all (the comparison silently
// skips because maxWallClockMs was undefined).
const DEFAULT_SESSION_WALLCLOCK_MS = 30 * 60 * 1000;

/**
 * Resolve the real context window for this session.
 * Caller-supplied figure wins; otherwise the registry's cascade
 * (exact id → family → conservative default) is authoritative.
 * @returns {{window:number, source:string, confidence:string}}
 */
function resolveContextWindow(modelId, explicit) {
  if (Number.isFinite(explicit) && explicit > 0) {
    return { window: explicit, source: "caller", confidence: "exact" };
  }
  try {
    const r = new ContextWindowRegistry().resolve(modelId);
    if (r && Number.isFinite(r.window) && r.window > 0) {
      return { window: r.window, source: r.source, confidence: r.confidence };
    }
  } catch (e) {
    // [LaneB §5] a registry fault silently degrades EVERY session to
    // window=0 "unresolved" — count it, warn once, keep the session alive.
    resolveContextWindow._registryFailures = (resolveContextWindow._registryFailures || 0) + 1;
    if (!resolveContextWindow._warnedRegistryFault) {
      resolveContextWindow._warnedRegistryFault = true;
      console.warn(
        "[AME] ContextWindowRegistry resolve failed for " +
          String(modelId) +
          " (" +
          resolveContextWindow._registryFailures +
          " failure(s)) — sessions fall back to window=0/unresolved. last: " +
          String((e && e.message) || e).slice(0, 120),
      );
    }
  }
  return { window: 0, source: "unresolved", confidence: "unknown" };
}

const GATE = Object.freeze({
  NONE: "none", // runnable work remains → keep running
  AWAITING_REVIEW: "awaiting-review",
  FINAL_SWEEP: "final-sweep", // only parked/blocked remain → ask human
  COMPLETE: "complete",
  NOT_ACTIVE: "not-active",
  LOCKED: "locked",
});

/** Human-gate decision from a re-entry brief (mirrors G4 classifyGate). */
function classifyGate(brief) {
  if (!brief) return { gate: GATE.COMPLETE, escalate: true, units: [] };
  if (brief.next) return { gate: GATE.NONE, escalate: false, units: [] };
  if (brief.awaitingReview && brief.awaitingReview.length) {
    return { gate: GATE.AWAITING_REVIEW, escalate: true, units: brief.awaitingReview };
  }
  const leftover = [].concat(brief.parked || [], brief.blocked || []);
  if (leftover.length) return { gate: GATE.FINAL_SWEEP, escalate: true, units: leftover };
  return { gate: GATE.COMPLETE, escalate: true, units: [] };
}

/**
 * Run one session's worth of a mission.
 * @param {object} opts
 * @param {string} opts.dir                 - mission directory
 * @param {(unit, ctx) => any} opts.run     - the per-unit worker
 * @param {string} [opts.id]
 * @param {string} [opts.modelId]
 * @param {number} [opts.maxUnits=20]
 * @param {number} [opts.maxWallClockMs=1800000]
 * @param {boolean} [opts.retryParked=false]
 * @param {Function} [opts.replanHook]
 * @param {number} [opts.usedTokens]
 * @param {number} [opts.windowTokens]
 * @returns {Promise<object>}
 */
async function runMission(opts = {}) {
  const { dir, run, id, modelId } = opts;
  if (!dir) throw new Error("runMission: opts.dir is required");
  if (typeof run !== "function") throw new Error("runMission: opts.run is required");

  const store = new MissionStore({ dir, id });
  const data = store.load();
  if (!data) return { ran: false, result: "no-mission", gate: { gate: GATE.NOT_ACTIVE, escalate: true, units: [] } };
  if (data.status !== MISSION_STATUS.ACTIVE) {
    return {
      ran: false,
      result: "not-active",
      status: data.status,
      gate: { gate: GATE.NOT_ACTIVE, escalate: true, units: [] },
    };
  }

  // W1110-A35: inherit the previous session's cut context. Before this,
  // handoff.json was written by checkpoint() and never read by anyone, so a
  // successor always started blind to why its predecessor stopped.
  const inherited = SB.readHandoff(store);
  const resumedFrom =
    inherited && inherited.usable
      ? {
          reason: inherited.note.reason,
          level: inherited.note.level,
          usage: inherited.note.usage,
          at: inherited.note.at,
          ageMs: inherited.ageMs,
        }
      : null;
  const wallClockMs = Number.isFinite(opts.maxWallClockMs) ? opts.maxWallClockMs : DEFAULT_SESSION_WALLCLOCK_MS;
  const contextWindow = resolveContextWindow(modelId, opts.windowTokens);

  const executor = new UnitExecutor({ store, run });
  const driver = new ContinuationDriver({
    store,
    executeUnit: (unit, brief, ctx) => executor.execute(unit, ctx),
    budget: {
      maxUnits: Number.isFinite(opts.maxUnits) ? opts.maxUnits : 20,
      maxWallClockMs: wallClockMs,
    },
    retryParked: !!opts.retryParked,
    replanHook: opts.replanHook,
  });

  const started = Date.now();
  const drive = await driver.drive({ modelId });
  const elapsedMs = Date.now() - started;

  // Session boundary: checkpoint + handoff only if a threshold is crossed.
  // Window: the registry's real figure, not a hard-coded 0 that made every
  // session read as 0% used. Usage: whatever the caller actually measured —
  // never invented here (an unmeasured session now says UNVERIFIED instead of
  // falsely claiming "within budget").
  const cp = SB.checkpoint(store, {
    // Never invent a measurement: `|| 0` made an unmeasured session read as
    // "0 tokens used / window known" = usage KNOWN at 0% = "within budget",
    // which suppressed every context cut for the whole session. null keeps it
    // honestly UNVERIFIED (and lets the fail-closed branch see a real gap).
    usedTokens: Number.isFinite(opts.usedTokens) ? opts.usedTokens : null,
    windowTokens: contextWindow.window,
    elapsedMs,
    maxWallClockMs: wallClockMs,
  });

  // Archive the inherited note so it cannot be replayed as fresh next tick.
  const consumedPath = resumedFrom ? SB.consumeHandoff(store) : null;
  const inheritedState = inherited ? (inherited.usable ? "consumed" : "ignored: " + inherited.reason) : "none";

  const gate = classifyGate(drive.summary);
  return {
    ran: true,
    resumedFrom,
    inheritedState,
    consumedHandoffPath: consumedPath,
    result: drive.result,
    unitsRun: drive.unitsRun,
    stoppedForReview: drive.stoppedForReview,
    counts: drive.counts,
    summary: drive.summary,
    handoff: cp.note,
    handoffPath: cp.handoffPath,
    boundary: cp.decision,
    contextWindow,
    wallClockMs,
    gate,
    elapsedMs,
  };
}

module.exports = { runMission, classifyGate, GATE };
