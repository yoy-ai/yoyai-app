'use strict';
/**
 * milestone-reentry-guard-pins.test.js
 *
 * Pins the showMilestone() re-entry guard (W1109-A1, 2026-11-09) in
 * connect-details.js. Before the guard, a second showMilestone() call while
 * a countdown still ran overwrote _milestoneInterval — leaking the old
 * setInterval AND letting the stale timer's zero-tick cancelMilestone()
 * kill the NEW milestone early.
 *
 * Contract pinned here:
 *   1. literal pin — the guard line exists in connect-details.js BEFORE the
 *      re-arming setInterval (order matters: clear-then-arm).
 *   2. behaviour pin — re-entry actually clears the OLD handle via
 *      clearInterval, before arming the new one.
 *   3. regression pin — first entry (no prior timer) performs ZERO
 *      clearInterval calls (the guard is conditional, not unconditional).
 *
 * Style follows audit-unref-member-pins.test.js (node:test + sandbox),
 * deliberately NOT byte-pinning so future sanctioned amendments to
 * connect-details.js do not force a re-base of THIS file.
 */

// [W1110 harness] vitest cannot collect node:test suites — this file is
// node:test-format, so it was counted as a FAILED file ("No test suite found")
// in every `vitest run` and its pins never executed in the standard suite.
// Switched to vitest globals (vitest.config.js globals:true supplies `test`).
// Verified: `npx vitest run <this file>` now executes every case.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const PART = path.resolve(__dirname, '../../renderer/js/connect-details.js');
const src = fs.readFileSync(PART, 'utf8');

// --- extract `function showMilestone(config) { ... }` by brace matching ---
function extractFn(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} not found in connect-details.js`);
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced braces extracting ${name}`);
}

function makeSandbox() {
  const events = []; // ordered trail: ['arm 1','clear 1','arm 2',...]
  let nextId = 0;
  const el = () => ({
    style: {},
    textContent: '',
    innerHTML: '',
    disabled: false,
  });
  const sandbox = {
    document: { getElementById: () => el() },
    setInterval: (fn, ms) => {
      const id = ++nextId;
      events.push(`arm ${id}`);
      return id;
    },
    clearInterval: (id) => events.push(`clear ${id}`),
    cancelMilestone: () => events.push('cancelMilestone'),
    Promise,
  };
  // window === sandbox global: bare `_milestoneInterval = ...` (non-strict,
  // implicit global) and `window._milestoneInterval` read/write must hit the
  // SAME slot, exactly like the renderer's real global lexical scope.
  sandbox.window = sandbox;
  const ctx = vm.createContext(sandbox);
  const fnSrc = extractFn(src, 'showMilestone');
  // A top-level function DECLARATION creates a global binding; wrapping in
  // `(fnSrc)` would make it an expression whose name never leaves its scope.
  vm.runInContext(fnSrc + '\nglobalThis.__sm = showMilestone;', ctx);
  return { ctx, events, call: (cfg) => vm.runInContext('globalThis.__sm(' + JSON.stringify(cfg || {}) + ')', ctx) };
}

test('literal pin: guard clears the old handle BEFORE re-arming setInterval', () => {
  const guardIdx = src.indexOf('if (window._milestoneInterval) clearInterval(window._milestoneInterval);');
  const armIdx = src.indexOf('_milestoneInterval = setInterval(');
  assert.ok(guardIdx >= 0, 're-entry guard line is missing from connect-details.js');
  assert.ok(armIdx > guardIdx, 'guard must precede the re-arming setInterval');
});

test('behaviour pin: re-entry clears the OLD handle before arming the new one', () => {
  const { events, call } = makeSandbox();
  call({ type: 'send' });
  call({ type: 'buy' });
  assert.ok(
    events.includes('clear 1'),
    `old handle must be cleared on re-entry, events: ${JSON.stringify(events)}`
  );
  assert.ok(
    events.indexOf('clear 1') < events.indexOf('arm 2'),
    `clear(1) must happen BEFORE arm(2) — clear-then-arm order, events: ${JSON.stringify(events)}`
  );
});

test('regression pin: first entry performs ZERO clearInterval calls', () => {
  const { events, call } = makeSandbox();
  call({ type: 'send' });
  assert.deepEqual(
    events.filter((e) => e.startsWith('clear')),
    [],
    'guard is conditional — must not clear when no timer is armed'
  );
  assert.ok(events.includes('arm 1'), 'first timer must still be armed');
});
