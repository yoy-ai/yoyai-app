/**
 * open-only-handoff.js — W3: replace the open-only dead end with a rung-5 hand-off.
 * ─────────────────────────────────────────────────────────────────────────────
 * G1 (2026-09-25 automation stack review): when app-control could only OPEN an
 * app (no CLI, no template, no sdef), its context doc told the LLM the app
 * "can be opened and closed" — a dead end. That was a lie by omission: the
 * moment the app is open and frontmost, the a11y rung (rung 5) can drive it
 * completely (a11y_snapshot -> a11y_find -> a11y_click / keyboard_type), with
 * the vision rung (rung 6) as backup.
 *
 * This module produces the structured hand-off that the generic app-control
 * doc now embeds:
 *   - instructions the LLM can follow immediately after `open`
 *   - a machine-readable handoff descriptor the orchestrator can act on
 *
 * Pure module: no I/O, no platform calls, fully testable.
 *
 * License: YOY Proprietary
 */

"use strict";

/** Ladder rung that receives the hand-off (a11y = rung 5, vision = rung 6). */
const HANDOFF_RUNG = "a11y";
const BACKUP_RUNG = "vision";

/** Tools the LLM should use, in order, after the app opens. */
const HANDOFF_SEQUENCE = [
  { tool: "a11y_snapshot", why: "read the app's full element tree now that it is frontmost" },
  { tool: "a11y_find", why: "locate the exact element to interact with" },
  { tool: "a11y_click", why: "click it through the accessibility bridge (coordinates optional)" },
  { tool: "keyboard_type", why: "type into whatever now has focus" },
  { tool: "perceive", why: "if the a11y tree is empty, see the screen via vision fallback" },
];

/**
 * Build the open-only hand-off.
 *
 * @param {object} args
 * @param {string} args.appName — the app being opened
 * @param {string} [args.platform] — process.platform (default: auto)
 * @returns {{handoff: string, rung: string, backupRung: string, sequence: Array, instructions: string}}
 */
function buildOpenOnlyHandoff({ appName, platform } = {}) {
  const app = String(appName || "the app");
  const plat = platform || process.platform;

  const instructions = [
    `${app} has no CLI, template, or scripting bridge — structural control is unavailable.`,
    `It is NOT a dead end: after \`open\`, ${app} is frontmost and the a11y rung can drive it.`,
    `Sequence: open the app -> a11y_snapshot (element tree) -> a11y_find (target) -> a11y_click / keyboard_type.`,
    `If the a11y tree comes back empty (unscriptable app), fall back to \`perceive\` (vision rung) and pixel-level mouse_click.`,
    plat === "win32"
      ? `On Windows, UIA is queried automatically; if TCC/UIA access is blocked, the permissions doctor is offered.`
      : `On macOS, grant Accessibility permission if prompted; the TCC doctor self-heals on block.`,
  ].join("\n");

  return {
    handoff: "a11y-after-open",
    rung: HANDOFF_RUNG,
    backupRung: BACKUP_RUNG,
    sequence: HANDOFF_SEQUENCE.map((s) => ({ ...s })),
    instructions,
  };
}

/**
 * True when an app-control probe/doc indicates the open-only tier.
 * Used by orchestrator wiring to decide whether to attach the hand-off.
 *
 * @param {{method?: string, source?: string}|null} probeOrDoc
 * @returns {boolean}
 */
function isOpenOnly(probeOrDoc) {
  if (!probeOrDoc || typeof probeOrDoc !== "object") return false;
  return probeOrDoc.method === "open_only" || probeOrDoc.source === "generic";
}

module.exports = { buildOpenOnlyHandoff, isOpenOnly, HANDOFF_RUNG, BACKUP_RUNG, HANDOFF_SEQUENCE };
