'use strict';
/**
 * approval-trust-scope-nonpath-tools.test.js
 *
 * ROW: security:approval-trust-scope-must-include-argument
 * Sibling of security:always-allow-scope-is-tool-not-path (PR #4551 path-scoped
 * the FILE tools only). On main @3f86fd8ac _trustScopeKey still returns the BARE
 * toolName for every non-file tool:
 *
 *   src/chatroom/relay-init-wiring.js:75
 *     if (!_FILE_SCOPED_TOOLS.has(toolName)) return toolName;
 *
 * So a session grant for ONE shell command silently trusts EVERY later
 * medium/high shell command in that session (approve `ls -la` -> `rm -rf`
 * never prompts again). Same class of over-grant, one layer over.
 *
 * APP-LEVEL, same harness shape as approval-trust-scope-path.test.js: this file
 * extracts the SHIPPED _trustScopeKey helper + the SHIPPED relay approval
 * closure and runs them against a fake electron (BrowserWindow + ipcMain) and a
 * webContents send capture. It then calls the real handler twice with different
 * args and reads back the ACTUAL approval decision (number of
 * `tool-approval-request` sends). No model, no reimplementation of the gate.
 *
 * Failing-first contract:
 *   1. run_command grant for command A (session) => A reuses trust (0 new sends),
 *      but a DIFFERENT command B MUST prompt again.
 *   2. open_url grant for URL A (session) => a DIFFERENT URL B MUST prompt again.
 *      (needs the url handed to the gate as a FIELD — `preview` is truncated
 *      at 120 chars, so it can never be a trust scope.)
 *   3. never over-narrow: a payload-less call keeps bare-toolName session trust.
 *   4. call-site pin: the open_url gate must ship `url` as an approval field.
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
// Everything the shipped helper closes over: the file-tool set, the command
// set added by #4553, and the command fingerprint. Sliced verbatim from source —
// the harness never reimplements a constant it is supposed to be testing.
const fileScopedSrc = (() => {
  const at = relaySrc.indexOf('const _FILE_SCOPED_TOOLS =');
  assert.ok(at >= 0, 'anchor not found in source: const _FILE_SCOPED_TOOLS =');
  const stop = relaySrc.indexOf('const _trustScopeKey =', at);
  assert.ok(stop > at, 'anchor not found in source: const _trustScopeKey =');
  return relaySrc.slice(at, stop);
})();
const helperSrc = extractChunk(relaySrc, 'const _trustScopeKey =');
const gateSrc = extractChunk(relaySrc, 'this._approvalCallback = async (toolName, args) =>');

/** Build the real closure with injected fakes. Returns { gate, state }. */
function makeGate({ approvedTools = [], requirePcConfirmation, openUrls } = {}) {
  const state = { sends: [], listeners: new Map(), timers: [] };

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
    security: { ...(requirePcConfirmation === undefined ? {} : { requirePcConfirmation }), ...(openUrls === undefined ? {} : { openUrls }) },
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

// ── 1: shell ───────────────────────────────────────────────────────────────
describe('session trust is scoped to the command string for shell', () => {
  it('run_command grant for command A MUST NOT silently trust a different command B', async () => {
    const { gate, state } = makeGate();

    const first = gate('run_command', { command: 'ls -la', risk: 'medium', preview: 'ls -la' });
    await tick();
    assert.equal(state.sends.length, 1, 'first command must prompt');
    answer(state, { approved: true, remember: 'session' });
    await expect(first).resolves.toBe(true);

    // identical command → still trusted, no second modal
    const same = gate('run_command', { command: 'ls -la', risk: 'medium', preview: 'ls -la' });
    await tick();
    assert.equal(state.sends.length, 1, 'same command must reuse session trust');
    await expect(same).resolves.toBe(true);

    // different command → MUST prompt again
    const other = gate('run_command', { command: 'rm -rf ~/Documents', risk: 'high', preview: 'rm -rf ~/Documents' });
    await tick();
    assert.equal(
      state.sends.length,
      2,
      'DIFFERENT command after a session grant MUST prompt again (approve `ls` -> `rm -rf` free = over-grant)',
    );
    answer(state, { approved: false, remember: 'once' });
    await expect(other).resolves.toBe(false);
  });
});

// ── 2: browser ─────────────────────────────────────────────────────────────
describe('session trust is scoped to the URL for browser opens', () => {
  it('open_url grant for URL A MUST NOT silently trust a different URL B', async () => {
    const { gate, state } = makeGate({ openUrls: false }); // browser auto-approve OFF, else the gate returns true before any modal (relay-init-wiring.js:257)
    const A = 'https://example.com/docs';
    const B = 'https://evil.example.net/login';

    const first = gate('open_url', { url: A, risk: 'low', preview: A });
    await tick();
    assert.equal(state.sends.length, 1, 'first URL must prompt');
    answer(state, { approved: true, remember: 'session' });
    await expect(first).resolves.toBe(true);

    // different URL → MUST prompt again
    const other = gate('open_url', { url: B, risk: 'low', preview: B });
    await tick();
    assert.equal(
      state.sends.length,
      2,
      'DIFFERENT URL after a session grant MUST prompt again (over-grant if not)',
    );
    answer(state, { approved: false, remember: 'once' });
    await expect(other).resolves.toBe(false);
  });
});

// ── 2b: MCP / connector tools ──────────────────────────────────────────────
describe('session trust is scoped to the arguments for mcp_* tools', () => {
  it('mcp_ grant for args A MUST NOT silently trust the same tool with args B', async () => {
    const { gate, state } = makeGate();
    const tool = 'mcp_github_create_issue';

    const first = gate(tool, { owner: 'acme', repo: 'sandbox', title: 'test only' });
    await tick();
    assert.equal(state.sends.length, 1, 'first mcp_ call must prompt');
    answer(state, { approved: true, remember: 'session' });
    await expect(first).resolves.toBe(true);

    // different arguments on the SAME mcp_ tool → MUST prompt again
    const other = gate(tool, { owner: 'acme', repo: 'sandbox', title: 'PROD hotfix' });
    await tick();
    assert.equal(
      state.sends.length,
      2,
      'DIFFERENT mcp_ arguments after a session grant MUST prompt again (over-grant if not)',
    );
    answer(state, { approved: false, remember: 'once' });
    await expect(other).resolves.toBe(false);
  });

  it('mcp_ with no arguments keeps bare-toolName trust (never over-narrow)', async () => {
    const { gate, state } = makeGate();
    const tool = 'mcp_ping';
    const first = gate(tool, {});
    await tick();
    assert.equal(state.sends.length, 1);
    answer(state, { approved: true, remember: 'session' });
    await expect(first).resolves.toBe(true);

    await expect(gate(tool, {})).resolves.toBe(true);
    assert.equal(state.sends.length, 1, 'payload-less mcp_ call reuses bare trust, as today');
  });
});

// ── 3: never over-narrow ───────────────────────────────────────────────────
describe('payload-less calls keep bare-toolName trust (never over-narrow)', () => {
  it('a call with no scoping payload still reuses a bare session grant', async () => {
    const { gate, state } = makeGate();
    const first = gate('desktop_automation', { description: 'click the Save button' });
    await tick();
    assert.equal(state.sends.length, 1);
    answer(state, { approved: true, remember: 'session' });
    await expect(first).resolves.toBe(true);

    await expect(gate('desktop_automation', { description: 'scroll down' })).resolves.toBe(true);
    assert.equal(state.sends.length, 1, 'no-payload tools keep bare-toolName session trust');
  });
});

// ── 4: call-site pin ───────────────────────────────────────────────────────
describe('call-site pin', () => {
  it('open_url gate hands the url to the approval callback as a FIELD (preview is truncated)', () => {
    const execSrc = fs.readFileSync(EXECUTOR, 'utf8');
    const at = execSrc.indexOf('this.approvalCallback("open_url"');
    assert.ok(at >= 0, 'open_url approval gate not found');
    const gateCall = execSrc.slice(at, at + 420);
    assert.match(
      gateCall,
      /\burl\s*:/,
      'open_url approval args must include a url field — preview-only (truncated at 120) makes url scoping inert',
    );
  });
});
