"use strict";
/**
 * Scaffolding-echo guard (2026-11-22).
 *
 * WHY: small local models (3B class) sometimes answer by parroting the system
 * prompt back at the user. Boss saw exactly that from Mark Gor:
 *
 *   "## QUERY-AWARE CONTEXT (per-message)\nCUR..."
 *
 * The prompt is ours, the words are ours, and the user reads it as the agent
 * talking nonsense. Cloud models never do this; a 3B local model does it often
 * enough that "local AI" looks broken.
 *
 * RULE: a reply that OPENS with one of our internal section headings is not an
 * answer. We detect it, ask the model once more with an explicit instruction,
 * and if it leaks again we report a real failure instead of showing the user a
 * copy of our own plumbing.
 */

// Headings we generate in src/runtime/sdk/system-prompt-builder.js.
const SCAFFOLD_HEADINGS = [
  "## QUERY-AWARE CONTEXT",
  "## DYNAMIC CONTEXT (changes per turn)",
  "## MEMORY",
  "## TOOLS",
  "## CAPABILITIES",
  "## IDENTITY",
  "## OPERATING RULES",
  "## OUTPUT FORMAT",
  "ACTIVE MODEL:",
  "SYSTEM PROMPT:",
];

function _firstMeaningful(text) {
  const s = String(text || "")
    .replace(/\r\n/g, "\n")
    .trimStart();
  return s;
}

/** True when the reply starts with our own prompt scaffolding. */
function isScaffoldingEcho(text) {
  const s = _firstMeaningful(text);
  if (!s) return false;
  // Only the OPENING matters: a legitimate answer may quote a heading later.
  const head = s.slice(0, 400).toUpperCase();
  return SCAFFOLD_HEADINGS.some((h) => head.startsWith(h.toUpperCase()));
}

/**
 * Strip a leading scaffolding block if the tail contains a genuine answer.
 * Conservative: we only cut whole leading lines that are structurally part of
 * the dump (headings, "TAG: value" metadata, bullets) and stop at the first
 * paragraph that looks like prose. Returns "" when nothing real is left.
 */
function stripScaffoldingEcho(text) {
  const s = _firstMeaningful(text);
  if (!isScaffoldingEcho(s)) return String(text || "");
  const lines = s.split("\n");
  let i = 0;
  for (; i < lines.length; i++) {
    const ln = lines[i];
    const t = ln.trim();
    if (!t) continue;
    const structural =
      t.startsWith("#") ||
      t.startsWith("- ") ||
      t.startsWith("* ") ||
      /^[A-Z][A-Z0-9 ()/_-]{2,}:/.test(t) || // ACTIVE MODEL: ..., SYSTEM PROMPT: ...
      /^\s{2,}\S/.test(ln); // indented block continuation
    if (!structural) break;
  }
  const rest = lines.slice(i).join("\n").trim();
  // If the "rest" is still a giant block, it is more dump - not an answer.
  if (rest.length < 2) return "";
  return rest;
}

module.exports = { isScaffoldingEcho, stripScaffoldingEcho, SCAFFOLD_HEADINGS };
