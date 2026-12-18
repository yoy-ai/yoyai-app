'use strict';
/**
 * relay-init-approval-release-pins.test.js
 *
 * Pins the W1109-A4 timer/listener release fix (2026-11-09) in
 * src/chatroom/relay-init-wiring.js — the relay-path HITL approval gate:
 *
 *   Before: the 60s auto-reject setTimeout handle was dropped (kept pinning
 *   the event loop after the user answered) and whenever the timeout won,
 *   the ipcMain.once listener was stranded forever (one dead listener
 *   accumulated per unanswered request).
 *
 *   After (same settle-once pattern as W1109-A3 init-subsystems approval
 *   gates): _settled flag + clearTimeout on user answer + removeListener
 *   on timeout win.
 *
 * Contract pinned here:
 *   1. literal pin — the cleanup pair exists exactly once
 *      (clearTimeout in response path, removeListener in timeout path,
 *      settle-once guard).
 *   2. census pin — auditFile(relay-init-wiring.js) reports ZERO timer-leak
 *      findings; a reintroduced dropped timer turns this red.
 *   3. behaviour pin — user answer: clearTimeout fires, resolves granted,
 *      session trust recorded, NO removeListener (once already consumed).
 *   4. behaviour pin — timeout wins: removeListener fires with the exact
 *      registered handler, resolves false; late answer is a no-op (no
 *      double-settle, no trust side-effect).
 *
 * Style follows init-subsystems-timer-release-pins.test.js (W1109-A3),
 * deliberately NOT byte-pinning the factory band (C485 owns its geometry).
 */

// [W1110 harness] vitest cannot collect node:test suites — this file is
// node:test-format, so it was counted as a FAILED file ("No test suite found")
// in every `vitest run` and its pins never executed in the standard suite.
// Switched to vitest globals (vitest.config.js globals:true supplies `test`).
// Verified: `npx vitest run <this file>` now executes every case.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PART = path.resolve(__dirname, '../../chatroom/relay-init-wiring.js');
const src = fs.readFileSync(PART, 'utf8');

// --- extract the `return new Promise((resolve) => { ... });` block of the
// relay approval gate by brace matching (anchor: tool-approval-request send) ---
function extractApprovalPromise(source) {
  const anchor = source.indexOf('"tool-approval-request"');
  assert.ok(anchor >= 0, 'approval gate not found in relay-init-wiring.js');
  const start = source.lastIndexOf('return new Promise((resolve) => {', anchor);
  assert.ok(start >= 0, 'approval Promise block not found');
  const open = source.indexOf('{', start + 'return new Promise((resolve) =>'.length);
  let depth = 0;
  for (let j = open; j < source.length; j++) {
    if (source[j] === '{') depth++;
    else if (source[j] === '}') {
      depth--;
      if (depth === 0) {
        // consume the trailing `);` of the return statement
        let end = j + 1;
        while (end < source.length && source[end] !== ';') end++;
        return source.slice(start, end + 1);
      }
    }
  }
  throw new Error('unbalanced braces extracting approval promise');
}

test('A4-1 literal: relay approval gate cleans up timer + listener (settle-once)', () => {
  const clearCount = (src.match(/clearTimeout\(_timeout\);/g) || []).length;
  assert.equal(clearCount, 1, 'expected 1 response-path clearTimeout cleanup');
  const removeCount = (src.match(/ipcMain\.removeListener\(_chan, _onResponse\);/g) || []).length;
  assert.equal(removeCount, 1, 'expected 1 timeout-path removeListener cleanup');
  const settledCount = (src.match(/let _settled = false;/g) || []).length;
  assert.equal(settledCount, 1, 'expected 1 settle-once guard');
});

test('A4-2 census: auditFile(relay-init-wiring.js) reports ZERO timer-leak findings', () => {
  const { auditFile } = require(path.resolve(__dirname, '../../../scripts/audit-interval-leaks.js'));
  const r = auditFile(PART, path.resolve(__dirname, '../..'));
  assert.ok(!r.parseError, `parse error: ${r.parseError}`);
  assert.equal((r.findings || []).length, 0, 'relay-init-wiring.js must stay timer-leak-free');
});

// --- behaviour pins: run the real gate source in a sandboxed Function ---
function runApprovalGate() {
  const gateSrc = extractApprovalPromise(src);
  const listeners = new Map();
  const calls = { clearTimeout: [], removeListener: [], send: [], trust: [] };
  let timeoutHandle = null;

  const win = {
    isDestroyed: () => false,
    webContents: { send: (...a) => calls.send.push(a) },
  };
  const fakeThis = {
    _relaySessionTrustedTools: { add: (t) => calls.trust.push(t) },
  };
  const requireMock = (name) => {
    assert.equal(name, 'electron', 'gate must only require electron here');
    return {
      ipcMain: {
        once: (chan, fn) => listeners.set(chan, fn),
        removeListener: (chan, fn) => calls.removeListener.push([chan, fn]),
      },
    };
  };
  const setTimeoutMock = (fn, ms) => {
    timeoutHandle = { fn, ms };
    return timeoutHandle;
  };
  const clearTimeoutMock = (h) => calls.clearTimeout.push(h);

  // The gate body uses `this._relaySessionTrustedTools` (factory `this`) —
  // new Function + .call(fakeThis) preserves that binding.
  const fn = new Function(
    'win', 'toolName', 'args', 'require', 'setTimeout', 'clearTimeout',
    gateSrc,
  );
  const promise = fn.call(fakeThis, win, 'shell_exec', {}, requireMock, setTimeoutMock, clearTimeoutMock);
  return { promise, listeners, calls, getTimeout: () => timeoutHandle };
}

test('A4-3 behaviour: user answers → clearTimeout fires, resolves true, session trust recorded', async () => {
  const { promise, listeners, calls, getTimeout } = runApprovalGate();
  assert.ok(getTimeout(), 'timeout must be armed');
  assert.equal(getTimeout().ms, 60000, '60s auto-reject window');
  assert.equal(calls.send.length, 1, 'approval UI shown exactly once');
  assert.equal(calls.send[0][0], 'tool-approval-request');

  const chan = [...listeners.keys()][0];
  assert.ok(chan.startsWith('tool-approval-response-approval_relay_'), `unexpected channel ${chan}`);
  listeners.get(chan)(null, { approved: true, remember: 'session' });

  const granted = await promise;
  assert.equal(granted, true, 'approved answer resolves true');
  assert.equal(calls.clearTimeout.length, 1, 'clearTimeout fired on user answer');
  assert.deepEqual(calls.trust, ['shell_exec'], 'session trust recorded for tool');
  assert.equal(calls.removeListener.length, 0, 'no removeListener needed — once already consumed');
});

test('A4-4 behaviour: timeout wins → removeListener with exact handler, resolves false, late answer no-op', async () => {
  const { promise, listeners, calls, getTimeout } = runApprovalGate();
  assert.ok(getTimeout(), 'timeout must be armed');

  getTimeout().fn(); // 60s elapsed, no answer
  const granted = await promise;
  assert.equal(granted, false, 'timeout auto-rejects');

  const chan = [...listeners.keys()][0];
  assert.equal(calls.removeListener.length, 1, 'timeout path removed the stranded listener');
  assert.equal(calls.removeListener[0][0], chan, 'removed from the exact channel');
  assert.strictEqual(calls.removeListener[0][1], listeners.get(chan), 'removed the exact registered handler');

  // late answer after settle: must NOT double-settle or record trust
  listeners.get(chan)(null, { approved: true, remember: 'session' });
  assert.deepEqual(calls.trust, [], 'late answer after timeout records no trust');
  assert.equal(calls.clearTimeout.length, 0, 'no clearTimeout on timeout path (timer already fired)');
});
