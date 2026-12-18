/**
 * silent-catch-common.js — single owner for the audit-silent-catch pin vocabulary.
 *
 * [hugo debt 2026-11-13] a125 (and ~30 sibling sentinel pins) hand-copied the
 * sentinel + handler regexes out of scripts/audit-silent-catch.cjs. The copies
 * drift whenever the audit evolves (the audit narrowed its counter rule on
 * 2026-11-13; the copies didn't notice). This helper derives BOTH regexes from
 * the audit's exported vocabulary, so the pin vocabulary can never drift again.
 * Sibling pins migrate one file per debt tick (lineage-common.js precedent).
 *
 * Divergence kept ON PURPOSE: the audit's counter rule only credits an
 * increment whose identifier is named like a problem counter
 * (COUNTER_NAME_RE); this regex approximation counts ANY ++/--/+=/-= capture
 * as handled — a weaker pin that can never false-red a sanctioned fix.
 */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
// Requiring the audit does NOT run it: scripts/audit-silent-catch.cjs gates its
// CLI walk behind `require.main !== module` and exports vocabulary only.
const { SENTINEL_RE, HANDLER_MEMBERS, HANDLER_CALLEES } = require("../../../../scripts/audit-silent-catch.cjs");

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Sentinel comment vocabulary — same source of truth as the audit itself.
const SENTINEL = SENTINEL_RE;

// Mirrors audit-silent-catch.cjs hasHandler() vocabulary (derived from the
// exported sets, never hand-copied): return/throw statements, handler-member
// and handler-callee calls, collector push(), increment captures.
const HANDLES = new RegExp(
  [
    String.raw`\breturn\b`,
    String.raw`\bthrow\b`,
    `\\.(?:${[...HANDLER_MEMBERS].map(escapeRe).join("|")})\\s*\\(`,
    `\\b(?:${[...HANDLER_CALLEES].map(escapeRe).join("|")})\\s*\\(`,
    String.raw`\.push\s*\(`,
    String.raw`(\w+)\s*(?:\+\+|--|\+=|-=)`,
  ].join("|"),
);

/** Extract every `catch (...) { ... }` body with balanced braces. */
function catchBodies(src) {
  const out = [];
  const re = /catch\s*(?:\([^)]*\))?\s*\{/g;
  let m;
  while ((m = re.exec(src))) {
    let i = re.lastIndex;
    let depth = 1;
    while (i < src.length && depth > 0) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}") depth--;
      i++;
    }
    const startLine = src.slice(0, m.index).split("\n").length;
    out.push({ line: startLine, body: src.slice(re.lastIndex, i - 1) });
  }
  return out;
}

export { SENTINEL, HANDLES, catchBodies };
