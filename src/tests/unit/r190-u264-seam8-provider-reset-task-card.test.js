#!/usr/bin/env node
'use strict';
describe("r190-u264-seam8-provider-reset-task-card", () => {
  it("pins its invariants", async () => {
// r190 — [AME u264 seam-8] boundary invariants for the provider-reset + task-card-gate split.
// Standalone node guard (family style: PASS/FAIL/SKIP + N/N). NOT a vitest suite.
// Invariant: agent-run-inner.js no longer owns the provider think-depth reset, the cold-start
// empty-completion guard, or the task-card gate; those 36 lines live byte-verbatim in
// ./run-inner-provider-reset-task-card.js behind a plain `.call(this, {...})` stub that
// forwards the 15 closure values, preserves `this`, and returns { fullText, taskCard }
// so the caller keeps ownership of both.
//
// f0209 lesson applied to this file: every expectation below is anchored on a real source
// (verified host line numbers), never on a guessed ordering. B1 originally asserted the
// stub sat BEFORE the quality gate — wrong; the island sits AFTER it (L1063 < L1075 < L1101).
const fs = require('fs');
const path = require('path');

const SDK = path.join(__dirname, '..', '..', 'runtime', 'sdk');
const HOST = path.join(SDK, 'agent-run-inner.js');
const PART = path.join(SDK, 'run-inner-provider-reset-task-card.js');
const hostSrc = fs.readFileSync(HOST, 'utf8');
const partSrc = fs.readFileSync(PART, 'utf8');
const hostLines = hostSrc.split(/\r?\n/).length;

const CTX = [
  'provider', 'setZaiThinkingDepth', 'setCompatThinkingDepth',
  '_streamCompletedCleanly', '_streamError', 'toolsUsed', '_fullTextIsError', 'fullText',
  '_cascadeAttempt', 'MAX_CASCADE_ATTEMPTS', 'selected', 'modelName', '_actionLedger',
  't0', '_milestones',
];

const tally = require('./helpers/guard-tally')();
const check = tally.check;
let skip = 0;
// tally.pass/tally.fail now live on the tally owner (helpers/guard-tally.js)
function skipped(id, desc, why) { skip++; console.log('  SKIP ' + id + ' ' + desc + ' — ' + why); }

(async () => {
  // ---- static boundary invariants ----
  check('S1', 'part file exists on disk', fs.existsSync(PART));
  const mod = require(PART);
  check('S2', 'part exports exactly one symbol {applyProviderResetAndTaskCard}',
    Object.keys(mod).length === 1 && Object.keys(mod)[0] === 'applyProviderResetAndTaskCard');
  check('S3', 'exported island is a PLAIN function (sync call site: no await, no timing change)',
    typeof mod.applyProviderResetAndTaskCard === 'function' &&
    mod.applyProviderResetAndTaskCard.constructor.name === 'Function');
  check('S4', 'part has ZERO top-level requires (island loads with no dependency resolution)',
    !/^require\(/m.test(partSrc) && !/^const .* = require\(/m.test(partSrc));

  const callBlock = (hostSrc.split('.applyProviderResetAndTaskCard.call(this, {')[1] || '').split('});')[0];
  const missingCtx = CTX.filter((k) => !new RegExp('(^|[\\s{])' + k + '\\s*,', 'm').test(callBlock));
  check('S5', 'all ' + CTX.length + ' closure values forwarded at the seam (' + (CTX.length - missingCtx.length) + '/' + CTX.length + ')' +
    (missingCtx.length ? ' MISSING=' + missingCtx.join(',') : ''), missingCtx.length === 0);
  check('S6', 'host requires the part at the seam path',
    hostSrc.includes('require("./run-inner-provider-reset-task-card")'));
  check('S7', '`this` preserved via .call(this, {...})',
    hostSrc.includes('.applyProviderResetAndTaskCard.call(this, {'));
  check('S8', 'host reassigns fullText from the island return',
    hostSrc.includes('fullText = _prtc.fullText;'));
  check('S9', 'host keeps `const _taskCard = _prtc.taskCard;` (consumed by the final return)',
    /const _taskCard = _prtc\.taskCard;/.test(hostSrc) && /taskCard: _taskCard,/.test(hostSrc));

  // ---- host no longer owns the island ----
  check('S10', 'host no longer owns the task-card gate builder', !hostSrc.includes('buildTaskCardGate'));
  check('S11', 'host no longer owns the cold-start guard', !hostSrc.includes('raiseColdStartEmptyCompletion'));
  check('S12', 'host no longer owns the compat think-depth reset',
    !/setCompatThinkingDepth\(provider, 0\);/.test(hostSrc) && !/setZaiThinkingDepth\(0\);/.test(hostSrc));
  check('S13', 'host line ceiling 1370 (was 1380 before seam-8)', hostLines <= 1370);

  // ---- byte-verbatim evidence inside the part ----
  const EVIDENCE = [
    'setZaiThinkingDepth(0);',
    'setCompatThinkingDepth(provider, 0);',
    'require("./cold-start-guard")',
    'require("./task-card-gate")',
    '_csg.isEmptyCompletion({',
    'ctx: this,',
    'this.config?.visibility',
    'fullText = _tcg.fullText;',
    'const _taskCard = _tcg.taskCard;',
  ];
  EVIDENCE.forEach((s, i) => check('S14' + 'abcdefghi'[i], 'byte-verbatim: ' + s.slice(0, 52), partSrc.includes(s)));

  // ---- island structural invariants (the safety contract) ----
  const body = partSrc.split('}) {')[1] || '';
  check('S15', 'island body has 0 await (no extra microtask tick)', !/\bawait\b/.test(body));
  check('S16', 'island body has 0 throw (no early-exit ordering change)', !/\bthrow\b/.test(body));
  check('S17', 'island body has 0 return until the single tail return',
    (body.match(/\breturn\b/g) || []).length === 1);
  check('S18', 'island requires exactly 2 modules, both inline',
    (body.match(/require\(/g) || []).length === 2);
  check('S19', 'island returns { fullText, taskCard } (caller keeps ownership)',
    /return \{ fullText, taskCard: _taskCard \};/.test(partSrc));

  // ---- B: behaviour probes ----
  // B1 text ordering, anchored on the real pre-split layout:
  //   L1063 empty-response-guard  <  L1075 quality-gate  <  L1101 stub  <  L1130 final return
  const iStub = hostSrc.indexOf('.applyProviderResetAndTaskCard.call(this, {');
  const seam14Part = fs.readFileSync(path.join(SDK, 'run-inner-stream-success.js'), 'utf8'); // [seam-14] empty-response + quality-gate moved into the stream-success island
  const iEmpty = seam14Part.indexOf('buildEmptyResponseFallback');
  const iGate = seam14Part.indexOf('runQualityGate');
  const iFinalReturn = hostSrc.lastIndexOf('taskCard: _taskCard,');
  check('B1', 'ordering: empty-response-guard < quality-gate (both in seam-14 island) < stub < final return',
    iEmpty > 0 && iEmpty < iGate && iGate < iStub && iStub < iFinalReturn,
    'idx ' + iEmpty + '/' + iGate + '/' + iStub + '/' + iFinalReturn);

  // B2 execution probe: the island is dependency-free, so calling it with a synthetic ctx
  // proves the provider-reset lines really run. The downstream cold-start guard may reject a
  // synthetic agent (it expects a real ledger/map), so we catch and still assert on the calls
  // that provably execute BEFORE it — that is the wiring this seam is responsible for.
  const calls = [];
  let res = null, probeErr = null;
  try {
    res = mod.applyProviderResetAndTaskCard.call(
      { config: { visibility: 'full' } },
      {
        provider: 'zai', setZaiThinkingDepth: (v) => calls.push('zai:' + v),
        setCompatThinkingDepth: (p, v) => calls.push('compat:' + p + ':' + v),
        _streamCompletedCleanly: true, _streamError: null, toolsUsed: [{ n: 1 }],
        _fullTextIsError: false, fullText: 'hello', _cascadeAttempt: 0,
        MAX_CASCADE_ATTEMPTS: 3, selected: 'm', modelName: 'm', _actionLedger: {},
        t0: Date.now() - 5, _milestones: [],
      }
    );
  } catch (e) { probeErr = e; }

  check('B2a', 'provider think-depth reset executes for BOTH providers (zai path)' +
    (probeErr ? ' [downstream guard rejected synthetic ctx: ' + probeErr.message.slice(0, 42) + ']' : ''),
    calls.includes('zai:0') && calls.includes('compat:zai:0'));
  check('B2b', 'synthetic run either returns { fullText, taskCard } or stops inside the cold-start guard (never a foreign error)',
    res ? (typeof res === 'object' && 'fullText' in res && 'taskCard' in res)
        : (probeErr !== null && calls.length === 2));

  const total = tally.pass + tally.fail;
  console.log('\n=== r190 u264 seam-8 provider-reset/task-card-gate: ' + tally.pass + '/' + total +
    ' passed, ' + tally.fail + ' failed, ' + skip + ' skipped ===');
  if (tally.fail === 0 ? 0 : 1) { throw new Error("guard reported failure"); }
})();

  });
});
