'use strict';
/**
 * audit-unref-member-pins.test.js
 *
 * Pins the fix for the collectReleaseSignals member-expression unref blind spot.
 *
 * VERIFIED FAILURE (before fix): `if (this._t.unref) this._t.unref();` produced
 * unrefed: [] — noteIdent only understood Identifier objects. Real casualties:
 * runtime/scheduler/health-family.js L29 + health-check-family.js L15 were
 * flagged as timer leaks even though both unref in the SAME file 11 lines later
 * (misdiagnosed at the time as a "cross-file false positive"; the release was
 * same-file, the audit was just blind to `this._healthInterval.unref()`).
 *
 * Contract pinned here:
 *   1. member-target unref  -> property name captured
 *   2. identifier unref     -> unchanged
 *   3. auditFile end-to-end -> member-unref'd interval yields ZERO findings
 *   4. auditFile end-to-end -> a genuinely never-released interval still flagged
 */

// [tickets-hugo 2026-11-11] Runner port: was `require('node:test')`, which vitest
// collects but finds NO suite inside -> the file counted as red in every sweep
// ("No test suite found") while all 5 assertions were green under `node --test`.
// `test` is a vitest global (globals:true) — same name, same call shape, so the
// port is this one line and every assertion stays byte-identical.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { auditFile, collectReleaseSignals } = require('../../../scripts/audit-interval-leaks.js');
const acorn = require('acorn');

const sig = (src) => collectReleaseSignals(acorn.parse(src, { ecmaVersion: 'latest' }));

test('member-target unref captures the property name (this._t.unref)', () => {
  const s = sig('class A { start() { this._t = setInterval(fn, 100); if (this._t.unref) this._t.unref(); } }');
  assert.ok(s.unrefed.has('_t'), `expected unrefed to contain _t, got [${[...s.unrefed]}]`);
});

test('guarded member unref on the bare handle (no if-wrapper) is also captured', () => {
  const s = sig('class A { start() { this._t = setInterval(fn, 100); this._t.unref(); } }');
  assert.ok(s.unrefed.has('_t'));
});

test('identifier unref behaviour unchanged (regression guard)', () => {
  const s = sig('let t; t = setInterval(fn, 100); if (t.unref) t.unref();');
  assert.ok(s.unrefed.has('t'));
});

test('auditFile: member-unref interval yields zero findings (health-family shape)', () => {
  const tmp = path.join(os.tmpdir(), `audit-pin-${process.pid}.js`);
  fs.writeFileSync(
    tmp,
    'class A {\n' +
      '  start() {\n' +
      '    this._healthInterval = setInterval(() => {}, 30000);\n' +
      '    if (this._healthInterval.unref) this._healthInterval.unref();\n' +
      '  }\n' +
      '}\n'
  );
  try {
    const r = auditFile(tmp, os.tmpdir());
    assert.equal(r.findings.length, 0, JSON.stringify(r.findings));
  } finally {
    fs.unlinkSync(tmp);
  }
});

test('auditFile: genuinely never-released member interval is still flagged (no over-correction)', () => {
  const tmp = path.join(os.tmpdir(), `audit-pin-neg-${process.pid}.js`);
  fs.writeFileSync(
    tmp,
    'class A {\n' +
      '  start() {\n' +
      '    this._leaky = setInterval(() => {}, 30000);\n' +
      '  }\n' +
      '}\n'
  );
  try {
    const r = auditFile(tmp, os.tmpdir());
    assert.equal(r.findings.length, 1);
    assert.equal(r.findings[0].kind, 'never-released');
    assert.ok(r.findings[0].detail.includes('_leaky'));
  } finally {
    fs.unlinkSync(tmp);
  }
});
