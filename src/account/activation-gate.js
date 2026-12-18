/**
 * YOY — ACTIVATION LAUNCH GATE  (Bible §10)
 * =========================================
 * Implements the one launch decision rule nobody had built yet:
 *
 *   Bible §10 — "Day 60: if activation rate < 30% → STOP marketing, fix
 *   onboarding first. 80% of potential revenue evaporates in onboarding,
 *   not marketing."
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * admin-launch-readiness.js already audits five subsystems (stripe,
 * entitlements, referral, supabase, signup). Every one of those answers
 * "is the machinery wired?". None of them answers the only question that
 * decides whether we are allowed to spend money on marketing: **do new
 * users actually GET value?** Until now the answer was unmeasured, so the
 * §10 gate could not fire.
 *
 * DEFINITION OF ACTIVATION (deliberate, and NOT negotiable in this file)
 * ---------------------------------------------------------------------
 *   activation = a human installs YOY and COMPLETES THEIR FIRST DEEP TASK.
 *
 * We do NOT count signup, install, chat messages or "opened the app".
 * Bible §4: "YOY talking = FREE. YOY doing = COUNTED." The first Deep Task
 * is the moment the product delivers on its promise — a cloud chatbot
 * cannot do it, so it is the only honest activation moment YOY has.
 *
 * HARD RULES HONOURED HERE
 * ------------------------
 *  1. PURE + DISPLAY/REPORT ONLY. No pricing, no quota, no trial length is
 *     read or invented. The one number this module owns is the §10 threshold.
 *  2. FAIL OPEN, NEVER FAIL LOUD. A missing data source is a wiring gap (OPEN WIRING), not an
 *     error and definitely not a crash — same convention as
 *     pricing-store / referral-notifier / referral-transports.
 *  3. NEVER A FALSE "READY". Absent or thin data yields `warning`, never
 *     `ready`. A gate that says "go" on no evidence is worse than no gate.
 *  4. NO SILENT VERDICT. Every verdict ships a human sentence (`headline`)
 *     plus, when blocked, the §10 remedy verbatim in intent — the same
 *     "never go silent" doctrine the pricing wall lives by (Bible §5).
 *
 * The gate is intentionally COARSE. It is a marketing brake, not an
 * analytics product: one ratio, one threshold, one instruction.
 */

const { toCount, pick } = require("./activation-count"); // single owner: was duplicated below
/**
 * Bible §10 threshold — LOCKED. Do not tune this without Boss.
 * Below this, marketing spend is being poured into a leaky onboarding.
 */
const ACTIVATION_THRESHOLD = 0.3;

/**
 * Engineering guard, NOT a Bible constant: below this many installs a ratio
 * is noise (3 of 7 is 43% and utterly meaningless). Tunable per environment
 * because it is a statistics guard, not a business rule.
 * OPEN WIRING (ops): set YOY_ACTIVATION_MIN_SAMPLE once real traffic exists.
 */
const DEFAULT_MIN_SAMPLE = 100;

/** Bible §10 names Day 60 as the decision point. */
const GATE_DAY = 60;

/** The §10 remedy, worded to be actionable in a report and in a UI banner. */
const REMEDY =
  "STOP marketing — fix onboarding first (Bible §10: 80% of potential revenue evaporates in onboarding, not marketing).";

/** Funnel stages this gate understands, narrowest-last. */
const STAGES = Object.freeze(["installed", "signedIn", "firstDeepTask"]);

/**
 * Alias table — the data will arrive from wherever it arrives (Supabase view,
 * local event log, hand-pasted numbers). Accept the obvious spellings rather
 * than forcing one caller to rename its columns.
 */
const ALIASES = Object.freeze({
  installed: ["installed", "installs", "install", "machines", "machineCount", "opened"],
  signedIn: ["signedIn", "signed_in", "signedUp", "signed_up", "signups", "registered", "accounts"],
  firstDeepTask: ["firstDeepTask", "first_deep_task", "activated", "activatedUsers", "firstTask", "deepTaskUsers"],
});

/**
 * Normalise any reasonable funnel payload into the three counted stages.
 * Reports what was actually supplied so a caller can tell "zero users" apart
 * from "no data source wired" — the exact distinction that separates an
 * honest `warning` from a silent `ready`.
 *
 * @param {object} input raw counts, any accepted alias spelling
 * @returns {{counts:object, supplied:object, notes:string[]}}
 */
function normaliseCounts(input) {
  const raw = input && typeof input === "object" ? input : {};
  const notes = [];
  const supplied = {};
  const counts = {};

  for (const stage of STAGES) {
    const v = pick(raw, ALIASES[stage]);
    supplied[stage] = v !== undefined;
    counts[stage] = toCount(v);
  }

  // Funnel integrity: a later stage cannot exceed an earlier one. If it does
  // the source is broken, not the user — clamp and say so.
  for (let i = 1; i < STAGES.length; i += 1) {
    const prev = STAGES[i - 1];
    const cur = STAGES[i];
    if (counts[cur] > counts[prev] && counts[prev] >= 0 && supplied[prev]) {
      notes.push(
        `funnel integrity: ${cur} (${counts[cur]}) > ${prev} (${counts[prev]}) — clamped downstream, check the data source`,
      );
      counts[cur] = counts[prev];
    }
  }

  return { counts, supplied, notes };
}

function resolveMinSample(opts = {}) {
  const explicit = Number(opts.minSample);
  if (Number.isFinite(explicit) && explicit >= 0) return explicit;
  const env = Number(process.env.YOY_ACTIVATION_MIN_SAMPLE);
  if (Number.isFinite(env) && env >= 0) return env;
  return DEFAULT_MIN_SAMPLE;
}

function resolveDaysSinceLaunch(opts = {}) {
  const n = Number(opts.daysSinceLaunch);
  if (Number.isFinite(n) && n >= 0) return n;
  const started = opts.launchedAt ? Date.parse(String(opts.launchedAt)) : NaN;
  if (Number.isFinite(started)) {
    return Math.max(0, Math.floor((Date.now() - started) / 86400000));
  }
  return null;
}

/**
 * The gate itself. Pure, so it is trivially testable and safe to call from
 * an IPC handler on every readiness audit.
 *
 * @param {object} input  raw funnel counts (any accepted alias)
 * @param {object} [opts] { minSample, daysSinceLaunch, launchedAt, threshold }
 * @returns {{
 *   verdict:"ready"|"warning"|"blocked",
 *   rate:number|null, ratePct:number|null,
 *   threshold:number, headline:string, instruction:string|null,
 *   counts:object, detail:object, todos:string[]
 * }}
 */
function computeActivation(input, opts = {}) {
  const { counts, supplied, notes } = normaliseCounts(input);
  const minSample = resolveMinSample(opts);
  const threshold = Number.isFinite(Number(opts.threshold)) ? Number(opts.threshold) : ACTIVATION_THRESHOLD;
  const daysSinceLaunch = resolveDaysSinceLaunch(opts);

  const todos = [];
  const installed = counts.installed;
  const activated = counts.firstDeepTask;
  const noSource = !supplied.installed && !supplied.firstDeepTask;

  const rate = installed > 0 ? activated / installed : null;
  const ratePct = rate === null ? null : Math.round(rate * 1000) / 10;

  const base = {
    counts,
    threshold,
    rate,
    ratePct,
    detail: {
      installed,
      signedIn: counts.signedIn,
      firstDeepTask: activated,
      signedInRatePct: installed > 0 ? Math.round((counts.signedIn / installed) * 1000) / 10 : null,
      threshold,
      thresholdPct: Math.round(threshold * 1000) / 10,
      minSample,
      daysSinceLaunch,
      gateDay: GATE_DAY,
      supplied,
      stageDefinition: "activation = installed -> completed FIRST deep task (Bible §4/§10)",
    },
  };

  if (noSource || installed === 0) {
    todos.push(
      "OPEN WIRING (data): no activation funnel data yet — wire counts from the Supabase users/events view so the §10 gate can be evaluated",
    );
    return {
      ...base,
      verdict: "warning",
      headline: "Activation rate unmeasured — §10 launch gate cannot fire yet.",
      instruction: null,
      todos: todos.concat(notes),
    };
  }

  // 1. Data present but too thin to decide on. Report the number honestly.
  if (installed < minSample) {
    todos.push(
      `Sample too small to gate on: ${installed} installs < ${minSample}. Rate is directional only — do not act on it.`,
    );
    return {
      ...base,
      verdict: "warning",
      headline: `Activation ${ratePct}% on ${installed} installs — sample below ${minSample}, directional only.`,
      instruction: null,
      todos: todos.concat(notes),
    };
  }

  // 2. The decision. Below §10 threshold the marketing brake comes on.
  if (rate < threshold) {
    todos.push(REMEDY);
    return {
      ...base,
      verdict: "blocked",
      headline: `Activation ${ratePct}% is below the §10 gate of ${Math.round(threshold * 100)}% (${activated}/${installed} installs completed a first Deep Task).`,
      instruction: REMEDY,
      todos: todos.concat(notes),
    };
  }

  // 3. Cleared the gate.
  return {
    ...base,
    verdict: "ready",
    headline: `Activation ${ratePct}% clears the §10 gate of ${Math.round(threshold * 100)}% (${activated}/${installed} installs).`,
    instruction: null,
    todos: todos.concat(notes),
  };
}

/**
 * Readiness-audit adapter. Same `{id, verdict, todos, detail}` contract as
 * every other check in admin-launch-readiness.js, and isolated so a broken
 * data source degrades to `warning` instead of taking the audit down.
 *
 * @param {object} [deps] `{ activation }` raw counts, or `{ activationSource }`
 *                        a function returning them (sync or async is not
 *                        awaited — pass a resolved snapshot).
 */
function checkActivation(deps = {}) {
  try {
    const source =
      deps.activation !== undefined
        ? deps.activation
        : typeof deps.activationSource === "function"
          ? deps.activationSource()
          : undefined;

    const result = computeActivation(source, deps.activationOptions || {});
    return {
      id: "activation",
      verdict: result.verdict,
      todos: result.todos,
      detail: {
        ...result.detail,
        ratePct: result.ratePct,
        headline: result.headline,
        instruction: result.instruction,
      },
    };
  } catch (e) {
    return {
      id: "activation",
      verdict: "warning",
      todos: [`activation check crashed (fail-open): ${e.message}`],
      detail: { threshold: ACTIVATION_THRESHOLD },
    };
  }
}

module.exports = {
  ACTIVATION_THRESHOLD,
  DEFAULT_MIN_SAMPLE,
  GATE_DAY,
  REMEDY,
  STAGES,
  ALIASES,
  normaliseCounts,
  computeActivation,
  checkActivation,
};
