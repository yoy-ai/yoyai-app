'use strict';
/**
 * approval-session-read-half.test.js
 *
 * ROW: approval-scope-read-half (Charles, fleet check 06:15).
 *
 * QUESTION: does a "This Session" approval for a file READ persist a key that the
 * NEXT prompt consults — and does a DIFFERENT file under the SAME parent dir
 * inherit that approval (an over-broad session key is over-trust, which is worse
 * than over-prompting)?
 *
 * DOCTRINE: app-level, no model turn, no reimplementation.
 *   - Session half runs the SHIPPED closures SOURCE-EXTRACTED out of
 *     src/init-subsystems.js: `_approvalTrustScopeKey`, `_approvalMemoryCheck`
 *     (the consult/read half) and `mapResponse` (the record/write half, whose
 *     `remember === "session"` branch calls ctx.sessionTrustedTools.add(...)).
 *     Same extraction technique as approval-trust-scope-main-path.test.js.
 *   - Permanent half runs the SHIPPED src/main/approval-memory.addApprovedTool
 *     with a save() that really stores the object, and looks the key up with the
 *     SHIPPED src/shared/approval-scope-tools.buildApprovalScopeKey.
 *   - The shared owner (isScopeRequired / buildApprovalScopeKey) is INJECTED into
 *     the sandbox, so _approvalMemoryCheck's permanent branch really executes and
 *     cannot "pass" through its catch block.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
// describe/it come from vitest globals (vitest.config.js globals:true)

const SRC_ROOT = path.resolve(__dirname, '../..');
const INIT = path.join(SRC_ROOT, 'init-subsystems.js');
const initSrc = fs.readFileSync(INIT, 'utf8');

const { addApprovedTool } = require(path.join(SRC_ROOT, 'main/approval-memory.js'));
const {
  buildApprovalScopeKey,
  isScopeRequired,
} = require(path.join(SRC_ROOT, 'shared/approval-scope-tools.js'));

/** Extract `{ ... }` block starting at the first `{` at/after `from`. */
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
const helperRaw = extractChunk(initSrc, 'const _approvalTrustScopeKey =').trim();
const memCheckRaw = extractChunk(initSrc, 'async function _approvalMemoryCheck').trim();
const mapAt = initSrc.indexOf('mapResponse: (response) =>');
assert.ok(mapAt >= 0, 'anchor not found: mapResponse: (response) =>');
const mapResponseRaw = extractBracedBlock(initSrc, mapAt + 'mapResponse: '.length)
  .replace(/[,\s]+$/, '')
  .trim();

/** Collects anything logged through the shipped catch paths, so a "pass" through
 *  an exception cannot masquerade as a real check. */
function makeHarness(toolName, args, cfg) {
  const ctx = {
    sessionTrustedTools: new Set(),
    loadConfig: () => cfg || { approvedTools: [] },
  };
  const caught = [];
  const logger = { debug() {}, warn(...a) { caught.push(a.join(' ')); }, info() {} };
  const prelude =
    helperRaw +
    '\nconst { isScopeRequired, buildApprovalScopeKey } = __shared;';
  const check = new Function(
    'require',
    'ctx',
    'logger',
    '__shared',
    prelude + '\nreturn (' + memCheckRaw + ');',
  )(require, ctx, logger, { isScopeRequired, buildApprovalScopeKey });
  const mapResponse = new Function(
    'require',
    'ctx',
    'logger',
    'toolName',
    'args',
    '__shared',
    prelude + '\nreturn (' + mapResponseRaw + ');',
  )(require, ctx, logger, toolName, args, { isScopeRequired, buildApprovalScopeKey });
  return { ctx, check, mapResponse, caught };
}

// Real files so path.resolve/normalize run against the real filesystem.
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'approval-read-half-'));
const DIR_A = path.join(ROOT, 'reports');
fs.mkdirSync(DIR_A, { recursive: true });
const FILE_P = path.join(DIR_A, 'q3.txt');
const FILE_SIBLING = path.join(DIR_A, 'q4.txt');
fs.writeFileSync(FILE_P, 'P');
fs.writeFileSync(FILE_SIBLING, 'S');

describe('approval-scope-read-half: a "This Session" FILE READ approval is consulted next prompt, and does not leak to a sibling', () => {
  it('(1) session: approval recorded for path P is consulted for the SAME P', async () => {
    const h = makeHarness('read_file', { path: FILE_P });
    assert.equal(h.mapResponse({ approved: true, remember: 'session' }), true);
    assert.equal(h.ctx.sessionTrustedTools.size, 1, 'exactly one session key recorded');
    assert.equal(await h.check('read_file', { path: FILE_P }), true);
    assert.deepEqual(h.caught, [], 'no shipped check path may throw: ' + h.caught.join(' | '));
  });

  it('(2) session: a DIFFERENT file under the SAME parent dir does NOT inherit it', async () => {
    const h = makeHarness('read_file', { path: FILE_P });
    h.mapResponse({ approved: true, remember: 'session' });
    assert.equal(await h.check('read_file', { path: FILE_SIBLING }), false);
    assert.equal(await h.check('read_file', { path: DIR_A }), false);
    // the false above must be a REAL miss, not a swallowed exception
    assert.deepEqual(h.caught, [], 'no shipped check path may throw: ' + h.caught.join(' | '));
  });

  it('(3) session: equivalent spellings of the SAME file still match (no over-prompting)', async () => {
    const h = makeHarness('read_file', { path: FILE_P });
    h.mapResponse({ approved: true, remember: 'session' });
    assert.equal(await h.check('read_file', { path: DIR_A + '/./q3.txt' }), true);
    assert.equal(await h.check('read_file', { path: DIR_A + '/../reports/q3.txt' }), true);
    assert.equal(await h.check('read_file', { filePath: FILE_P }), true);
    assert.deepEqual(h.caught, []);
  });

  it('(4) permanent: addApprovedTool persists the SCOPED key that buildApprovalScopeKey then matches', () => {
    let saved = null;
    const save = (next) => {
      saved = next;
      return { success: true };
    };
    const res = addApprovedTool({ approvedTools: [] }, 'read_file', save, { path: FILE_P });
    assert.equal(res.success, true);
    const consultKey = buildApprovalScopeKey('read_file', { path: FILE_P });
    assert.ok(
      Array.isArray(saved.approvedTools) && saved.approvedTools.includes(consultKey),
      'persisted list must contain the exact consult key; got ' + JSON.stringify(saved.approvedTools),
    );
    assert.equal(saved.approvedTools.includes('read_file'), false, 'never a bare name');
  });

  it('(5) permanent: a sibling file under the same parent dir is NOT approved', () => {
    let saved = null;
    addApprovedTool({ approvedTools: [] }, 'read_file', (next) => {
      saved = next;
      return { success: true };
    }, { path: FILE_P });
    const siblingKey = buildApprovalScopeKey('read_file', { path: FILE_SIBLING });
    assert.equal(saved.approvedTools.includes(siblingKey), false);
    assert.notEqual(
      buildApprovalScopeKey('read_file', { path: FILE_P }),
      buildApprovalScopeKey('read_file', { path: FILE_SIBLING }),
      'two different files must never derive the same key',
    );
  });

  it('(6) permanent: a failed save never claims the trust (honesty half)', () => {
    const cfg = { approvedTools: [] };
    const res = addApprovedTool(cfg, 'read_file', () => ({ success: false, error: 'disk full' }), {
      path: FILE_P,
    });
    assert.equal(res.success, false);
    assert.equal(Array.isArray(cfg.approvedTools) && cfg.approvedTools.length, 0);
  });

  it('(7) channel pin: the session store is written by the SAME gate that consults it', () => {
    assert.match(initSrc, /sessionTrustedTools\.has\(_approvalTrustScopeKey\(/);
    assert.match(initSrc, /sessionTrustedTools\.add\(_approvalTrustScopeKey\(/);
  });
});
