/**
 * W1110-A58 pin tests — src/chatroom/relay-utils.js silent-catch sweep
 * Lane: fix/relay-utils-silent-catch-w1110 (eric-0821)
 *
 * Locks the 4 sentinel comments added by this lane against neutering:
 *   A58-1  sentinel anti-neutering — every one of the 4 catch sites must
 *          still carry a sentinel phrase from the auditor's vocabulary
 *   A58-2  census-zero — running the SAME auditor logic against this file
 *          must report 0 findings (comment-only fix, zero behaviour change)
 *   A58-3  syntax floor — file must stay parseable (acorn)
 */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
// Runner: vitest (globals:true supplies `test`). Converted 2026-11-11 from
// node:test: the file was green under `node --test` (3/3) but vitest could not
// collect it -> "No test suite found" made it a permanent red file in `npm test`.
// Assertions are unchanged: node:assert works identically inside vitest.
const assert = require("node:assert");

const FILE = path.join(__dirname, "..", "..", "chatroom", "relay-utils.js");
const SRC = fs.readFileSync(FILE, "utf8");

// The exact sentinel phrases this lane added (one per fixed catch site).
const SENTINELS = [
  "best-effort: fflate parse failed — shell unzip fallback below is the designed recovery path (W1110-A58)",
  "best-effort: both fflate and shell listing failed — degrade to a user-visible message on the rich card (W1110-A58)",
  "cleanup: best-effort temp-file unlink — already-gone is fine (W1110-A58)",
  "expected: ODF extraction unavailable/failed — falling through to the generic binary handler below is the designed path (W1110-A58)",
];

test("A58-1: all 4 sentinel comments present (anti-neutering)", () => {
  for (const s of SENTINELS) {
    assert.ok(SRC.includes(s), `missing sentinel: ${s}`);
  }
});

test("A58-2: census-zero — auditor reports no findings for relay-utils.js", () => {
  // Mirror of scripts/audit-silent-catch.cjs classification: a CatchClause
  // whose body is EMPTY (or comment-only) and whose inner comments do NOT
  // match the sentinel regex is a finding. This file must have zero.
  const acorn = require("acorn");
  const comments = [];
  const ast = acorn.parse(SRC, {
    ecmaVersion: "latest",
    locations: true,
    ranges: true,
    onComment: comments,
  });
  const SENTINEL_RE =
    /rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore/i;
  const findings = [];
  (function walk(node) {
    if (!node || typeof node.type !== "string") return;
    if (node.type === "CatchClause") {
      const body = node.body ? node.body.body : [];
      const start = node.range ? node.range[0] : 0;
      const end = node.range ? node.range[1] : 0;
      const inner = comments.filter((c) => c.range[0] >= start && c.range[1] <= end);
      const hasSentinel = inner.some((c) => SENTINEL_RE.test(c.text ?? c.value));
      // relay-utils fix is comment-only: catch bodies stay EMPTY in the AST,
      // so the ONLY thing standing between this file and a census finding is
      // the sentinel comment. Assert exactly that.
      if (body.length === 0 && !hasSentinel) {
        findings.push(node.loc.start.line);
      }
    }
    for (const k of Object.keys(node)) {
      if (k === "range" || k === "loc") continue;
      const v = node[k];
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v.type === "string") walk(v);
    }
  })(ast);
  assert.deepStrictEqual(findings, [], `unexpected unannotated empty catches at lines: ${findings.join(", ")}`);
});

test("A58-3: syntax floor — file stays parseable", () => {
  const acorn = require("acorn");
  acorn.parse(SRC, { ecmaVersion: "latest" });
  // re-pinned 2026-11-17 (debt beat): file shrank 19314→7735 bytes after the
  // per-format extractor split — zip/ODT branches and all 4 sentinels remain HERE.
  assert.ok(SRC.length > 7000, "file suspiciously small — wrong file?");
});
