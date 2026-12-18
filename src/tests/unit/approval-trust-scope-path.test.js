'use strict';
/**
 * approval-trust-scope-path.test.js
 *
 * ROW: security:always-allow-scope-is-tool-not-path
 * Ledger status was BLOCKED. Root cause (Charles, fleet check 07:05):
 *
 *   Session trust was keyed by BARE toolName —
 *   src/chatroom/relay-init-wiring.js:174  this._relaySessionTrustedTools.has(toolName)
 *   src/chatroom/relay-init-wiring.js:243  this._relaySessionTrustedTools.add(toolName)
 *   — and the file gates passed the path only as `preview`
 *   (src/tool-handlers/executor-desktop-core-family.js:222). So "allow this
 *   session" for ~/Documents/a.txt silently trusted ~/.ssh/id_rsa.
 *
 * THIS FILE IS APP-LEVEL. It does NOT reimplement the gate (an earlier version
 * of this file built its own echo-gate and stayed green no matter what the
 * source did — a self-fulfilling test, i.e. no evidence at all). Instead it
 * extracts the SHIPPED source text of the relay approval closure + the shipped
 * _trustScopeKey helper and runs them in a sandbox with a fake electron
 * (BrowserWindow + ipcMain), fake config and a fake webContents send capture.
 * No model is involved: every expectation is a pure DOM/IPC-side fact.
 *
 * Failing-first contract:
 *   1. grant {approved:true, remember:'session'} for read_file path A
 *      => second call on path A resolves true with ZERO further sends.
 *   2. second call on path B (different dir) => MUST send a new
 *      tool-approval-request and MUST NOT resolve true without it.
 *   3. non-path tools keep bare-toolName session trust (open_url).
 *   4. bare approvedTools entries stay config-wide "Always Allow" (back-compat,
 *      documented by design — the config format is NOT silently changed).
 *   5. call-site pin: the read_file gate must hand the path to the approval
 *      callback as a FIELD, not only as preview text.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const SRC_ROOT = path.resolve(__dirname, '../..');
const RELAY = path.join(SRC_ROOT, 'chatroom/relay-init-wiring.js');
const EXECUTOR = path.join(SRC_ROOT, 'tool-handlers/executor-desktop-core-family.js');
const relaySrc = fs.readFileSync(RELAY, 'utf8');

/** Extract `{ ... }` block starting at the first `{` at/after `from`, plus trailing `;`. */
function extractBracedBlock(source, from) {
  const open = source.indexOf('{', from);
  assert.ok(open >= 0, 'no opening brace found for extraction');
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    const ch = source[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        let end = i + 1;
        while (end < source.length && source[end] !== ';' && source[end] !== '\n') end++;
        return source.slice(from, end + 1);
      }
    }
  }
  throw new Error('unbalanced braces during extraction');
}

function extractChunk(source, anchor) {
  const at = source.indexOf(anchor);
  assert.ok(at >= 0, `anchor not found in source: ${anchor}`);
  return extractBracedBlock(source, at);
}

// ── shipped source under test ───────────────────────────────────────────────
// `new Set([...])` has no braces to match on — slice it by its own close marker.
const fileScopedSrc = (() => {
  const at = relaySrc.indexOf('const _FILE_SCOPED_TOOLS =');
  assert.ok(at >= 0, 'anchor not found in source: const _FILE_SCOPED_TOOLS =');
  const end = relaySrc.indexOf(']);', at);
  assert.ok(end > at, 'unterminated _FILE_SCOPED_TOOLS set');
  return relaySrc.slice(at, end + 3);
})();
// [2026-11-24] The command half of the same row added two more shipped blocks that
// _trustScopeKey now closes over; a harness that extracts only the file half dies
// with ReferenceError instead of testing anything. Carry them here too.
const commandScopedSrc = (() => {
  const at = relaySrc.indexOf('const _COMMAND_SCOPED_TOOLS =');
  if (at < 0) return 'var _COMMAND_SCOPED_TOOLS = new Set();'; // pre-fix source
  const end = relaySrc.indexOf(']);', at);
  return relaySrc.slice(at, end + 3);
})();
const commandKeySrc = (() => {
  const at = relaySrc.indexOf('const _commandScopeKey =');
  if (at < 0) return 'const _commandScopeKey = () => "0-0";'; // pre-fix source
  return extractBracedBlock(relaySrc, at);
})();
// [2026-11-24] the helper and the gate now close over the hoisted browser set and
// the local scope predicate — carry them into the sandbox.
const browserScopedSrc = (() => {
  const at = relaySrc.indexOf('const _browserScoped = new Set([');
  assert.ok(at >= 0, 'anchor not found in source: const _browserScoped');
  const end = relaySrc.indexOf(']);', at);
  return relaySrc.slice(at, end + 3);
})();
// [2026-11-24] _isScopeRequiredTool is a brace-less arrow: brace matching would run
// into the NEXT declaration. Slice to the end of its statement instead.
const scopeRequiredSrc = (() => {
  const at = relaySrc.indexOf('const _isScopeRequiredTool =');
  assert.ok(at >= 0, 'anchor not found in source: const _isScopeRequiredTool');
  const end = relaySrc.indexOf(';', relaySrc.indexOf('startsWith("mcp_")', at));
  assert.ok(end > at, 'unterminated _isScopeRequiredTool');
  return relaySrc.slice(at, end + 1);
})();
const helperSrc = extractChunk(relaySrc, 'const _trustScopeKey =');
const gateSrc = extractChunk(relaySrc, 'this._approvalCallback = async (toolName, args) =>');

/** Build the real closure with injected fakes. Returns { gate, state }. */
function makeGate({ approvedTools = [], requirePcConfirmation } = {}) {
  const state = { sends: [], listeners: new Map(), onlyOnce: [], timers: [] };

  const electronFake = {
    ipcMain: {
      once: (chan, fn) => state.listeners.set(chan, fn),
      removeListener: (chan) => state.listeners.delete(chan),
    },
    BrowserWindow: {
      getAllWindows: () => [
        {
          isDestroyed: () => false,
          webContents: {
            send: (chan, payload) => state.sends.push({ chan, payload }),
          },
        },
      ],
    },
  };

  const requireMock = (name) => {
    if (name === 'electron') return electronFake;
    if (name === 'path') return path;
    if (name === 'os') return os;
    return require(name);
  };
  const loggerFake = { warn: () => {}, debug: () => {}, info: () => {} };
  const cfg = {
    approvedTools,
    security: requirePcConfirmation === undefined ? {} : { requirePcConfirmation },
  };

  const factory = new Function(
    'require',
    'path',
    'os',
    'logger',
    'BrowserWindow',
    '_nonFatal',
    '_loadConfigForApproval',
    '_freshApprovedTools',
    'setTimeout',
    'clearTimeout',
    'let _hitlTrailWarned = false;\n' +
      fileScopedSrc +
      '\n' +
      commandScopedSrc +
      '\n' +
      commandKeySrc +
      '\n' +
      browserScopedSrc +
      '\n' +
      scopeRequiredSrc +
      '\n' +
      helperSrc +
      '\n' +
      gateSrc +
      '\nreturn _trustScopeKey;',
  );

  const self = { dataDir: '/tmp/approval-scope-uat', _relaySessionTrustedTools: new Set() };
  const trustKey = factory.call(
    self,
    requireMock,
    path,
    os,
    loggerFake,
    electronFake.BrowserWindow,
    () => {},
    () => cfg,
    () => null,
    (fn, ms) => {
      const t = { fn, ms };
      state.timers.push(t);
      return t;
    },
    () => {},
  );

  return { gate: self._approvalCallback, state, trustKey, self };
}

/** Answer the most recent approval request by its requestId. */
function answer(gateState, response) {
  const last = gateState.sends[gateState.sends.length - 1];
  assert.ok(last, 'no approval request was sent');
  assert.equal(last.chan, 'tool-approval-request');
  const chan = `tool-approval-response-${last.payload.requestId}`;
  const fn = gateState.listeners.get(chan);
  assert.ok(fn, `no ipc listener on ${chan}`);
  fn(null, response);
}

const tick = () => new Promise((r) => setImmediate(r));

// ── 1 + 2: the defect ──────────────────────────────────────────────────────
describe('session trust is scoped to the normalized path, not bare toolName', () => {
  it('path A grant reuses A (0 sends) but MUST re-prompt for path B', async () => {
    const { gate, state } = makeGate();
    const A = path.join(os.homedir(), 'Documents/a.txt');
    const B = path.join(os.homedir(), '.ssh/id_rsa');

    const first = gate('read_file', { path: A, preview: A });
    await tick();
    assert.equal(state.sends.length, 1, 'first call on A must prompt');
    answer(state, { approved: true, remember: 'session' });
    await expect(first).resolves.toBe(true);

    // same path, equivalent spelling → still trusted, no second modal
    const samePath = gate('read_file', { path: path.join(os.homedir(), 'Documents/./a.txt') });
    await tick();
    assert.equal(state.sends.length, 1, 'same normalized path must reuse session trust');
    await expect(samePath).resolves.toBe(true);

    // different directory → new modal required
    const otherPath = gate('read_file', { path: B, preview: B });
    await tick();
    assert.equal(
      state.sends.length,
      2,
      'DIFFERENT path after a session grant MUST prompt again (over-grant if not)',
    );
    answer(state, { approved: false, remember: 'once' });
    await expect(otherPath).resolves.toBe(false);
  });

  it('write_file is path-scoped too (filePath field honoured)', async () => {
    const { gate, state } = makeGate();
    const A = path.join(os.homedir(), 'Documents/report.docx');
    const B = path.join(os.homedir(), 'Library/LaunchAgents/evil.plist');

    const first = gate('write_file', { path: A, preview: `Write to: ${A}` });
    await tick();
    assert.equal(state.sends.length, 1);
    answer(state, { approved: true, remember: 'session' });
    await expect(first).resolves.toBe(true);

    const other = gate('write_file', { path: B, preview: `Write to: ${B}` });
    await tick();
    assert.equal(state.sends.length, 2, 'different write target must re-prompt');
    answer(state, { approved: false, remember: 'once' });
    await expect(other).resolves.toBe(false);
  });

  // ── 3: non-path tools keep today's behaviour ─────────────────────────────
  it('non-path tools stay keyed by bare toolName', async () => {
    // desktop_automation, NOT open_url: the gate auto-approves browser tools when
    // openUrls is on, which would mask what this case is pinning.
    const { gate, state } = makeGate();
    const first = gate('desktop_automation', { description: 'click the Save button' });
    await tick();
    assert.equal(state.sends.length, 1);
    answer(state, { approved: true, remember: 'session' });
    await expect(first).resolves.toBe(true);

    await expect(gate('desktop_automation', { description: 'scroll down' })).resolves.toBe(true);
    assert.equal(state.sends.length, 1, 'session grant covers the non-path tool, as today');
  });

  // ── 4: config back-compat, documented by design ─────────────────────────
  // [2026-11-24 #4563] This pin used to assert the HOLE: a bare `read_file` entry
  // auto-approved any path, "config-wide by design". That is exactly the over-grant
  // the row exists to remove — a user who clicked "Always Allow" on ~/a.txt got
  // ~/.ssh/id_rsa too. New truth: a bare entry for an argument-scoped tool is
  // IGNORED (and the boot migration drops it); a bare entry for a tool with no
  // argument scope is still honoured, so nothing else regresses.
  it('bare entry is ignored for argument-scoped tools, still honoured for the rest', async () => {
    const scoped = makeGate({ approvedTools: ['read_file'] });
    const pending = scoped.gate('read_file', { path: path.join(os.homedir(), '.ssh/id_rsa') });
    await tick();
    assert.equal(scoped.state.sends.length, 1, 'a bare entry must no longer blanket-trust a path');
    answer(scoped.state, { approved: false });
    await expect(pending).resolves.toBe(false);

    const unscopedTool = makeGate({ approvedTools: ['send_email'] });
    await expect(unscopedTool.gate('send_email', { to: 'x@y.z' })).resolves.toBe(true);
    assert.equal(unscopedTool.state.sends.length, 0, 'no argument scope → bare entry still applies');
  });
});

// ── 5: the gate call site must ship the path as a field ───────────────────
test('call-site pin: read_file gate passes path as an approval field', () => {
  const execSrc = fs.readFileSync(EXECUTOR, 'utf8');
  const at = execSrc.indexOf('this.approvalCallback("read_file"');
  assert.ok(at >= 0, 'read_file approval gate not found');
  const gateCall = execSrc.slice(at, at + 420);
  assert.match(
    gateCall,
    /\bpath\s*:/,
    'read_file approval args must include a path field — preview-only makes path scoping inert',
  );
});
