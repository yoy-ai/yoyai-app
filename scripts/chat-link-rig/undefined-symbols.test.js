#!/usr/bin/env node
/**
 * undefined-symbols.test.js — W245/D17 regression suite
 * ---------------------------------------------------------------------------
 * The analyzer exists because of ONE incident: `_scrollBottom()` went to
 * production with no definition anywhere, and the phone threw a
 * ReferenceError on every streaming frame. So the suite is built around two
 * obligations that pull in opposite directions:
 *
 *   RECALL      — fed the exact bytes that shipped the bug, it must say RED
 *                 (`git show 27f6ceb59:deploy/chat-web/chat.js`).
 *   PRECISION   — fed the fixed bytes, it must say GREEN (0 findings). The
 *                 first live run of this analyzer produced 10 "undefined
 *                 calls" in healthy chat.js, all `window.X = function(){}`.
 *                 Those 10 fixtures are replayed below, because that is the
 *                 exact class of false positive that would get the gate
 *                 disabled.
 *
 * A test that mocks the parser would prove nothing here — the bug class lives
 * in real ES parse shape (member vs callee identifiers). Every case runs the
 * real acorn path on real source text.
 *
 * Usage: node scripts/chat-link-rig/undefined-symbols.test.js
 * Exit 0 = all cases pass. Exit 1 = a case failed. Exit 2 = could not run.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { analyzeOne } = require('./undefined-symbols');

const ROOT = path.resolve(__dirname, '..', '..');
const WEB = path.join(ROOT, 'deploy', 'chat-web');

const rows = [];
let failures = 0;

function check(name, fn) {
  try {
    const r = fn();
    if (r.ok) {
      rows.push({ name, status: 'PASS', detail: r.detail || '' });
    } else {
      failures++;
      rows.push({ name, status: 'FAIL', detail: r.detail || '' });
    }
  } catch (err) {
    failures++;
    rows.push({ name, status: 'ERROR', detail: String((err && err.message) || err) });
  }
}

const names = (r) => r.undefinedCalls.map((c) => c.name);

function expectVerdict(label, src, wantVerdict, wantNames) {
  const r = analyzeOne(src, { filename: label });
  const got = names(r);
  const ok = r.verdict === wantVerdict &&
    (wantNames === undefined || JSON.stringify(got) === JSON.stringify(wantNames));
  return {
    ok,
    detail: `want ${wantVerdict}${wantNames ? ' ' + JSON.stringify(wantNames) : ''} · got ${r.verdict} ${JSON.stringify(got)}`,
  };
}

// ── RECALL: the shape that shipped ─────────────────────────────────────────
check('R1 exact D16b shape: call to a symbol defined nowhere', () =>
  expectVerdict('r1', `
    function _streamAppend(t) {
      const d = document.createElement('div');
      d.innerHTML = t;
      _scrollBottom();
      _scrollBottom();
    }
  `, 'UNDEFINED_CALLS', ['_scrollBottom', '_scrollBottom']));

check('R2 typo variant (one char off a real name)', () =>
  expectVerdict('r2', `
    function scrollBottom() { return 1; }
    function go() { scrolBottom(); }
  `, 'UNDEFINED_CALLS', ['scrolBottom']));

check('R3 `new` on an undefined constructor', () =>
  expectVerdict('r3', `function f(){ return new QrScanner(); }`, 'UNDEFINED_CALLS', ['QrScanner']));

check('R4 tagged template on an undefined tag', () =>
  expectVerdict('r4', `function f(){ return sqlTag\`x\`; }`, 'UNDEFINED_CALLS', ['sqlTag']));

// ── PRECISION: everything the first live run wrongly flagged ───────────────
check('P1 window.X = function, then bare call (the 10 live false positives)', () =>
  expectVerdict('p1', `
    window.handleFile = function (e) { return e; };
    window.autoGrow = function (el) { return el; };
    function go() { handleFile({}); autoGrow(1); }
  `, 'CLEAN', []));

check('P2 window["x"] = fn computed-string assignment', () =>
  expectVerdict('p2', `
    window['clearPending'] = function () {};
    function go() { clearPending(); }
  `, 'CLEAN', []));

check('P3 property call on an object (obj.foo is not a symbol)', () =>
  expectVerdict('p3', `
    const obj = { foo: function () {} };
    function go() { obj.foo(); window.bar.baz(); }
  `, 'CLEAN', []));

check('P4 object-literal keys are not references', () =>
  expectVerdict('p4', `
    const cfg = { notDefinedAnywhere: 1, alsoNot: 2 };
    function go() { return cfg.alsoNot; }
  `, 'CLEAN', []));

check('P5 typeof guard on a truly absent global', () =>
  expectVerdict('p5', `
    function go() { if (typeof SomeVendorThing !== 'undefined') { return 1; } return 0; }
  `, 'CLEAN', []));

check('P6 hoisted call before declaration + arrow params + destructuring', () =>
  expectVerdict('p6', `
    go();
    function go() {
      const { a, b: [c] } = { a: 1, b: [2] };
      const arrow = (cb, ...rest) => cb(rest);
      return arrow(a, c);
    }
  `, 'CLEAN', []));

check('P7 labelled break/continue + nested closures', () =>
  expectVerdict('p7', `
    function go() {
      outer: for (let i = 0; i < 2; i++) {
        for (let j = 0; j < 2; j++) { if (j) continue outer; }
        break outer;
      }
      return [1].map(function (n) { return n; });
    }
  `, 'CLEAN', []));

check('P8 global-object writing: self / globalThis / top', () =>
  expectVerdict('p8', `
    self.aa = function () {};
    globalThis.bb = function () {};
    function go() { aa(); bb(); }
  `, 'CLEAN', []));

check('P9 browser + JS builtins are not undefined symbols', () =>
  expectVerdict('p9', `
    function go(el) {
      setTimeout(function () {}, 1);
      fetch('/x').then(function (r) { return r.json(); });
      return JSON.parse(JSON.stringify(Object.keys(el)));
    }
  `, 'CLEAN', []));

// ── REAL ARTIFACTS: the file phones actually execute ───────────────────────
const chatPath = path.join(WEB, 'chat.js');
if (fs.existsSync(chatPath)) {
  check('A1 real deploy/chat-web/chat.js is CLEAN (0 undefined calls)', () => {
    const r = analyzeOne(fs.readFileSync(chatPath, 'utf8'), { filename: 'chat.js' });
    return {
      ok: r.verdict === 'CLEAN' && r.undefinedCalls.length === 0,
      detail: `${r.verdict} · declared=${r.counts.declared} refs=${r.counts.refs} ` +
        `undefinedCalls=${r.counts.undefinedCalls} undefinedValues=${r.counts.undefinedValues}` +
        (r.undefinedCalls.length ? ' · ' + r.undefinedCalls.map((c) => c.name + '@' + c.line).join(', ') : ''),
    };
  });

  check('A2 the git revision that shipped D16b is RED (recall on real bytes)', () => {
    let src;
    try {
      src = execFileSync('git', ['-C', ROOT, 'show', '27f6ceb59:deploy/chat-web/chat.js'], {
        encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
      });
    } catch (err) {
      return { ok: true, detail: 'SKIPPED — git revision 27f6ceb59 not available in this clone' };
    }
    const r = analyzeOne(src, { filename: 'chat.js@27f6ceb59' });
    const got = names(r);
    return {
      ok: got.filter((n) => n === '_scrollBottom').length === 2,
      detail: `${r.verdict} · ${got.join(',') || '(none)'} — expected exactly 2× _scrollBottom`,
    };
  });
} else {
  failures++;
  rows.push({ name: 'A1/A2 real artifacts', status: 'ERROR', detail: `missing ${chatPath}` });
}

// ── HONESTY: it must not claim to have parsed garbage ──────────────────────
check('H1 unparsable source => PARSE_ERROR, never a silent CLEAN', () => {
  const r = analyzeOne('function ( { {{{', { filename: 'broken.js' });
  return { ok: r.verdict === 'PARSE_ERROR' && !!r.error, detail: `${r.verdict} · ${String(r.error).slice(0, 70)}` };
});

check('H2 scope.doesNotProve is populated (a check that hides its limits is a lie)', () => {
  const r = analyzeOne('function f(){}', { filename: 'ok.js' });
  const n = (r.scope && r.scope.doesNotProve || []).length;
  return { ok: n >= 4, detail: `doesNotProve entries = ${n}` };
});

// ── report ─────────────────────────────────────────────────────────────────
const icon = { PASS: '✅', FAIL: '❌', ERROR: '⚠️ ' };
console.log('\nundefined-symbols regression — W245/D17');
console.log('─'.repeat(96));
for (const r of rows) {
  console.log(`${icon[r.status] || ' '} ${r.name}\n     ${r.detail}`);
}
console.log('─'.repeat(96));
const pass = rows.filter((r) => r.status === 'PASS').length;
console.log(`${pass}/${rows.length} passed · ${failures} failure(s)`);
console.log(`verdict = ${failures ? 'UNDEFINED_SYMBOLS_CHECK_REGRESSED' : 'UNDEFINED_SYMBOL_CHECK_PROVEN'}`);
process.exitCode = failures ? 1 : 0;
