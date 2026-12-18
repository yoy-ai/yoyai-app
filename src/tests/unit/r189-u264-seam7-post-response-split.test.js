#!/usr/bin/env node
'use strict';
describe("r189-u264-seam7-post-response-split", () => {
  it("pins its invariants", async () => {
// r189 — [AME u264 seam-7] boundary invariants for the post-response side-effect island split.
// Standalone node guard (family style: PASS/FAIL/SKIP + N/N). NOT a vitest suite.
// Invariant: agent-run-inner.js no longer owns the five fire-and-forget post-response
// consumers; they live byte-verbatim in ./run-inner-post-response.js behind a plain
// `.fire.call(this, {...})` stub that forwards the 7 closure values and preserves
// `this` (._p2 / ._p2LastRun / ._scm / .dataDir).
const fs = require('fs');
const path = require('path');

const SDK = path.join(__dirname, '..', '..', 'runtime', 'sdk');
const HOST = path.join(SDK, 'agent-run-inner.js');
const PART = path.join(SDK, 'run-inner-post-response.js');
const hostSrc = fs.readFileSync(HOST, 'utf8');
const partSrc = fs.readFileSync(PART, 'utf8');
const hostLines = hostSrc.split(/\r?\n/).length;

// closure values the island reads: 6 destructured + `fullText` as a writable `let`
const CTX_DESTRUCTURED = ['text', 'toolsUsed', 'plan', '_toolResultDigest', 'effectiveSystemPrompt', '_actionLedger'];
const CTX = [...CTX_DESTRUCTURED, 'fullText'];

const tally = require('./helpers/guard-tally')();
const check = tally.check;
let skip = 0;
// tally.pass/tally.fail now live on the tally owner (helpers/guard-tally.js)
function skipped(id, desc, why) { skip++; console.log('  SKIP ' + id + ' ' + desc + ' — ' + why); }

(async () => {
  // ---- static boundary invariants ----
  check('S1', 'part file exists on disk', fs.existsSync(PART));
  const mod = require(PART);
  check('S2', 'part exports exactly one symbol {fire}',
    Object.keys(mod).length === 1 && Object.keys(mod)[0] === 'fire');
  check('S3', 'exported island is a PLAIN function (sync call site: no await, no timing change)',
    typeof mod.fire === 'function' && mod.fire.constructor.name === 'Function');

  const destrLine = (partSrc.split(/\r?\n/).find((l) => l.includes('} = ctx;')) || '');
  const missingCtx = CTX_DESTRUCTURED.filter((k) => !new RegExp('(^|[\\s{,])' + k + '\\s*(,|\\}|$)').test(destrLine));
  check('S4a', 'all ' + CTX_DESTRUCTURED.length + ' read-only closure values destructured from ctx (' + (CTX_DESTRUCTURED.length - missingCtx.length) + '/' + CTX_DESTRUCTURED.length + ')' +
    (missingCtx.length ? ' MISSING=' + missingCtx.join(',') : ''), missingCtx.length === 0);
  check('S4b', '`fullText` bound as a writable `let` from ctx (zone reassigns it)',
    /^\s*let fullText = ctx\.fullText;/m.test(partSrc));
  const seam14 = fs.readFileSync(path.join(SDK, 'run-inner-stream-success.js'), 'utf8'); // [seam-14] post-response now fires from the stream-success island
  check('S5', 'the seam-14 island (new owner) requires the part at the seam path [seam-14 rebase]',
    seam14.includes('require("./run-inner-post-response")'));
  check('S6', 'host stub delegates with `.fire.call(this, {` (receiver refs preserved)',
    hostSrc.includes('.fire.call(this, {'));

  const stubAt = hostSrc.indexOf('.fire.call(this, {');
  const stubBody = stubAt === -1 ? '' : hostSrc.slice(stubAt, hostSrc.indexOf('});', stubAt) + 3);
  const missingFwd = CTX.filter((k) => !new RegExp('\\b' + k.replace(/\$/g, '\\$') + '\\b').test(stubBody));
  check('S7', 'stub forwards every ctx key (' + (CTX.length - missingFwd.length) + '/' + CTX.length + ')' +
    (missingFwd.length ? ' MISSING=' + missingFwd.join(',') : ''), missingFwd.length === 0);

  // ---- host must no longer own the moved bodies ----
  check('S8', 'host no longer calls firePostTaskMemoryWrite', !hostSrc.includes('firePostTaskMemoryWrite'));
  check('S9', 'host no longer calls fireSectionEnricher', !hostSrc.includes('fireSectionEnricher'));
  check('S10', 'host no longer owns the SCM setImmediate body', !hostSrc.includes('setImmediate(async () => {'));
  check('S11', 'host shrank below the seam-6 ceiling (1437L) — now ' + hostLines + 'L', hostLines <= 1437);

  // ---- byte-verbatim evidence (anchors from the original zone) ----
  check('S12', 'zone header comment carried verbatim (post-task memory write provenance)',
    partSrc.includes('// [AME C323] Extracted verbatim to ./post-task-memory-write.js (zero'));
  check('S13', 'both gates preserved verbatim (>=100 chars + 60s rate limiter)',
    partSrc.includes('fullText.length >= 100') && partSrc.includes('Date.now() - this._p2LastRun > 60000'));
  check('S14', 'freshness QGate + section enricher require lines verbatim',
    partSrc.includes('require("./freshness-stale-disclaimer").flagStaleAnswer({ text, toolsUsed, logger })') &&
    partSrc.includes('const { fireSectionEnricher } = require("./section-enricher");'));
  check('S15', 'all 5 island deps required INSIDE the island (self-owned, no seam imports)',
    ['post-task-memory-write', 'phase2-triggers', 'scm-post-response', 'freshness-stale-disclaimer', 'section-enricher']
      .every((m) => partSrc.includes('require("./' + m + '")')));
  check('S16', 'island body has no top-level await (sync invariant)',
    !(partSrc.split(/\r?\n/).some((l) => /^ {2}await /.test(l))));
  check('S17', '`this` surface stayed inside the 4 preserved members',
    [...partSrc.matchAll(/this\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1])
      .filter((k, i, a) => a.indexOf(k) === i)
      .every((k) => ['_p2', '_p2LastRun', '_scm', 'dataDir'].includes(k)));

  // ---- gate-guard invariant: every consumer sits behind a falsy-safe gate ----
  check('B1a', 'SCM consumer gated by `this._scm &&` (absent receiver => no-op)',
    partSrc.includes('if (this._scm && fullText.trim()) {'));
  check('B1b', 'section enricher gated by `fullText.trim()`',
    partSrc.includes('if (fullText.trim()) {'));
  check('B1c', 'Phase 2 consumer gated by `this._p2 && fullText.trim() &&`',
    partSrc.includes('if (this._p2 && fullText.trim() && fullText.length >= 100) {'));

  // ---- behaviour probe: gates closed => inert. Runs only if the dep graph resolves. ----
  // Worktrees have no node_modules; `require("ai")` then resolves into the pinned main repo
  // and can blow up on an optional provider package. That is an ENVIRONMENT limit, not an
  // island defect, so it is reported as SKIP and never counted as a pass.
  let threw = null;
  const self = { config: {}, dataDir: require('os').tmpdir() /* no _p2 / no _scm => gates closed */ };
  const ctx = { text: '', toolsUsed: [], plan: null, _toolResultDigest: null, effectiveSystemPrompt: '', _actionLedger: [], fullText: '' };
  try { mod.fire.call(self, ctx); } catch (e) { threw = e; }
  if (!threw) check('B2', 'island never throws when every gate is closed', true);
  else if (/Cannot find module|MODULE_NOT_FOUND/.test(threw.message)) {
    skipped('B2', 'island never throws when every gate is closed', 'dep graph unresolvable in worktree (' + threw.message.split('\n')[0] + ')');
  } else check('B2', 'island never throws when every gate is closed (' + threw.message + ')', false);

  console.log('\n=== r189 u264 seam-7 boundary-invariants: ' + tally.pass + '/' + (tally.pass + tally.fail) + ' passed, ' + tally.fail + ' failed, ' + skip + ' skipped ===');
  if (tally.fail === 0 ? 0 : 1) { throw new Error("guard reported failure"); }
})();

  });
});
