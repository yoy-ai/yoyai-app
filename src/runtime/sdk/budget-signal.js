"use strict";
/**
 * budget-signal.js — [P4 2026-12-01] Budget as a RUNTIME SIGNAL on the SDK agent path.
 *
 * Gap being closed: agent.js:186 lazy-loads the TokenBudgetManager but never
 * consults it, and the SDK system prompt carried ZERO budget information —
 * the LLM could not see its own remaining ammo mid-task (plan row: "budget
 * 變 runtime 信號，唔係事後帳"). The relay/chatroom path already injects
 * formatForUSAP() at relay-prompt-methods.js:105; this module brings the same
 * signal to the SDK path WITHOUT double-injecting (see the dedup guard in
 * system-prompt-assembly.js) and without weakening anything:
 *
 * Design rules (Boss directive: "real improvement only not weakening yoy"):
 *   1. FAIL-OPEN: null manager / any throw → "" — a billing read error must
 *      never kill or stall a turn.
 *   2. ZERO BYTES under the gentle-awareness gate: formatForUSAP() already
 *      returns "" for free tier, power_user (BYO key), and <70% used. We add
 *      nothing on top — under 70% the prompt is byte-identical to today.
 *   3. CACHE SAFE: the output always starts with "## TOKEN BUDGET STATUS",
 *      already a registered DYNAMIC_HEADING in ai/prompt-cache-split.js —
 *      the splitter moves the whole block into the per-turn tail, so the
 *      growing used-token number can never bust the byte-stable cached
 *      prefix (the u5 B2 lesson, m-64380a85).
 *   4. EXHAUSTED IS LOUD: when isWithinBudget() says NOT allowed, the signal
 *      is emitted even if the USAP line is empty — the model must know it is
 *      about to be shut off mid-task, not discover it from a dead provider.
 *
 * Pure module: no fs, no config, no side effects. All state comes in through
 * the manager argument, so tests inject fakes (p4-budget-runtime-signal.test.js).
 */

const HEADING = "## TOKEN BUDGET STATUS";

// Bounded once-per-process warn — same discipline as system-prompt-assembly.js
// _warnSwallowed: first failure surfaces, repeats stay silent (no log spam on
// every turn when billing state is persistently unreadable).
let _warnedConsult = false;
let _warnedUsap = false;

/**
 * Build the budget signal block for THIS turn's system prompt tail.
 * @param {object|null} manager - a TokenBudgetManager-like object (or null)
 * @returns {Promise<string>} "" or "## TOKEN BUDGET STATUS\n…\nConsult: …"
 */
async function buildBudgetSignal(manager) {
  if (!manager) return "";

  // Pre-flight consult (the plan's core ask: agent.js must CONSULT, not just load).
  let consult = null;
  try {
    consult = await manager.isWithinBudget(1000);
  } catch (e) {
    consult = null; // fail-open: billing read error must not touch the turn
    if (!_warnedConsult) {
      _warnedConsult = true;
      console.warn("[budget-signal] isWithinBudget failed (once, non-fatal):", e && e.message);
    }
  }

  // Gentle-awareness line (already tier-gated + 70%-gated inside the manager).
  let usap = "";
  try {
    usap = manager.formatForUSAP ? String(manager.formatForUSAP() || "") : "";
  } catch (e) {
    usap = "";
    if (!_warnedUsap) {
      _warnedUsap = true;
      console.warn("[budget-signal] formatForUSAP failed (once, non-fatal):", e && e.message);
    }
  }

  const consultBlocked = consult && consult.allowed === false;

  // Under the gate AND within budget → zero prompt bytes (no weakening).
  if (!usap && !consultBlocked) return "";

  const lines = [HEADING];
  if (usap) lines.push(usap);

  if (consult) {
    const state = consult.allowed === false ? "NOT allowed" : "allowed";
    const reason = consult.reason || "";
    const model = consult.suggestedModel ? ` (suggested model: ${consult.suggestedModel})` : "";
    lines.push(`Consult: ${state} — ${reason}${model}`);
  }

  return lines.join("\n");
}

module.exports = { buildBudgetSignal, HEADING };
