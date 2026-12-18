/**
 * AME Wave G6 — Unit Execution Loop (OODA + Record)
 *
 * Implements the single loop from the Continuation Engine design (§4):
 *     Observe → Orient → Decide → Act → Record
 *
 * It turns a raw "do the work" runner into a normalised, stateful unit
 * execution against a MissionStore: mark the unit running, invoke the runner,
 * record the outcome to the journal, then advance / park / block / review the
 * cursor. Fail-loud + ALWAYS records (design failure-log #4).
 *
 * The runner is injected so the loop stays deterministic and testable — in
 * production it is the LLM/tool call for one plan unit; in tests it is a stub.
 *
 * Determinism contract: `execute()` NEVER throws for a runner failure; it
 * retries internally up to `maxAttempts`, then PARKS the unit so the mission
 * continues with other work (Boss directive: unresolved work never halts the
 * whole mission). Genuine programming errors (missing unit) still throw.
 */

const { UNIT_STATUS } = require("./mission-store");

const OUTCOME = Object.freeze({
  DONE: "done",
  REVIEW: "review",
  BLOCKED: "blocked",
  PARKED: "parked",
  FAILED: "failed",
});

/** Normalise whatever the runner returns into a canonical outcome. */
function normaliseOutcome(raw) {
  if (raw && typeof raw === "object") {
    const s = raw.status || raw.outcome;
    const result = raw.result !== undefined ? raw.result : (raw.output !== undefined ? raw.output : null);
    const reason = raw.reason || raw.error || "";
    if (s === OUTCOME.DONE || s === "success" || s === "ok" || s === "complete") {
      return { status: OUTCOME.DONE, result, reason };
    }
    if (s === OUTCOME.REVIEW) return { status: OUTCOME.REVIEW, result, reason };
    if (s === OUTCOME.BLOCKED) return { status: OUTCOME.BLOCKED, result, reason };
    if (s === OUTCOME.PARKED) return { status: OUTCOME.PARKED, result, reason };
    return { status: OUTCOME.FAILED, result, reason: reason || `unrecognised outcome: ${s}` };
  }
  if (raw === true) return { status: OUTCOME.DONE, result: null, reason: "" };
  if (raw === false || raw === null || raw === undefined) {
    return { status: OUTCOME.FAILED, result: null, reason: "falsy outcome" };
  }
  return { status: OUTCOME.DONE, result: raw, reason: "" };
}

class UnitExecutor {
  /**
   * @param {object} opts
   * @param {import('./mission-store').MissionStore} opts.store
   * @param {(unit:object, ctx:object) => any} opts.run - the work for one unit
   * @param {() => number} [opts.now]
   * @param {number} [opts.maxAttempts=2] - bounded internal retries before parking
   */
  constructor(opts = {}) {
    if (!opts.store || typeof opts.store.startUnit !== "function") {
      throw new Error("UnitExecutor: opts.store (MissionStore) is required");
    }
    if (typeof opts.run !== "function") {
      throw new Error("UnitExecutor: opts.run is required");
    }
    this.store = opts.store;
    this.run = opts.run;
    this.now = opts.now || (() => Date.now());
    this.maxAttempts = Number.isFinite(opts.maxAttempts) && opts.maxAttempts > 0 ? opts.maxAttempts : 2;
  }

  /**
   * Run one unit through the loop. Never throws on runner failure.
   * @param {string|object} unitOrId
   * @param {object} [ctx]
   * @returns {Promise<{unitId,status,reason,result,attempts,recorded}>}
   */
  async execute(unitOrId, ctx = {}) {
    const unit = (unitOrId && typeof unitOrId === "object")
      ? unitOrId
      : this.store._getUnit(unitOrId);
    if (!unit) throw new Error(`UnitExecutor: unit not found: ${unitOrId}`);

    const unitId = unit.id;
    // Observe/Orient: durable state is written BEFORE the work starts.
    this.store.startUnit(unitId);

    let outcome = { status: OUTCOME.FAILED, result: null, reason: "not run" };
    let attempts = 0;

    for (let i = 1; i <= this.maxAttempts; i++) {
      attempts = i;
      try {
        const raw = await this.run(unit, { ...ctx, attempt: i, store: this.store });
        outcome = normaliseOutcome(raw);
      } catch (err) {
        outcome = { status: OUTCOME.FAILED, result: null, reason: (err && err.message) ? err.message : String(err) };
      }
      if (outcome.status !== OUTCOME.FAILED) break;
    }

    // Decide/Record: transition + journal (fail-loud, always recorded).
    let recorded = true;
    if (outcome.status === OUTCOME.DONE) {
      this.store.completeUnit(unitId, outcome.result);
    } else if (outcome.status === OUTCOME.REVIEW) {
      this.store.reviewUnit(unitId, outcome.result);
    } else if (outcome.status === OUTCOME.BLOCKED) {
      this.store.blockUnit(unitId, outcome.reason || "blocked");
    } else if (outcome.status === OUTCOME.PARKED) {
      this.store.parkUnit(unitId, outcome.reason || "parked");
    } else {
      // FAILED after bounded retries → PARK so the mission keeps moving.
      const parkReason = `failed after ${attempts} attempt(s): ${outcome.reason || "error"}`;
      this.store.parkUnit(unitId, parkReason);
      outcome = { status: OUTCOME.PARKED, result: null, reason: outcome.reason };
      // [2026-11-22 AME review F3] Record WHY, structured, at the moment it happens. Park reasons used to be free
      // text in the unit's blockers array, which meant the same blocker could burn a dozen units across six missions
      // and nobody could count it. Classification is best-effort; the raw text is kept beside the code.
      try {
        const { recordParked } = require("./metrics-recorder");
        recordParked(ctx && ctx.missionsDir ? ctx.missionsDir : (this.store && this.store.dir), {
          missionId: (this.store && this.store._ensureLoaded && this.store._ensureLoaded().id) || null,
          unitId,
          unitTitle: unit.title,
          attempts,
          reasonText: parkReason,
        });
      } catch (err) {
        // metrics must never fail a run — but a silent swallow hides a broken
        // recorder, so surface it once per failure instead of vanishing
        console.warn("[ame] recordParked failed for unit", unitId, err && err.message);
      }
    }

    return { unitId, status: outcome.status, reason: outcome.reason || "", result: outcome.result, attempts, recorded };
  }
}

module.exports = { UnitExecutor, OUTCOME, normaliseOutcome };
