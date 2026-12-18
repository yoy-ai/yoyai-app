"use strict";
/**
 * [PC-AUTOMATION Wave2 P1] AUTOMATION LAWS — SINGLE SOURCE OF TRUTH.
 *
 * PROBLEM THIS SOLVES (audit 2026-11-08):
 * The automation discipline text lived in TWO unrelated places, in TWO
 * different vocabularies, reaching the LLM through TWO different entry points:
 *
 *   - src/runtime/sdk/prompt-laws-injection.js  → 3 browser laws  (system prompt tail)
 *   - src/runtime/autoloop/desktop-agent.js     → 5 desktop rule blocks (tool result)
 *
 * Consequences that were observed:
 *   1. DUPLICATION-DRIFT — "re-perceive after a popup" existed twice with
 *      different wording and different force. Editing one left the other stale,
 *      so the LLM could receive contradictory instructions in one turn.
 *   2. MUTUAL BLINDNESS — a browser task saw ONLY the 3 browser laws; a
 *      desktop task saw ONLY the 5 desktop blocks. Same machine, same tools,
 *      different rule sets depending on which door was used.
 *   3. COVERAGE HOLES — proof-of-state / buffer-vs-disk / artifact-freshness /
 *      count-invariant / numeric-exact / query-fidelity were NOWHERE in the
 *      repo, despite being the exact failure modes seen in production runs.
 *
 * CONTRACT:
 *   - This file is the ONLY place automation law text may be written.
 *   - Every consumer renders from BLOCKS by domain id. No local copies.
 *   - Static strings only: zero LLM calls, zero subprocess, zero I/O.
 *   - Kill switch: env YOY_DISABLE_PROMPT_LAWS=1  (unchanged semantics:
 *     browser injection goes fully empty; desktop keeps its legacy block set
 *     and drops only the Wave2 universal laws, because desktop never had a
 *     kill switch before and losing its safety text would be a regression).
 *   - Parity is machine-enforced: src/tests/unit/automation-laws-parity.test.js
 *     fails if law text reappears outside this file.
 */

// ─────────────────────────────────────────────────────────────────────────────
// BLOCKS — every law, once. Lines are rendered joined by "\n".
// ─────────────────────────────────────────────────────────────────────────────
const BLOCKS = {
  // ── Browser entry (lifted byte-verbatim from prompt-laws-injection.js) ─────
  browserLaws: [
    "Browser law 1: reuse an existing same-origin tab before opening any new tab; opening a tab requires a reason you can state.",
    "Browser law 2: before any login-gated action, state which browser + tab + account you are acting as; if unknown, check identity first.",
    "Browser law 3: after any popup/dialog appears, re-perceive the screen before clicking anything.",
  ],

  // ── Desktop entry (lifted byte-verbatim from desktop-agent.js) ────────────
  antiLoop: [
    "── ANTI-LOOP LAW (hard) ──",
    "If the SAME click / keystroke / typed text has not changed the screen after 2 attempts, STOP repeating it.",
    "A 3rd identical attempt is always wasted work. Instead: re-perceive, name the real blocker,",
    "then switch mechanism — a11y_click, keyboard nav (Tab / Enter / Escape), or shell/CLI instead of GUI.",
  ],

  dialogExitLadder: [
    "── DIALOG EXIT LADDER ──",
    "When a dialog or popup blocks you, do NOT blind-press Enter (it often picks the WRONG button).",
    "Ladder: (1) perceive() and READ the dialog's buttons; (2) Escape once to dismiss;",
    "(3) click the explicit button by name via a11y_click; (4) only then use Enter, after confirming",
    "which button currently has focus. Never press Enter twice in a row on an unknown dialog.",
  ],

  selectFocusTruth: [
    "── SELECT / FOCUS TRUTH ──",
    "Before typing into a field: click it, then confirm focus (cursor visible / field highlighted) via perceive().",
    "Clear existing text first (Ctrl+A then type, or select-all + Delete) — appending to stale text is a silent failure.",
    "When picking a list item, click ONCE and verify the selection visually. A second click usually DESELECTS it.",
  ],

  fileFormatTruth: [
    "── FILE FORMAT TRUTH ──",
    'Save in the format the task asks for. If a "Keep current format?" dialog appears, choose the format',
    "that MATCHES the requested extension (.docx/.xlsx/.pptx/.pdf/.odt), not the default.",
    "After saving, confirm the file's real extension on disk — LibreOffice silently renames/.odt-ifies.",
  ],

  // ── Wave2 universal laws — the six coverage holes from the audit ──────────
  // These were previously nowhere in the codebase. One line each: cheap to
  // inject, impossible to misread.
  proofOfState: [
    "── PROOF-OF-STATE LAW ──",
    "Never report success from what you INTENDED to do. Read the real state back — ls -l / read_file / perceive —",
    "and quote the evidence (size, content, visible widget). No evidence = not done.",
  ],

  bufferVsDisk: [
    "── BUFFER-VS-DISK LAW ──",
    "What is visible in the app buffer is NOT saved. Commit the save, then re-open or stat the file on disk.",
    "Editor state and disk state are two different truths; only disk counts.",
  ],

  artifactFreshness: [
    "── ARTIFACT-FRESHNESS LAW ──",
    "A file left over from an earlier run can masquerade as this run's output. Check mtime/size CHANGED during your run,",
    "or delete-then-verify. Stale evidence is not evidence.",
  ],

  countInvariant: [
    "── COUNT-INVARIANT LAW ──",
    "When the task names a quantity (N files / rows / slides / copies), count the actual rendered objects",
    "and compare to N. Never infer the count from the steps you performed.",
  ],

  numericExact: [
    "── NUMERIC-EXACT LAW ──",
    "Numeric output must carry the exact value, precision and unit the task states.",
    "No rounding, no reformatting, no locale drift unless explicitly asked.",
  ],

  queryFidelity: [
    "── QUERY-FIDELITY LAW ──",
    "When searching or typing a string from the task, copy it VERBATIM — punctuation, case, separators, dates.",
    "Normalising it into your own paraphrase silently misses exact matches.",
  ],

  // ── Wave2.1 — three laws merged from the parallel unify branch (PR #1333),
  // union reconcile so there is exactly ONE registry. Text derived verbatim. ──
  batchParity: [
    "── BATCH-PARITY LAW ──",
    "Verify batch operations by SET, not by count: after applying to N items, confirm EACH item by name/ID.",
    "Batch calls can silently skip members while still reporting success.",
  ],

  checklistDrift: [
    "── CHECKLIST-DRIFT LAW ──",
    "Treat every numbered requirement in the task as its own checklist item; before claiming done,",
    "walk the ORIGINAL list item by item — tasks silently drop their later requirements.",
  ],

  redoAfterDestructive: [
    "── REDO-AFTER-DESTRUCTIVE LAW ──",
    "After any undo/revert/discard your work is GONE — re-verify the artifact still exists with your changes;",
    "if not, redo the work before reporting anything.",
  ],

  typingSink: [
    "── TYPING-SINK LAW ──",
    "Before typing, NAME the target sink (which field/bar/window) and confirm focus landed there.",
    "Text typed into the wrong sink is invisible work — after typing, read the field's content back, not just the screen.",
  ],

  exportDialogReadback: [
    "── EXPORT-DIALOG READBACK LAW ──",
    "Export/save dialogs RESET their options between attempts — re-verify format, margins and destination on EVERY dialog pass.",
    "A correct first export can be destroyed by a second export that silently reverted the settings. Verify the output file after the LAST dialog.",
  ],
};

// ─────────────────────────────────────────────────────────────────────────────
// DOMAINS — which blocks reach which entry point.
// A block may serve several domains; it is still written ONCE above.
// ─────────────────────────────────────────────────────────────────────────────
const DOMAINS = {
  browser: ["browserLaws", "proofOfState", "artifactFreshness", "queryFidelity"],
  desktop: [
    "antiLoop",
    "dialogExitLadder",
    "selectFocusTruth",
    "fileFormatTruth",
    "proofOfState",
    "bufferVsDisk",
    "redoAfterDestructive",
    "artifactFreshness",
    "countInvariant",
    "batchParity",
    "numericExact",
    "checklistDrift",
    "typingSink",
    "exportDialogReadback",
  ],
  verify: ["proofOfState", "bufferVsDisk", "artifactFreshness", "countInvariant"],
  numeric: ["numericExact", "countInvariant", "queryFidelity"],
};

// Legacy desktop blocks stay on even when the kill switch is set (they were
// unconditional before Wave2 — turning them off would be a behaviour loss).
const DESKTOP_LEGACY = ["antiLoop", "dialogExitLadder", "selectFocusTruth", "fileFormatTruth"];

function _lawsDisabled() {
  try {
    return !!process.env.YOY_DISABLE_PROMPT_LAWS;
  } catch (_) {
    return false;
  }
}

/**
 * Format law lines for injection: a blank line before every "──" section header
 * except the first. SINGLE formatting implementation — both entry points use
 * this, so browser and desktop can never look different for the same law.
 */
function formatLines(lines) {
  const out = [];
  for (const line of lines || []) {
    if (line.startsWith("── ") && out.length) out.push("");
    out.push(line);
  }
  return out;
}

/** Resolve block ids → flat line array. Unknown ids are skipped loudly-safe. */
function renderBlocks(ids) {
  const out = [];
  for (const id of ids || []) {
    const block = BLOCKS[id];
    if (!block) continue;
    out.push(...block);
  }
  return out;
}

/** Browser law lines, formatted for injection. Empty array when disabled. */
function getBrowserLawLines() {
  if (_lawsDisabled()) return [];
  return formatLines(renderBlocks(DOMAINS.browser));
}

/** Desktop law lines for the autonomous-instructions block. */
function getDesktopLawLines() {
  const ids = _lawsDisabled() ? DESKTOP_LEGACY : DOMAINS.desktop;
  return formatLines(renderBlocks(ids));
}

/** Generic accessor for future entry points (verify / numeric). */
function getDomainLawLines(domain) {
  if (_lawsDisabled()) return renderBlocks(DOMAINS[domain] || []);
  return renderBlocks(DOMAINS[domain] || []);
}

module.exports = {
  BLOCKS,
  DOMAINS,
  DESKTOP_LEGACY,
  renderBlocks,
  formatLines,
  getBrowserLawLines,
  getDesktopLawLines,
  getDomainLawLines,
};
