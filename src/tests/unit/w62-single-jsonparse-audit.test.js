/**
 * w62-single-jsonparse-audit.test.js — W62
 *
 * Root cause (found 2026-10-18 08:5x, pre-launch autonomous tick):
 * TWO AST audits existed in scripts/ for the SAME failure class:
 *   - scripts/audit-json-parse.cjs           (canonical: wired into
 *     json-parse-guard.test.js with a frozen ratchet BASELINE)
 *   - scripts/audit-unprotected-jsonparse.js (tracked, referenced by NOTHING,
 *     and measurably WRONG)
 *
 * The stray one reported 11 unprotected sites; the canonical reported 10.
 * The delta was src/chatroom/relay-ai-methods.js:906. Verified structurally
 * with espree + an ancestor walk: that call sits inside a TryStatement with a
 * handler spanning L822-990, and its enclosing arrow IIFE runs synchronously
 * within that try, so a throw there IS caught. Canonical classification is
 * correct; the stray audit emitted a phantom finding.
 *
 * Why this matters more than a duplicated script: a false positive trains the
 * next engineer to either "fix" a non-bug (regression risk) or ignore the tool
 * entirely (the real ratchet dies with it). So the duplicate is retired and
 * this test keeps it retired.
 *
 * Three independent pins:
 *   1. exactly ONE JSON.parse audit implementation exists in scripts/
 *   2. the surviving one is the canonical, ratchet-tested file
 *   3. the phantom site stays classified PROTECTED by the canonical audit
 */

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../../..');
const SCRIPTS = path.join(ROOT, 'scripts');

const CANONICAL = 'audit-json-parse.cjs';
// Any filename that audits the unprotected-JSON.parse class.
const AUDIT_FILENAME = /^audit[-_].*json[-_]?parse/i;

function jsonParseAudits() {
  return fs
    .readdirSync(SCRIPTS)
    .filter((f) => AUDIT_FILENAME.test(f))
    .sort();
}

function runCanonical() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require(path.join(SCRIPTS, CANONICAL));
  const log = console.log;
  console.log = () => {}; // main() prints a report; keep test output clean
  try {
    return mod.main();
  } finally {
    console.log = log;
  }
}

describe('W62 — exactly one JSON.parse audit (no phantom-finding duplicates)', () => {
  it('scripts/ contains exactly one unprotected-JSON.parse audit', () => {
    expect(
      jsonParseAudits(),
      'a second audit for the same failure class reappeared — two tools that ' +
        'disagree is worse than one: retire the duplicate instead of wiring both',
    ).toEqual([CANONICAL]);
  });

  it('the surviving audit is the canonical, ratchet-tested one', () => {
    // The ratchet only means something if the file it measures is the file
    // that runs. Pin the wiring from the other side.
    const guardSrc = fs.readFileSync(path.join(ROOT, 'src/tests/unit/json-parse-guard.test.js'), 'utf8');
    expect(guardSrc).toContain('scripts/audit-json-parse.cjs');
  });

  it('the old phantom site (relay-ai-methods.js:906) is classified PROTECTED', () => {
    const result = runCanonical();
    // The audit must actually have scanned the tree, or this pin is vacuous.
    expect(result.parsed).toBeGreaterThan(400);
    const phantom = result.sites.filter((s) => s.file.endsWith('chatroom/relay-ai-methods.js'));
    expect(
      phantom.map((s) => `${s.file}:${s.line}`),
      'relay-ai-methods.js:906 is inside try{L822-990} — a finding here is a ' +
        'regression in the audit classifier, not in production code',
    ).toEqual([]);
  });
});
