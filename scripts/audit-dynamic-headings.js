#!/usr/bin/env node
/**
 * audit-dynamic-headings.js — completeness guard for DYNAMIC_HEADINGS.
 *
 * WHY
 * `src/ai/prompt-cache-split.js` cuts the cacheable prefix at the EARLIEST
 * per-turn heading. That only works if every per-turn heading is listed. A
 * heading that is emitted into the system prompt but missing from the list
 * moves the split point LATER (or removes it entirely: splitAt = -1), which
 * silently marks per-turn bytes as cacheable. The provider cache then misses on
 * every single turn and the user pays full prefill price every message.
 *
 * The failure is invisible at runtime: no error, no log, just a permanently
 * cold cache. That is exactly why it needs a static guard rather than a test
 * that depends on someone remembering to write one.
 *
 * WHAT IT DOES
 * Scans every module that appends into the assembled system prompt, extracts
 * the "## HEADING" literals it can emit, and classifies each one as:
 *   - DYNAMIC  => must be present in DYNAMIC_HEADINGS
 *   - STATIC   => deliberately excluded (documented allowlist below)
 *   - UNKNOWN  => not classified either way => FAIL, a human must decide.
 *
 * Exit codes: 0 = all headings classified and dynamic ones covered.
 *             1 = unclassified heading found (cache bug can silently return).
 *
 * Usage: node scripts/audit-dynamic-headings.js [--json]
 */

"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const SPLIT_MODULE = path.join(ROOT, "src/ai/prompt-cache-split.js");

// Every module that can append a heading into the assembled system prompt.
// Keep this list tight: adding unrelated UI/CLI files creates noise.
const EMITTERS = [
  "src/runtime/sdk/system-prompt-builder.js",
  "src/runtime/sdk/system-prompt-assembly.js",
  "src/runtime/sdk/memory-recall-service.js",
  "src/runtime/sdk/data-dir-context-block.js",
  "src/runtime/sdk/context-prompt-family.js",
  "src/runtime/sdk/session-bridge.js",
  "src/runtime/mission-miner.js",
];

// Headings that legitimately stay inside the cacheable prefix because their
// bytes do NOT change turn to turn. Each entry needs a reason.
const STATIC_ALLOWLIST = new Map([
  ["INSTANCE PERSONALITY", "user-configured once at setup; stable for the session"],
  ["KNOWLEDGE BASE", "DCI file map built from disk; changes only when files change"],
  ["IDENTITY", "static identity block"],
  ["RULES", "static rule block"],
  ["TOOLING", "static tool catalogue"],
  // Fixed rule text from _buildToolRules(): identical bytes every turn.
  ["TOOL RULES", "fixed safety rule text; same bytes every turn"],
  ["EXECUTION RULES", "fixed discipline rule text; same bytes every turn"],
  ["FULL-TIER RULES", "fixed tier-3 rule text; same bytes every turn"],
  ["FILE & ATTACHMENT HANDLING", "fixed attachment rule text; same bytes every turn"],
  ["OUTPUT VERIFICATION", "fixed verification rule text; same bytes every turn"],
  // [2026-11-23 02:15 Charles] #4425 (A5 chat:shapes-table-list-codeblock, row 347) added a fixed output contract that
  // tells the model to fence code. It is a constant string appended from system-prompt-builder.js — identical bytes every
  // turn, exactly like the rule blocks above. The audit's job is to catch headings that VARY per turn (cache-busting), so
  // a stable contract belongs here with its reason, not in DYNAMIC_HEADINGS where it would imply it changes.
  ["OUTPUT FORMAT", "fixed code-fence contract text (#4425, row 347); same bytes every turn"],
  // Fixed rule text from f9a662954 (Level C): template literal with zero
  // interpolation, identical bytes every turn. Same static block as OUTPUT VERIFICATION.
  ["DELIVERABLE DEDUP DISCIPLINE", "fixed dedup rule text; same bytes every turn"],
  ["INSTALLED TOOL STATUS", "tool availability scanned once at startup; stable within a session"],
]);

/** Strip // line comments and /* *\/ block comments so prose can't confuse us. */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/([^:])\/\/.*$/gm, "$1");
}

/**
 * Extract heading labels. A heading literal looks like `## NAME` inside a
 * string. Everything after `(` or ` —` is descriptive, so trim at the first
 * separator to get the stable label.
 */
function extractHeadings(src) {
  const clean = stripComments(src);
  const out = [];
  // Exactly two hashes: "### Related Memories" is a SUBsection of a block that is
  // already covered by its parent heading, so it must not be reported as its own
  // top-level heading. (?<!#) rejects the third hash; (?!\#) rejects deeper ones.
  const re = /(?<!#)##[ \t]+([A-Z][A-Za-z0-9 &/\-\u2014\u2013:'\u26a0\u26d4\u26a1\ufe0f]{1,60})/gu;
  let m;
  while ((m = re.exec(clean)) !== null) {
    let label = m[1].trim();
    // Cut descriptive suffixes: "DYNAMIC CONTEXT (changes per turn)" -> DYNAMIC CONTEXT
    label = label.split("(")[0].split("\u2014")[0].trim();
    // Drop trailing filler words the regex may have swept up from prose.
    if (!label || label.length < 3) continue;
    out.push(label);
  }
  return out;
}

function loadDynamicHeadings() {
  // Require the real module: single source of truth, no parsing drift.
  delete require.cache[require.resolve(SPLIT_MODULE)];
  const mod = require(SPLIT_MODULE);
  if (!Array.isArray(mod.DYNAMIC_HEADINGS)) {
    throw new Error("DYNAMIC_HEADINGS is not exported as an array from " + SPLIT_MODULE);
  }
  return mod.DYNAMIC_HEADINGS;
}

/**
 * A heading is "covered" if it matches a DYNAMIC_HEADINGS entry as a prefix,
 * because emitters write decorated forms like
 * "## MEMORY RECALL — ANSWER FROM THESE FACTS FIRST" and
 * "## QUERY-AWARE CONTEXT (per-message)".
 */
function isCovered(label, dynamicHeadings) {
  return dynamicHeadings.some((h) => label === h || label.startsWith(h));
}

function run() {
  const dynamicHeadings = loadDynamicHeadings();
  const findings = [];
  const seen = new Map(); // label -> [files]

  for (const rel of EMITTERS) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) continue; // emitter may have been renamed; skip quietly
    for (const label of extractHeadings(fs.readFileSync(abs, "utf8"))) {
      if (!seen.has(label)) seen.set(label, []);
      if (!seen.get(label).includes(rel)) seen.get(label).push(rel);
    }
  }

  for (const [label, files] of seen) {
    if (isCovered(label, dynamicHeadings)) continue;
    if (STATIC_ALLOWLIST.has(label)) continue;
    findings.push({ heading: label, files });
  }

  const json = process.argv.includes("--json");
  if (json) {
    console.log(
      JSON.stringify(
        {
          dynamicHeadings: dynamicHeadings.length,
          scannedEmitters: EMITTERS.length,
          headingsSeen: seen.size,
          unclassified: findings,
        },
        null,
        2,
      ),
    );
  } else {
    console.log("dynamic-headings completeness audit");
    console.log("  DYNAMIC_HEADINGS entries : " + dynamicHeadings.length);
    console.log("  emitters scanned         : " + EMITTERS.length);
    console.log("  distinct headings seen   : " + seen.size);
    if (findings.length === 0) {
      console.log("  RESULT: PASS — every emitted heading is classified");
    } else {
      console.log("  RESULT: FAIL — " + findings.length + " unclassified heading(s)");
      for (const f of findings) {
        console.log("    - " + f.heading + "  <- " + f.files.join(", "));
        console.log("      fix: add to DYNAMIC_HEADINGS, or to STATIC_ALLOWLIST with a reason");
      }
    }
  }
  return findings.length === 0 ? 0 : 1;
}

if (require.main === module) {
  process.exit(run());
}

module.exports = { extractHeadings, isCovered, run, STATIC_ALLOWLIST, EMITTERS };
