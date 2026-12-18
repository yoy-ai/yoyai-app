/**
 * AME Wave G7 — Session Boundary (Checkpoint & Handoff)
 *
 * Solves the hardest failure mode in the design (§5): a finite session must
 * hand off to the next finite session with ZERO loss. When context usage
 * crosses a threshold (65 / 75 / 85%), or a wall-clock/token budget is
 * exhausted, the boundary manager:
 *
 *   1. writes a durable checkpoint (the MissionStore ledger IS the state),
 *   2. produces a compact Handoff Note (what the next session must know),
 *   3. reports whether the mission should suspend and resume later.
 *
 * It is pure/stateless over a MissionStore — the ledger already holds the
 * truth; this module only decides WHEN to cut and WHAT to carry across.
 */

const { MISSION_STATUS, UNIT_STATUS } = require("./mission-store");
const fs = require("fs");
const path = require("path");
const { writeJsonAtomicSync } = require("../util/atomic-write");

const THRESHOLDS = Object.freeze({ SOFT: 0.65, WARN: 0.75, HARD: 0.85 });

/** A persisted handoff older than this is treated as stale (a dead session). */
const HANDOFF_MAX_AGE_MS = 6 * 60 * 60 * 1000;

/**
 * Decide whether the current session must hand off, based on context usage
 * and/or budgets. Returns a normalised decision.
 * @param {object} opts
 * @param {number} opts.usedTokens
 * @param {number} opts.windowTokens
 * @param {number} [opts.elapsedMs]
 * @param {number} [opts.maxWallClockMs]
 * @returns {{shouldHandoff:boolean, level:"ok"|"soft"|"warn"|"hard", usage:number, reason:string}}
 */
/**
 * Coerce a budget/token value to a finite number, or null when it is not one.
 * W1110-A34: numeric strings ("1800000") arrive from JSON/env config and used to
 * be dropped by a bare `Number.isFinite()` gate — which silently disabled the
 * wall-clock cap instead of enforcing it.
 */
function _finiteNum(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function shouldHandoff(opts = {}) {
  const used = _finiteNum(opts.usedTokens);
  const window = _finiteNum(opts.windowTokens);
  // Usage is only "known" when BOTH sides are real numbers and the window is
  // positive. W1110-A34: previously usedTokens>0 with windowTokens:0 produced
  // usage 0 and the reason "within budget" — a silent lie that suppressed every
  // context-based handoff for the rest of the session.
  const windowKnown = window !== null && window > 0;
  const usageKnown = used !== null && windowKnown;
  const usage = usageKnown ? used / window : 0;

  const elapsed = _finiteNum(opts.elapsedMs);
  const budget = _finiteNum(opts.maxWallClockMs);
  // A budget of 0 (or below) means "no cap", not "already exhausted".
  if (elapsed !== null && budget !== null && budget > 0 && elapsed >= budget) {
    return { shouldHandoff: true, level: "hard", usage, usageKnown, reason: "wall-clock budget exhausted" };
  }
  // [W1110 fail-closed 2026-11-11] Tokens are IN PLAY but the window is unknown
  // (windowTokens=0 / unresolved registry): we cannot prove there is room.
  // Overflow is fatal and a checkpoint+handoff is cheap, so fail CLOSED. This
  // branch (and the UNVERIFIED wording below) was dropped by the A34 rewrite
  // 027ffb829 while its own pin test stayed — head answered "ok" to a session it
  // could not measure, which is exactly the silent fail-open the lane exists to
  // kill. Narrow by design: only fires when usedTokens is a real positive number.
  if (!windowKnown && used !== null && used > 0) {
    return {
      shouldHandoff: true,
      level: "warn",
      usage,
      usageKnown: false,
      reason: `context window unknown (windowTokens=${opts.windowTokens}) with ${used} token(s) in play — fail-closed handoff`,
    };
  }
  if (usageKnown && usage >= THRESHOLDS.HARD) return { shouldHandoff: true, level: "hard", usage, usageKnown, reason: "context ≥ 85%" };
  if (usageKnown && usage >= THRESHOLDS.WARN) return { shouldHandoff: true, level: "warn", usage, usageKnown, reason: "context ≥ 75%" };
  if (usageKnown && usage >= THRESHOLDS.SOFT) return { shouldHandoff: true, level: "soft", usage, usageKnown, reason: "context ≥ 65%" };
  if (!usageKnown) {
    return {
      shouldHandoff: false,
      level: "ok",
      usage,
      usageKnown: false,
      reason: windowKnown
        ? "context usage not measured (usedTokens unmeasured) — budget UNVERIFIED"
        : "context usage not measured (no usedTokens/windowTokens) — budget UNVERIFIED",
    };
  }
  return { shouldHandoff: false, level: "ok", usage, usageKnown, reason: "within budget" };
}

/**
 * Build the Handoff Note a fresh session needs. Derived entirely from the
 * durable ledger, so it is always consistent with reality.
 * @param {import('./mission-store').MissionStore} store
 * @param {object} [decision] - from shouldHandoff()
 * @returns {object}
 */
function buildHandoff(store, decision = {}) {
  const d = store._ensureLoaded();
  const brief = store.buildReentryBrief();
  return {
    missionId: d.id,
    objective: d.objective,
    planVersion: d.planVersion,
    reason: decision.reason || "checkpoint",
    level: decision.level || "soft",
    usage: decision.usage || 0,
    resumeFrom: brief.cursor,
    next: brief.next,
    parked: brief.parked,
    blocked: brief.blocked,
    awaitingReview: brief.awaitingReview,
    progress: brief.progress,
    suspend: d.status === MISSION_STATUS.ACTIVE,
    at: store._now(),
  };
}

/**
 * Render a Handoff Note as compact markdown for the next session's prompt.
 */
function formatHandoff(note) {
  if (!note) return "";
  // W1110-A34: this renderer runs on notes rebuilt from the durable ledger AND
  // on handoff.json re-read from disk. A partial / older-schema note (no
  // `progress`, no `next`, non-array parked lists) used to throw
  // `TypeError: Cannot read properties of undefined (reading 'done')` — losing
  // the handoff at exactly the moment the next session needs it. Every nested
  // read below is now guarded; the rendered shape is unchanged for full notes.
  const progress = note.progress && typeof note.progress === "object" ? note.progress : {};
  const done = _finiteNum(progress.done);
  const total = _finiteNum(progress.total);
  const planVersion = _finiteNum(note.planVersion);
  const asList = (v) => (Array.isArray(v) ? v : typeof v === "string" && v ? [v] : []);
  const lines = [
    `## AME Handoff — ${note.missionId === undefined || note.missionId === null ? "(unknown mission)" : note.missionId}`,
    `**Objective:** ${note.objective === undefined || note.objective === null ? "—" : note.objective}`,
    `**Progress:** ${done === null ? "—" : done}/${total === null ? "—" : total} done (plan v${planVersion === null ? "—" : planVersion})`,
    `**Resume at:** ${note.resumeFrom && note.resumeFrom.unitId ? note.resumeFrom.unitId : "—"}`,
  ];
  if (note.next && note.next.id) lines.push(`**Next runnable:** ${note.next.id} — ${note.next.title === undefined ? "" : note.next.title}`);
  const parked = asList(note.parked);
  const blocked = asList(note.blocked);
  const awaitingReview = asList(note.awaitingReview);
  if (parked.length) lines.push(`**Parked:** ${parked.join(", ")}`);
  if (blocked.length) lines.push(`**Blocked:** ${blocked.join(", ")}`);
  if (awaitingReview.length) lines.push(`**Awaiting review:** ${awaitingReview.join(", ")}`);
  lines.push(`**Handoff reason:** ${note.reason === undefined ? "checkpoint" : note.reason} (${note.level === undefined ? "soft" : note.level})`);
  return lines.join("\n");
}

/**
 * Render an INHERITED handoff descriptor (the output of readHandoff) as a
 * compact prompt block for the FRESH session.
 *
 * W1110-A36: readHandoff()/runMission() made a successor *aware* of the cut,
 * but only inside the runMission return value — the system-prompt path
 * (reentry-inject → getReentryInjection) still told the model "Active mission,
 * resume from cursor" with no hint that the previous session died at 85%
 * context. The model then re-did work whose results were already journalled.
 *
 * [RESTORED 2026-11-11] 74d94c003 "apply newest lane version per file"
 * reverted this block along with 9 other W1110 lanes; reentry-inject.js:62
 * still requires it, so the inherited-cut block was silently dropped.
 *
 * Prompt cost is bounded on purpose: at most 5 short lines, and "" whenever the
 * note is not usable (stale / foreign mission / absent). Never throws —
 * a malformed note must cost zero, not kill the prompt.
 *
 * @param {object|null} inherited - {usable, note, ageMs, path} from readHandoff()
 * @returns {string} markdown block, or "" for zero prompt cost
 */
function formatInheritedHandoff(inherited) {
  try {
    if (!inherited || inherited.usable !== true || !inherited.note) return "";
    const n = inherited.note;
    if (typeof n !== "object" || Array.isArray(n)) return "";
    const usage = _finiteNum(n.usage);
    const pct = usage === null ? null : Math.round(usage * 100);
    const resume = n.resumeFrom && n.resumeFrom.unitId ? n.resumeFrom.unitId : null;
    const ageMs = Number(inherited.ageMs);
    const ageMin = Number.isFinite(ageMs) ? Math.max(1, Math.round(ageMs / 60000)) : null;
    const reason = n.reason === undefined || n.reason === null ? "checkpoint" : String(n.reason);
    const level = n.level === undefined || n.level === null ? "soft" : String(n.level);
    const lines = ["## INHERITED SESSION CUT (previous session, same mission)"];
    lines.push(`**Previous session stopped:** ${reason} (${level})${pct === null ? "" : ` · context ${pct}%`}`);
    if (resume) lines.push(`**Resume at:** ${resume}`);
    if (ageMin !== null) lines.push(`**Cut ~${ageMin}m ago.** The ledger is the truth — re-read it before acting; do not trust this note over it.`);
    lines.push("Do NOT redo units already recorded as done. The inherited note is archived as handoff.consumed.json once this session consumes it.");
    return lines.join("\n");
  } catch {
    return "";
  }
}

/**
 * Persist a handoff note beside the ledger (so the next process can read it
 * even before it builds its own). Fail-silent — the ledger remains the truth.
 */
function writeHandoff(store, note) {
  try {
    const p = path.join(store.dir, "handoff.json");
    writeJsonAtomicSync(p, note, 2); // batch160: shared util - unique scratch + bounded 10x EPERM/EACCES/EBUSY rename retry
    return p;
  } catch {
    return null;
  }
}

/**
 * Read the handoff note a PREVIOUS session persisted, so a successor starts
 * knowing why the last session was cut (W1110-A35: writeHandoff() had zero
 * readers — the note was written and then silently ignored forever).
 *
 * Trust bytes, never prose: a note is only usable when it parses, belongs to
 * THIS mission, and is younger than `maxAgeMs`. Anything else returns a
 * descriptor with `usable: false` so callers can log the reason instead of
 * silently inheriting a fossil. Fail-silent — the ledger remains the truth.
 *
 * @param {import('./mission-store').MissionStore} store
 * @param {object} [opts] {maxAgeMs}
 * @returns {null | {note:object, path:string, ageMs:number, stale:boolean,
 *                   missionMismatch:boolean, usable:boolean, reason:string}}
 */
function readHandoff(store, opts = {}) {
  const p = path.join(store.dir, "handoff.json");
  let note;
  try {
    note = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null; // absent or unparseable — nothing to inherit
  }
  if (!note || typeof note !== "object" || Array.isArray(note)) return null;

  const maxAgeMs = Number.isFinite(opts.maxAgeMs) ? opts.maxAgeMs : HANDOFF_MAX_AGE_MS;
  const now = store._now ? store._now() : Date.now();
  const at = Number(note.at);
  const ageMs = Number.isFinite(at) ? Math.max(0, now - at) : Infinity;
  const stale = !(ageMs <= maxAgeMs);
  const missionMismatch = !!note.missionId && !!store.id && note.missionId !== store.id;

  let reason;
  if (missionMismatch) reason = `handoff belongs to mission ${note.missionId}, not ${store.id}`;
  else if (stale) reason = "handoff is stale (older than " + maxAgeMs + "ms)";
  else reason = "inherited " + (note.reason || "checkpoint") + " (" + (note.level || "soft") + ")";

  return { note, path: p, ageMs, stale, missionMismatch, usable: !stale && !missionMismatch, reason };
}

/**
 * Archive a consumed handoff so a later session cannot replay it as if it were
 * fresh. Rename (not delete) keeps the evidence on disk for post-mortems.
 * Fail-silent by design.
 * @returns {string|null} the archived path, or null
 */
function consumeHandoff(store) {
  try {
    const from = path.join(store.dir, "handoff.json");
    const to = path.join(store.dir, "handoff.consumed.json");
    fs.renameSync(from, to);
    return to;
  } catch {
    return null;
  }
}

/** Convenience: decide → build → persist in one call. */
function checkpoint(store, opts = {}) {
  const decision = shouldHandoff(opts);
  const note = buildHandoff(store, decision);
  const path = decision.shouldHandoff ? writeHandoff(store, note) : null;
  return { decision, note, handoffPath: path };
}

module.exports = { SessionBoundary: { shouldHandoff, buildHandoff, formatHandoff, formatInheritedHandoff, readHandoff, consumeHandoff, checkpoint }, shouldHandoff, buildHandoff, formatHandoff, formatInheritedHandoff, readHandoff, consumeHandoff, checkpoint, THRESHOLDS, HANDOFF_MAX_AGE_MS };
