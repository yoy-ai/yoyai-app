/**
 * AME Wave G8a — Mission Planner (objective → plan DAG + confirmation gate)
 *
 * Turns a single high-level objective into a dependency-ordered plan the
 * MissionStore can execute. This is the "user says one big goal → AME breaks
 * it into a mission list for confirmation" capability (Boss directive).
 *
 * Two modes:
 *   1. Injected decomposer — an async fn(objective, hints) → units[] (the
 *      LLM-backed planner in production, a stub in tests).
 *   2. Deterministic heuristic fallback — used when no decomposer is given,
 *      so the engine still produces a sane plan with zero LLM dependency.
 *
 * Guardrails: the plan is validated (unique ids, valid deps, no cycles) and
 * held in DRAFT status until explicitly confirmed (human-gate).
 */

const { MISSION_STATUS } = require("./mission-store");

/** Validate a units[] plan. Returns { ok, errors[], units }. */
function validatePlan(units) {
  const errors = [];
  if (!Array.isArray(units) || units.length === 0) {
    return { ok: false, errors: ["plan must be a non-empty array"], units: [] };
  }
  // [W1110-A29] Normalise identity + topology ONLY — carry every other
  // caller-supplied field through untouched. The previous whitelist
  // (id/title/semanticKey/dependsOn/meta) silently dropped all AME hardening
  // metadata, so any plan built here materialised with estMinutes, recheck,
  // maxAttempts and deterministicFailure forced to null: the claim fit-gate
  // never deferred a long unit (mission-store nextRunnable windowMs branch)
  // and the deterministic-failure fence never armed. MissionStore._normUnit()
  // is the validating layer for those fields; a planner must not blank them.
  // Execution state (status/attempts/result/blockers) is deliberately NOT
  // inherited — a plan describes work to do, not progress already made.
  const norm = units.map((u, i) => {
    const src = u && typeof u === "object" ? u : {};
    const { status: _st, attempts: _at, result: _re, blockers: _bl, ...passthrough } = src;
    return {
      ...passthrough,
      id: src.id || `u${String(i + 1).padStart(3, "0")}`,
      title: src.title || src.id || `unit ${i + 1}`,
      semanticKey: src.semanticKey || src.title || src.id || `unit ${i + 1}`,
      dependsOn: Array.isArray(src.dependsOn) ? src.dependsOn.slice() : [],
      meta: src.meta || {},
    };
  });
  const ids = new Set();
  for (const u of norm) {
    if (ids.has(u.id)) errors.push(`duplicate unit id: ${u.id}`);
    ids.add(u.id);
  }
  for (const u of norm) {
    for (const dep of u.dependsOn) {
      if (!ids.has(dep)) errors.push(`unit ${u.id} depends on unknown ${dep}`);
      if (dep === u.id) errors.push(`unit ${u.id} depends on itself`);
    }
  }
  // cycle detection (DFS)
  const byId = new Map(norm.map((u) => [u.id, u]));
  const state = new Map(); // 0=visiting, 1=done
  const visit = (id, stack) => {
    if (state.get(id) === 1) return false;
    if (state.get(id) === 0) {
      errors.push(`dependency cycle: ${stack.concat(id).join(" → ")}`);
      return true;
    }
    state.set(id, 0);
    const u = byId.get(id);
    if (u) for (const dep of u.dependsOn) if (visit(dep, stack.concat(id))) return true;
    state.set(id, 1);
    return false;
  };
  for (const u of norm) visit(u.id, []);
  return { ok: errors.length === 0, errors, units: norm };
}

/**
 * Deterministic fallback: break an objective into the canonical 5 phase spine.
 * Each phase depends on the previous, so the DAG is a clean chain.
 */
function heuristicDecompose(objective, hints = {}) {
  const base = String(objective || "objective").trim();
  const phases = hints.phases || [
    { key: "scope", title: `Scope & plan: ${base}` },
    { key: "gather", title: `Gather inputs for: ${base}` },
    { key: "build", title: `Produce the work for: ${base}` },
    { key: "verify", title: `Verify & harden: ${base}` },
    { key: "deliver", title: `Package & deliver: ${base}` },
  ];
  const units = [];
  // [W23 2026-10-16 MEDIA-AWARE] detect dominant media from objective text and
  // stamp each unit with a media hint. Execution routing stays in
  // capability-router / LLM tool choice — this is advisory metadata only.
  const text = `${base} ${(hints || {}).extra || ""}`.toLowerCase();
  const isBrowser = /url|website|web page|browser|navigate|tab|login|scrape|http/.test(text);
  const isAppCtl = /app control|applescript|menu bar|ax element|accessibility|app window/.test(text);
  const isShell = /shell|command line|terminal|npm|git |file system|process/.test(text);
  const media = isBrowser ? "browser" : isAppCtl ? "app-control" : isShell ? "shell" : "llm";
  phases.forEach((p, i) => {
    units.push({
      id: `p${i + 1}-${p.key}`,
      title: p.title,
      semanticKey: p.key,
      dependsOn: i === 0 ? [] : [`p${i}-${phases[i - 1].key}`],
      meta: { media },
    });
  });
  return units;
}

class MissionPlanner {
  /**
   * @param {object} [opts]
   * @param {(objective:string, hints:object) => Promise<Array>|Array} [opts.decompose]
   */
  constructor(opts = {}) {
    this.decompose = typeof opts.decompose === "function" ? opts.decompose : null;
  }

  /**
   * Produce a validated plan for an objective.
   * @returns {Promise<{ok, objective, units, errors, status, source}>}
   */
  async plan(objective, hints = {}) {
    if (!objective || typeof objective !== "string") {
      return {
        ok: false,
        objective: "",
        units: [],
        errors: ["objective is required"],
        status: MISSION_STATUS.DRAFT,
        source: "none",
      };
    }
    let raw;
    let source;
    try {
      if (this.decompose) {
        raw = await this.decompose(objective, hints);
        source = "decomposer";
      } else {
        raw = heuristicDecompose(objective, hints);
        source = "heuristic";
      }
    } catch (err) {
      // Decomposer failed → fall back to the deterministic spine (never block).
      raw = heuristicDecompose(objective, hints);
      source = "heuristic(fallback)";
    }
    const v = validatePlan(raw);
    return {
      ok: v.ok,
      objective,
      units: v.units,
      errors: v.errors,
      // A plan is DRAFT until the human confirms it (human-gate).
      status: MISSION_STATUS.DRAFT,
      source,
    };
  }
}

/**
 * Create a mission from a plan, honouring the confirmation gate.
 * When `confirmed` is false the mission is created in DRAFT (paused); when
 * true it is created ACTIVE and ready to run.
 * @param {import('./mission-store').MissionStore} store
 * @param {object} plan - from MissionPlanner.plan()
 * @param {boolean} confirmed
 */
function materialise(store, plan, confirmed = false) {
  if (!plan || !plan.ok) throw new Error("materialise: plan is not valid");
  const spec = {
    objective: plan.objective,
    plan: plan.units,
    meta: { planSource: plan.source, confirmed: !!confirmed },
  };
  const data = store.create(spec);
  if (!confirmed) {
    data.status = MISSION_STATUS.DRAFT;
    data.cursor = { unitId: null, index: -1 };
    store._persist();
    store._appendJournal({ type: "plan-awaiting-confirmation" });
  } else {
    store._appendJournal({ type: "plan-confirmed" });
  }
  return store.load();
}

module.exports = { MissionPlanner, validatePlan, heuristicDecompose, materialise };
