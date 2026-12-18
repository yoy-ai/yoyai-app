/**
 * rung-registry.js — Canonical definition of YOY's unified automation ladder.
 * ─────────────────────────────────────────────────────────────────────────────
 * W1 of the Unified Automation Orchestrator plan
 * (see reports/YOY-Automation-Stack-Unified-Review-2026-09-25).
 *
 * WHY THIS EXISTS
 * Browser, desktop and app-control each solve the same class of problem in
 * isolation, with no shared escalation order. Two structural defects follow:
 *   G1 — open-only dead end: an app with no harness and no CLI can only be
 *        *opened*, never *used*.
 *   G2 — non-deterministic escalation: "which layer do I use?" is answered by
 *        LLM judgement, so the same task behaves differently run to run.
 *
 * WHAT THIS IS
 * The single source of truth for the ladder: what each rung is called, which
 * world it belongs to, whether it is deterministic, whether a result needs
 * independent verification, and the order in which a failure promotes to the
 * next rung. Pure data + pure lookups — no I/O, no side effects, no requires.
 *
 * HOW IT IS USED
 * The orchestrator (./orchestrator.js) walks this list in order and executes
 * whichever rungs have a registered handler. Rungs without a handler are
 * reported as `unavailable` rather than silently skipped, which is how waves
 * W2–W6 wire in progressively without ever changing the ladder order.
 *
 * License: YOY Proprietary
 */

/** The subsystem a rung delegates to. */
const RUNG_WORLDS = Object.freeze({
  BUILTIN: "builtin",
  APP_HARNESS: "app-harness",
  CLI: "cli",
  BROWSER: "browser",
  A11Y: "a11y",
  VISION: "vision",
  LEARN: "learn",
});

/**
 * The ladder. Array order IS the escalation policy — index 0 is tried first.
 *
 *   deterministic     same request → same command/action (reproducible)
 *   needsVerification self-reported success is not trusted; verify independently
 *   autoEscalate      failure / verification miss promotes to the next rung
 *   terminal          side-effect rung, never a control fallback (learn only)
 *
 * @type {ReadonlyArray<Readonly<object>>}
 */
const RUNGS = Object.freeze([
  Object.freeze({
    id: 1,
    key: "builtin",
    world: RUNG_WORLDS.BUILTIN,
    label: "Built-in tools",
    description: "Native YOY tools — file, shell, web fetch, documents. No external process, no UI.",
    deterministic: true,
    needsVerification: false,
    autoEscalate: true,
    terminal: false,
    typicalCostMs: 5,
    capability: "full",
  }),
  Object.freeze({
    id: 2,
    key: "app-harness",
    world: RUNG_WORLDS.APP_HARNESS,
    label: "App harness (probed / cached)",
    description:
      "A generated or cached per-app executor (CLI template, AppleScript, PowerShell). Fast and repeatable once built.",
    deterministic: true,
    needsVerification: false,
    autoEscalate: true,
    terminal: false,
    typicalCostMs: 60,
    capability: "full",
  }),
  Object.freeze({
    id: 3,
    key: "cli",
    world: RUNG_WORLDS.CLI,
    label: "CLI / sdef / capability map",
    description: "Direct binary invocation or a scriptable-definition dictionary lookup for scriptable apps.",
    deterministic: true,
    needsVerification: false,
    autoEscalate: true,
    terminal: false,
    typicalCostMs: 250,
    capability: "full",
  }),
  Object.freeze({
    id: 4,
    key: "browser",
    world: RUNG_WORLDS.BROWSER,
    label: "Browser CDP",
    description:
      "Chrome DevTools Protocol — tab targeting, DOM reads, JS execution, form fills. Used when the target is a web surface.",
    deterministic: true,
    needsVerification: true,
    autoEscalate: true,
    terminal: false,
    typicalCostMs: 500,
    capability: "full",
  }),
  Object.freeze({
    id: 5,
    key: "a11y",
    world: RUNG_WORLDS.A11Y,
    label: "A11y agent loop",
    description:
      "Accessibility-tree driving: perceive → find → act → verify. Requires a UI tree but no harness — this is the rung that removes the open-only dead end.",
    deterministic: false,
    needsVerification: true,
    autoEscalate: true,
    terminal: false,
    typicalCostMs: 1500,
    capability: "full",
  }),
  Object.freeze({
    id: 6,
    key: "vision",
    world: RUNG_WORLDS.VISION,
    label: "Vision / desktop agent",
    description: "Pixel-level fallback for canvas, games and custom-rendered UI where no accessibility tree exists.",
    deterministic: false,
    needsVerification: true,
    autoEscalate: true,
    terminal: false,
    typicalCostMs: 3000,
    capability: "partial",
  }),
  Object.freeze({
    id: 7,
    key: "learn",
    world: RUNG_WORLDS.LEARN,
    label: "Learn & cache (recipe write-back)",
    description:
      "Not a control fallback. After any rung succeeds, the working recipe is persisted so the next run of the same task starts higher up the ladder.",
    deterministic: false,
    needsVerification: false,
    autoEscalate: false,
    terminal: true,
    typicalCostMs: 20,
    capability: "full",
  }),
]);

/** Key of the terminal feedback rung (recipe write-back). */
const FEEDBACK_RUNG_KEY = "learn";

/** Control rungs only — the ones the orchestrator may escalate through. */
const CONTROL_RUNGS = Object.freeze(RUNGS.filter((r) => r.terminal !== true));

/** Fast id/key lookup, built once at module load. */
const RUNGS_BY_KEY = Object.freeze(
  RUNGS.reduce((acc, rung) => {
    acc[rung.key] = rung;
    return acc;
  }, {}),
);

const VALID_WORLDS = Object.freeze(Object.values(RUNG_WORLDS));

/** All rungs, in escalation order. */
function listRungs() {
  return RUNGS;
}

/** Rungs the orchestrator can escalate through (excludes the feedback rung). */
function listControlRungs() {
  return CONTROL_RUNGS;
}

/** All rung keys in escalation order. */
function rungKeys() {
  return RUNGS.map((r) => r.key);
}

/**
 * Resolve a rung by key ("a11y") or by numeric id (5).
 * @param {string|number} idOrKey
 * @returns {Readonly<object>|null}
 */
function getRung(idOrKey) {
  if (typeof idOrKey === "string") return RUNGS_BY_KEY[idOrKey] || null;
  if (typeof idOrKey === "number") return RUNGS.find((r) => r.id === idOrKey) || null;
  return null;
}

/**
 * Position of a rung in the ladder.
 * @param {string|number} idOrKey
 * @returns {number} index, or -1 when unknown
 */
function getRungIndex(idOrKey) {
  const rung = getRung(idOrKey);
  return rung ? RUNGS.indexOf(rung) : -1;
}

/**
 * Is this a rung the orchestrator will accept a handler for?
 * @param {string} key
 */
function isKnownRung(key) {
  return typeof key === "string" && Object.hasOwn(RUNGS_BY_KEY, key);
}

/** Compact ladder description — safe to embed in prompts or logs. */
function describeLadder() {
  return RUNGS.map((r) => ({
    id: r.id,
    key: r.key,
    label: r.label,
    world: r.world,
    deterministic: r.deterministic,
    needsVerification: r.needsVerification,
    autoEscalate: r.autoEscalate,
    terminal: r.terminal,
    typicalCostMs: r.typicalCostMs,
  }));
}

module.exports = {

  RUNGS,
  CONTROL_RUNGS,
  FEEDBACK_RUNG_KEY,
  VALID_WORLDS,
  listRungs,
  listControlRungs,
  rungKeys,
  getRung,
  getRungIndex,
  isKnownRung,
  describeLadder,
};
