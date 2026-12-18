/**
 * W1110-A57 pin tests — src/ipc/account-system.js silent-catch sweep
 * Lane: fix/account-system-silent-catch-w1110 (eric-0817)
 *
 * Locks the 4 sentinel comments added by this lane against neutering:
 *   A57-1  sentinel anti-neutering — every one of the 4 catch blocks must
 *          still carry a sentinel phrase from the auditor's vocabulary
 *   A57-2  census-zero — running the SAME auditor logic against this file
 *          must report 0 findings (comment-only fix, zero behaviour change)
 *   A57-3  syntax floor — file must stay parseable (acorn)
 */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert");

const FILE = path.join(__dirname, "..", "..", "ipc", "account-system.js");
const SRC = fs.readFileSync(FILE, "utf8");

// The exact sentinel phrases this lane added (one per fixed catch site).
const SENTINELS = [
  "optional: screen dims unavailable — telemetry proceeds with screen: null",
  "expected: temporal dead zone / not yet created — the fallback window scan below handles it",
  "expected: headless / no live windows — no nudge targets, banner simply skipped",
  "best-effort: staged code already persists on disk — applied-on-next-launch is the designed fallback",
];

test("A57-1: all 4 sentinel comments present (anti-neutering)", () => {
  for (const s of SENTINELS) {
    assert.ok(SRC.includes(s), `missing sentinel: ${s}`);
  }
});

test("A57-2: census-zero — auditor reports no findings for account-system.js", () => {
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

test("A57-3: syntax floor — file stays parseable", () => {
  const acorn = require("acorn");
  acorn.parse(SRC, { ecmaVersion: "latest" });
  assert.ok(SRC.length > 10000, "file suspiciously small — wrong file?");
});
