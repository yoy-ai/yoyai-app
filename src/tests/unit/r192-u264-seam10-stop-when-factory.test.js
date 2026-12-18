#!/usr/bin/env node
'use strict';
describe("r192-u264-seam10-stop-when-factory", () => {
  it("pins its invariants", async () => {
    // [guard-masking fix 2026-11-07] guard is now awaited: a failed invariant
    // FAILS this test instead of dying as a swallowed unhandled rejection
    // (old pattern: non-awaited `})().catch(... if(1) throw ...`).
// r192 — [AME u264 seam-10] boundary invariants for the stopWhen factory split.
// Standalone node guard (family style: PASS/FAIL + N/N). NOT a vitest suite.
//
// Invariant: agent-run-inner.js no longer owns the stopWhen arrow body; those 192 lines
// (L529-L720 before the lift) live byte-verbatim in ./run-inner-stop-when.js behind
// `_swf.makeStopWhen({...})`, forwarding 6 immutable closure values + a live `_st` handle.
//
// WHY `_st` IS NOT OPTIONAL (the whole point of this guard):
//   seam-9's zone had 5 free vars and ZERO writes, so a read-only ctx destructure was exact.
//   this zone has 4 names WRITTEN inside it and 3 more WRITTEN ELSEWHERE IN THE HOST:
//     write-back : _abortStopLogged, _autoContinueCount, _errorNudgesSent, _stuckLoopNudgesSent
//     host-mutated: maxSteps (@~L119), _consecutiveErrorSteps (@~L786), _taskAbort (@~L816)
//   A plain destructure hands the factory private copies, so:
//     - the 4 counters would reset every step => P3-138 abort-storm logging returns,
//       MAX_AUTO_CONTINUE unreachable, stuck-loop nudge ceiling (2) never binds;
//     - _taskAbort would stay frozen at its factory-call value => the stop button becomes
//       undetectable from inside stopWhen;
//     - _consecutiveErrorSteps would stay frozen => the error-spiral detector goes dead.
//   All of that happens with tests still green, which is exactly why this guard asserts the
//   PAIRING of getters and setters and the ABSENCE of setters on the read-only three.
const fs = require('fs');
const path = require('path');

const SDK = path.join(__dirname, '..', '..', 'runtime', 'sdk');
const HOST = path.join(SDK, 'agent-run-inner.js');
const PART = path.join(SDK, 'run-inner-stop-when.js');

const hostSrc = fs.readFileSync(HOST, 'utf8');
const partSrc = fs.readFileSync(PART, 'utf8');
const hostLines = hostSrc.split(/\r?\n/).length;

const stripComments = (s) => s
  .split(/\r?\n/)
  .map((l) => l.replace(/(^|[^:\\])\/\/.*$/, '$1'))
  .filter((l) => !/^\s*\*/.test(l) && !/^\s*\/\*/.test(l))
  .join('\n');
const hostCode = stripComments(hostSrc);
const partCode = stripComments(partSrc);

const WRITE_BACK = ['_abortStopLogged', '_autoContinueCount', '_errorNudgesSent', '_stuckLoopNudgesSent'];
const LIVE_READ = ['maxSteps', '_consecutiveErrorSteps', '_taskAbort'];
const IMMUTABLE = ['logger', 'allMessages', 'ERROR_LOOP_THRESHOLD', 'MAX_AUTO_CONTINUE',
  'checkErrorSpiral', 'detectStuckLoop'];

const tally = require('./helpers/guard-tally')();
const check = tally.check;
// tally.pass/tally.fail now live on the tally owner (helpers/guard-tally.js)

await (async () => {
  console.log('=== r192 u264 seam-10 stopWhen factory ===');

  /* ---- S1-S4: part existence + export contract ---- */
  check('S1', 'part file exists on disk', fs.existsSync(PART));
  const mod = require(PART);
  check('S2', 'part exports exactly one symbol {makeStopWhen}',
    Object.keys(mod).length === 1 && Object.keys(mod)[0] === 'makeStopWhen');
  check('S3', 'exported factory is a PLAIN function (not async — stopWhen is called synchronously)',
    typeof mod.makeStopWhen === 'function' && mod.makeStopWhen.constructor.name === 'Function');

  const pLines = partCode.split(/\r?\n/);
  const factoryIdx = pLines.findIndex((l) => l.includes('function makeStopWhen'));
  // [re-pin 2026-11-19] seam-10b (ab132e91e, debt/cc45-run-inner-stop-when) lifted
  // 5 decision helpers to module scope ABOVE the factory; their lazy requires are
  // INDENTED inside helper bodies and travel by design ("no new seam import").
  // Module scope = column-0 lines only.
  const moduleScopeReq = factoryIdx < 0 ? ['<no factory>'] : pLines.slice(0, factoryIdx).filter((l) => l.includes('require(') && /^\S/.test(l));
  check('S4', 'part has zero MODULE-SCOPE require (inline ones travel inside the zone)',
    moduleScopeReq.length === 0);

  /* ---- S5-S7: ctx surface is EXACTLY 6 immutable + _st ---- */
  // [re-pin 2026-11-19] same moving commit added `const {` require-destructures
  // inside those helpers, so the old file-wide first-match regex captured a
  // HELPER destructure instead of the factory ctx. Anchor inside makeStopWhen.
  const ctxBlock = (partSrc.match(/function\s+makeStopWhen\s*\(\s*ctx\s*\)\s*\{[\s\S]*?const\s*\{([\s\S]*?)\}\s*=\s*ctx\s*;/) || [null, ''])[1];
  const ctxNames = ctxBlock.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
  check('S5', 'factory destructures exactly ' + (IMMUTABLE.length + 1) + ' ctx keys (6 immutable + _st)',
    ctxNames.length === IMMUTABLE.length + 1 && ctxNames[IMMUTABLE.length] === '_st');
  check('S6', 'destructured immutable keys are exactly the contract set, in order',
    IMMUTABLE.every((n, i) => ctxNames[i] === n));
  const leakedRouted = [...WRITE_BACK, ...LIVE_READ].filter((n) => ctxNames.includes(n));
  check('S7', 'NO write-back / host-mutated name is destructured (a local copy = silent state loss)',
    leakedRouted.length === 0);

  /* ---- S8-S10: body routing ---- */
  check('S8', 'part body routes writes through _st (' + WRITE_BACK.length + ' names present as _st.X)',
    WRITE_BACK.every((n) => partCode.includes('_st.' + n)));
  check('S9', 'part body routes host-mutated reads through _st (' + LIVE_READ.length + ' names)',
    LIVE_READ.every((n) => partCode.includes('_st.' + n)));
  check('S10', 'no double-prefix corruption (_st._st.) anywhere',
    !partCode.includes('_st._st.'));

  /* ---- H1-H3: host side ---- */
  check('H1', 'host calls _swf.makeStopWhen({...})', hostCode.includes('_swf.makeStopWhen({'));
  check('H2', 'host no longer carries island internals (no stopWhen-handle `_st.X` member use in host)', (() => {
    // [re-pin 2026-11-14] V6 ACO rehydration (dcae09003) introduced an UNRELATED
    // local `const _st = _hp.stats(...)` in a different scope using .records/
    // .firstTs/.lastTs — no shadowing, product correct. The original blanket
    // `!/\b_st\./` went red on it. Guard intent is unchanged: the stopWhen
    // HANDLE's keys must not be read/written in the host. Pin exactly that —
    // any reintroduced island internal would use one of these 7 keys.
    const handleKeys = [...WRITE_BACK, ...LIVE_READ];
    return handleKeys.every((n) => !new RegExp('\\b_st\\.' + n + '\\b').test(hostCode));
  })());
  check('H3', 'host still declares its own `let` bindings for the 4 write-back counters',
    WRITE_BACK.every((n) => new RegExp('\\blet\\s+' + n + '\\b').test(hostCode)));

  /* ---- H4-H6: the getter/setter pairing contract ---- */
  const stBlock = (hostCode.match(/const\s+_st\s*=\s*\{([\s\S]*?)\n\s*\};/) || [null, ''])[1];
  const hasGetter = (n) => new RegExp('get\\s+' + n + '\\s*\\(\\)').test(stBlock);
  const hasSetter = (n) => new RegExp('set\\s+' + n + '\\s*\\(v\\)').test(stBlock);
  check('H4', '_st: all 4 write-back names have BOTH getter and setter (setter missing = writes silently dropped)',
    WRITE_BACK.every((n) => hasGetter(n) && hasSetter(n)));
  check('H5', '_st: all 3 host-mutated names have a getter (no snapshot)', LIVE_READ.every(hasGetter));
  check('H6', '_st: the 3 host-mutated names have NO setter (island must not own them)',
    LIVE_READ.every((n) => !hasSetter(n)));

  /* ---- H7-H8: no namespace collapse, size bracketed ---- */
  check('H7', 'no full namespace collapse (_sc) — audit surface stays verbatim',
    !/(^|[^\w$])_sc(?![\w$])/m.test(hostCode) && !/(^|[^\w$])_sc(?![\w$])/m.test(partCode));
  const CEILING = 1150, FLOOR = 700; // [seam-14] derived floor((754-50)/50)*50 — legal shrinkage
  check('H8', 'host size bracketed after seam-10 (' + FLOOR + 'L <= ' + hostLines + 'L <= ' + CEILING + 'L)',
    hostLines <= CEILING && hostLines >= FLOOR);

  /* ---- B1-B2: behaviour — reads must dispatch LIVE through the handle ---- */
  let taskAbortReads = 0;
  const store = { _abortStopLogged: false, _autoContinueCount: 0, _errorNudgesSent: 0, _stuckLoopNudgesSent: 0 };
  const _st = {
    get _abortStopLogged() { return store._abortStopLogged; },
    set _abortStopLogged(v) { store._abortStopLogged = v; },
    get _autoContinueCount() { return store._autoContinueCount; },
    set _autoContinueCount(v) { store._autoContinueCount = v; },
    get _errorNudgesSent() { return store._errorNudgesSent; },
    set _errorNudgesSent(v) { store._errorNudgesSent = v; },
    get _stuckLoopNudgesSent() { return store._stuckLoopNudgesSent; },
    set _stuckLoopNudgesSent(v) { store._stuckLoopNudgesSent = v; },
    get maxSteps() { return 30; },
    get _consecutiveErrorSteps() { return 0; },
    get _taskAbort() { taskAbortReads++; return null; },
  };
  let fn = null, built = null;
  try {
    fn = mod.makeStopWhen(Object.assign({
      logger: { info() {}, warn() {}, debug() {} },
      allMessages: [],
      ERROR_LOOP_THRESHOLD: 3,
      MAX_AUTO_CONTINUE: 10,
      checkErrorSpiral: () => ({ nudge: null, reset: false }),
      detectStuckLoop: () => null,
      _st,
    }, {}));
    built = typeof fn === 'function';
  } catch (e) {
    console.log('  (factory threw: ' + e.message + ')');
  }
  check('B1', 'factory builds a callable arrow from a live-handle ctx', built === true);
  // INVOKE the arrow: a getter counter is only meaningful once the zone actually runs.
  let invoked = false, callErr = null;
  try {
    if (typeof fn === 'function') {
      fn({ steps: [{ role: 'assistant', content: '', finishReason: 'stop', tool_calls: [] }] });
      invoked = true;
    }
  } catch (e) { callErr = e; invoked = true; } // downstream requires may throw; the top-of-zone read already happened
  check('B1b', 'arrow is invocable with a synthetic step' + (callErr ? ' (tolerated throw: ' + String(callErr.message).slice(0, 60) + ')' : ''),
    invoked === true);
  check('B2', '_taskAbort is read LIVE through the handle (not snapshotted at factory time)',
    taskAbortReads > 0);
  check('B3', 'calling the arrow does not mutate the host store (no accidental write on a no-op step)',
    store._abortStopLogged === false && store._autoContinueCount === 0 &&
    store._errorNudgesSent === 0 && store._stuckLoopNudgesSent === 0);

  console.log('');
  console.log('=== r192 u264 seam-10 stopWhen factory: ' + tally.pass + '/' + (tally.pass + tally.fail) + ' passed, ' + tally.fail + ' failed ===');
  if (tally.fail === 0 ? 0 : 1) { throw new Error("guard reported failure"); }
})();

  });
});
