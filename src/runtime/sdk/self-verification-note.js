"use strict";

/**
 * Self-verification note builder — [AME C327] extracted verbatim from
 * agent.js prepareStep (L1511-1575, zone sha1 66ffb5bc3c320d7b0d045b1d721e6ade06020efa).
 *
 * Two responsibilities, kept in their original order and byte-identical form:
 *   1. DELIVERY CHECK — summarise succeeded/failed tools from the action ledger so
 *      the model must reconcile its claims against reality before responding.
 *   2. SELF-CORRECTION — after failures, inject error-specific recovery hints so
 *      next step tries a DIFFERENT approach instead of repeating the same call.
 *
 * Contract: pure string builder. Returns "" when the ledger has no items, so the
 * caller can append the result unconditionally (byte-identical concat to the
 * pre-C327 inline `note += ...` sequence).
 *
 * @param {{ _dc: object|null, stepNumber: number }} args
 *   _dc        - ActionLedger.getDeliveryCheck() result (null/undefined tolerated)
 *   stepNumber - current prepareStep step number (gates self-correction to >= 2)
 * @returns {string} note fragment to append to the step progress note
 */

// ── Self-Correction rule table (order preserved from the original if-chain).
// `any` = hit when ANY keyword appears; `all` = hit when EVERY keyword appears
// (the "empty" + "search" rule was an && pair in the original).
const _HINT_RULES = [
  {
    any: ["enoent", "not found", "no such file"],
    hint: "Path/file not found → run `ls` or `read_file` to verify the path exists before retrying.",
  },
  {
    any: ["eacces", "permission", "blocked"],
    hint: "Permission denied → check file/folder permissions, avoid sudo.",
  },
  {
    any: ["oldtext", "not match", "source protection"],
    hint: "Text replacement failed → read the file first to get EXACT content, then retry patch.",
  },
  {
    all: ["empty", "search"],
    hint: "Search returned empty → try different keywords or use web_search with a more specific query.",
  },
  {
    any: ["timed out", "timeout"],
    hint: "Command timed out → break into smaller steps or reduce scope.",
  },
];

/**
 * DELIVERY CHECK section — succeeded/failed ledger summary.
 * Verbatim line sequence from the pre-refactor builder.
 *
 * @param {object} _dc ActionLedger.getDeliveryCheck() result (items guaranteed)
 * @returns {string} delivery-check note fragment
 */
function _deliveryCheckSection(_dc) {
  let note = `\n\n[DELIVERY CHECK — ${_dc.summary}]`;
  for (const item of _dc.items) {
    note += `\n  ${item}`;
  }
  if (_dc.hasFailures) {
    note += `\n⚠️ Some tools FAILED. You MUST explain ❌ items. Do NOT claim results from failed tools.`;
  }
  if (_dc.hasFileOutputs) {
    note += `\n📎 Files created: ${_dc.filePaths.map((f) => `${f.status} ${f.path}`).join(" | ")}`;
    note += `\nBefore claiming "File saved to X" → verify the ✅ status above.`;
  }
  return note;
}

/**
 * Collect de-duplicated recovery hints for the given failed ledger items.
 * Iteration order preserved: failed items outer, rule table inner.
 *
 * @param {string[]} failedItems ledger items containing "❌"
 * @returns {string[]} unique hints in first-seen order
 */
function _collectRecoveryHints(failedItems) {
  const errorHints = [];
  for (const fail of failedItems) {
    const lower = fail.toLowerCase();
    for (const rule of _HINT_RULES) {
      const hit = rule.all
        ? rule.all.every((keyword) => lower.includes(keyword))
        : rule.any.some((keyword) => lower.includes(keyword));
      if (hit) errorHints.push(rule.hint);
    }
  }
  return [...new Set(errorHints)];
}

/**
 * SELF-CORRECTION section — error-specific recovery hints, gated to
 * stepNumber >= 2 (verbatim text from the pre-refactor builder).
 *
 * @param {object} _dc ActionLedger.getDeliveryCheck() result (items guaranteed)
 * @param {number} stepNumber current prepareStep step number
 * @returns {string} self-correction note fragment ("" when no hints apply)
 */
function _selfCorrectionSection(_dc, stepNumber) {
  if (!_dc.hasFailures || stepNumber < 2) return "";
  const failedItems = _dc.items.filter((it) => it.includes("❌"));
  const uniqueHints = _collectRecoveryHints(failedItems);
  if (uniqueHints.length === 0) return "";
  let note = `\n\n🔧 SELF-CORRECTION — previous approach failed. Try a different strategy:`;
  for (const hint of uniqueHints) {
    note += `\n  • ${hint}`;
  }
  note += `\nDo NOT repeat the exact same call. Change your approach.`;
  return note;
}

function buildSelfVerificationNote({ _dc, stepNumber } = {}) {
  let note = "";
  if (_dc && _dc.items.length > 0) {
    note += _deliveryCheckSection(_dc);
    note += _selfCorrectionSection(_dc, stepNumber);
  }
  return note;
}

module.exports = { buildSelfVerificationNote };
