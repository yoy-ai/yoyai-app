/**
 * AME — Working-Set Compiler (Wave G3)
 *
 * THE PROBLEM:
 *   How much work fits in ONE session? The old answer was a hardcoded constant
 *   (context-budget.js SOFT_LIMIT/HARD_CEILING). That is wrong because the real
 *   window FLOATS per model and per era (25k → 250k → 1M).
 *
 * THE FIX (Boss's design intent):
 *   Compile the working set from the REAL window the model reports:
 *       usable = window − fixedOverhead − safetyMargin
 *   then pack as many runnable units as FIT, respecting dependency chains.
 *
 *   A 1M-window model packs ~8× the units of a 128k model, automatically.
 *   No human re-tuning when the window grows.
 *
 * Dependency-aware packing:
 *   A chain A→B→C must not be cut mid-way in a way that strands a unit whose
 *   dependency is not yet DONE. A unit is eligible ONLY when its dependencies
 *   are already DONE on the ledger — "packed in the same batch" does NOT count,
 *   because a batch lists what CAN be worked on, not a promise that earlier
 *   units finish first. Chain followers enter on the next pass, once the ledger
 *   says their deps are done. (Doc corrected to match code + g3 test.)
 *
 * The mission's OBJECTIVE is always tiny; only the working set grows. That is
 * the split that makes long missions viable on a finite window.
 */

const { estimateTokens } = require("./token-estimator");
const { ContextWindowRegistry } = require("./context-window-registry");

// Fixed per-session overhead: system prompt, DNA, tools schema, framing.
// Conservative on purpose — overflowing is fatal, under-filling is cheap.
const DEFAULT_FIXED_OVERHEAD = 12000;
// Safety margin absorbs estimator error + mid-turn tool output growth.
const DEFAULT_SAFETY_MARGIN = 8000;
// Per-unit framing overhead (title, id, status, result envelope).
const PER_UNIT_OVERHEAD = 120;

// [row OPS/status-vocabulary-split-terminal-set] Was a byte-identical COPY of mission-store's UNIT_STATUS —
// exactly the drift vector the row names. Now required from the single canonical module.
const { UNIT_STATUS } = require("./status-vocabulary");

class WorkingSetCompiler {
  /**
   * @param {object} [opts]
   * @param {ContextWindowRegistry} [opts.registry]
   * @param {number} [opts.fixedOverhead]
   * @param {number} [opts.safetyMargin]
   */
  constructor(opts = {}) {
    this.registry = opts.registry || new ContextWindowRegistry();
    this.fixedOverhead = Number.isFinite(opts.fixedOverhead) ? opts.fixedOverhead : DEFAULT_FIXED_OVERHEAD;
    this.safetyMargin = Number.isFinite(opts.safetyMargin) ? opts.safetyMargin : DEFAULT_SAFETY_MARGIN;
  }

  /**
   * Compile the working set for one session.
   * @param {object} mission - the ledger data ({ objective, units, ... })
   * @param {object} opts    - { modelId, dynamicOverheadTokens }
   * @returns {{
   *   units:string[], unitIds:string[], window:number, confidence:string,
   *   usable:number, estimatedTokens:number, overflow:boolean, reason:string
   * }}
   */
  compile(mission, opts = {}) {
    const units = Array.isArray(mission?.units) ? mission.units : [];
    const modelId = opts.modelId || "";

    const { window, confidence } = this.registry.resolve(modelId);
    const usable = Math.max(0, window - this.fixedOverhead - this.safetyMargin);

    // The objective line is always carried (it is the "big picture" anchor).
    const objectiveCost = estimateTokens(String(mission?.objective || "")) + 40;
    let budget = usable - objectiveCost;

    if (budget <= 0) {
      return {
        units: [],
        unitIds: [],
        window,
        confidence,
        usable,
        estimatedTokens: objectiveCost,
        overflow: true,
        reason: "no headroom after objective + fixed overhead",
      };
    }

    // Only units that can actually run: pending (or running), deps satisfied.
    const doneIds = new Set(units.filter((u) => u.status === UNIT_STATUS.DONE).map((u) => u.id));
    const runnable = units.filter(
      (u) => (u.status === UNIT_STATUS.PENDING || u.status === UNIT_STATUS.RUNNING) && this._depsOk(u, doneIds),
    );

    const picked = [];
    let used = 0;

    for (const u of runnable) {
      const cost = this._unitCost(u);
      if (used + cost <= budget) {
        picked.push(u);
        used += cost;
      } else if (picked.length === 0) {
        // Even one unit does not fit. Include it alone so the session makes
        // SOME progress (a single oversized unit is a signal to SPLIT it).
        picked.push(u);
        used += cost;
        break;
      }
      // [AME-WSC-2] Otherwise SKIP this unit and keep scanning. Units arrive in
      // ledger order (readiness), not size order, so a smaller unit queued
      // behind a fat one still fits the remaining budget. The old `break`
      // discarded the rest of the window. Dependency safety is unchanged: a
      // unit is still eligible only when its deps are DONE on the ledger.
    }

    const estimated = used + objectiveCost;
    return {
      units: picked.map((u) => u.title || u.id),
      unitIds: picked.map((u) => u.id),
      window,
      confidence,
      usable,
      estimatedTokens: estimated,
      overflow: estimated > usable,
      reason: picked.length ? `${picked.length} unit(s) packed (${confidence} window ${window})` : "no runnable units",
    };
  }

  _depsOk(u, doneIds) {
    if (!u.dependsOn || u.dependsOn.length === 0) return true;
    return u.dependsOn.every((dep) => doneIds.has(dep));
  }

  /** Token cost of handling one unit end-to-end (instruction + expected I/O). */
  _unitCost(u) {
    const title = estimateTokens(String(u.title || ""));
    const resultHint = u.result ? estimateTokens(JSON.stringify(u.result)) : 0;
    // A unit is a multi-step action: assume a working allowance per unit so a
    // batch never starves the model of room to actually execute.
    return PER_UNIT_OVERHEAD + title + resultHint + 400;
  }
}

module.exports = { WorkingSetCompiler };
