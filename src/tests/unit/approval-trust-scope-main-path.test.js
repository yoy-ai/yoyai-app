'use strict';
/**
 * approval-trust-scope-main-path.test.js
 *
 * ROW: security:approval-trust-scope-must-include-argument — MAIN-PATH half.
 *
 * Root cause (Charles, fleet check 09:35): src/init-subsystems.js keyed
 * approval memory on the BARE toolName —
 *   src/init-subsystems.js:294  ctx.sessionTrustedTools.has(toolName)
 *   src/init-subsystems.js:437  ctx.sessionTrustedTools.add(toolName)
 * — while the scoped _trustScopeKey fix landed ONLY in
 * src/chatroom/relay-init-wiring.js:99. So in a standard non-relay chat,
 * "This Session" on shell_exec {command:"ls -la"} silently authorised
 * shell_exec {command:"rm -rf ~/x"} with no modal.
 *
 * APP-LEVEL (doctrine: no model tests). Does NOT reimplement the gate —
 * SOURCE-EXTRACTS the shipped _approvalMemoryCheck and the shipped
 * session-trust recording closure (mapResponse inside the ToolExecutor
 * approvalCallback) out of src/init-subsystems.js and runs them in a
 * sandbox with a fake ctx. Same technique as approval-trust-scope-path.test.js.
 *
 * Failing-first contract:
 *   1. session-trusting shell_exec {command:"ls -la"} must NOT arm
 *      shell_exec {command:"rm -rf ~/x"}  => check === false
 *   2. the SAME command stays trusted    => check === true
 *   3. read_file path A trusted must not trust read_file path B
 *   4. a command tool trusted with an EMPTY command is never trusted by
 *      bare name
 *   5. call-site pin: BOTH the check site and the add site must key on a
 *      scope key, not the bare toolName.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
// describe/it come from vitest globals (vitest.config.js globals:true)

const SRC_ROOT = path.resolve(__dirname, '../..');
const INIT = path.join(SRC_ROOT, 'init-subsystems.js');
const initSrc = fs.readFileSync(INIT, 'utf8');

/** Extract `{ ... }` block starting at the first `{` at/after `from`, plus trailing `;`/newline. */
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
  assert.ok(at >= 0, 'anchor not found in source: ' + anchor);
  return extractBracedBlock(source, at);
}

// ── shipped source under test (extracted, never reimplemented) ──────────────
// Extract the shipped scope-key helper TOO — the gate calls it, so the
// sandbox must run the SHIPPED helper, never a test-side reimplementation.
const helperRaw = extractChunk(initSrc, 'const _approvalTrustScopeKey =').trim();
const memCheckRaw = extractChunk(initSrc, 'async function _approvalMemoryCheck').trim();
// mapResponse is an object-property arrow — slice from the arrow itself, strip trailing comma.
const mapAt = initSrc.indexOf('mapResponse: (response) =>');
assert.ok(mapAt >= 0, 'anchor not found: mapResponse: (response) =>');
const mapResponseRaw = extractBracedBlock(initSrc, mapAt + 'mapResponse: '.length)
  .replace(/[,\s]+$/, '')
  .trim();

/** Build the shipped closures with a fake ctx. NO model, NO renderer. */
function makeHarness(toolName, args) {
  const ctx = {
    sessionTrustedTools: new Set(),
    loadConfig: () => ({ approvedTools: [] }),
  };
  const logger = { debug() {}, warn() {}, info() {} };
  // eslint-disable-next-line no-new-func -- source-extract technique (see header)
  const check = new Function(
    'require',
    'ctx',
    'logger',
    helperRaw + '\nreturn (' + memCheckRaw + ');',
  )(require, ctx, logger);
  // eslint-disable-next-line no-new-func -- source-extract technique (see header)
  const mapResponse = new Function(
    'require',
    'ctx',
    'logger',
    'toolName',
    'args',
    helperRaw + '\nreturn (' + mapResponseRaw + ');',
  )(require, ctx, logger, toolName, args);
  return { ctx, check, mapResponse };
}

describe('security:approval-trust-scope-must-include-argument (main path)', () => {
  it('(1) session trust for shell_exec `ls -la` must NOT arm `rm -rf ~/x`', async () => {
    const h = makeHarness('shell_exec', { command: 'ls -la' });
    assert.equal(h.mapResponse({ approved: true, remember: 'session' }), true);
    assert.equal(await h.check('shell_exec', { command: 'rm -rf ~/x' }), false);
  });

  it('(2) the SAME command stays session-trusted', async () => {
    const h = makeHarness('shell_exec', { command: 'ls -la' });
    h.mapResponse({ approved: true, remember: 'session' });
    assert.equal(await h.check('shell_exec', { command: 'ls -la' }), true);
  });

  it('(3) read_file path A trusted must not trust read_file path B', async () => {
    const h = makeHarness('read_file', { path: '~/Documents/a.txt' });
    h.mapResponse({ approved: true, remember: 'session' });
    assert.equal(await h.check('read_file', { path: '~/.ssh/id_rsa' }), false);
  });

  it('(4) empty command is never trusted by bare name', async () => {
    const h = makeHarness('shell_exec', { command: '' });
    h.mapResponse({ approved: true, remember: 'session' });
    assert.equal(await h.check('shell_exec', { command: 'rm -rf /' }), false);
  });

  it('(5) call-site pin: check + add sites key on a scope key, not bare toolName', () => {
    assert.match(initSrc, /sessionTrustedTools\.has\(_approvalTrustScopeKey\(/);
    assert.match(initSrc, /sessionTrustedTools\.add\(_approvalTrustScopeKey\(/);
  });
});
