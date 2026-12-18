'use strict';
/**
 * Chat Link — Connection-Diagnostics gate as a PRE-UPLOAD blocker (W182 / C9g)
 * ---------------------------------------------------------------------------
 * WHY THIS EXISTS
 *   W181 (C9f) built `conn-diag-gate.js`: a real gate that proves the phone's
 *   error card still measures itself (11 assertions, mutation-tested 8/8).
 *   It was, however, only something a human remembered to type:
 *
 *       node scripts/chat-link-rig/conn-diag-gate.js     # if you feel like it
 *
 *   W167 already learned this lesson on the deploy gate — "detection depended
 *   on a human remembering to run the gate at all". W181 then produced the
 *   same lesson again, four waves running: W177/W178/W179/W180 each shipped a
 *   check that silently stopped counting while the screen stayed green.
 *
 *   So the gate must sit INSIDE `deploy.js`, between the local gate and the
 *   upload. A regression in the card's honesty then cannot be deployed by
 *   anyone who is in a hurry — which is the only condition that matters.
 *
 * FAIL-CLOSED CONTRACT (mirrors preflight-gate.js deliberately)
 *   runConnDiagGate(opts) -> {
 *     allowed, blocked,
 *     reason    'OK' | 'REGRESSION' | 'GATE_ERROR' | 'GATE_UNUSABLE'
 *               | 'INCONSISTENT_TALLY' | 'CHECK_SHORTFALL' | 'ALLOWED_BY_FLAG',
 *     exitCode, verdict, tally,
 *     failed    [{id, detail}],
 *     checks    [...],
 *     durationMs, gatePath, target, forced, note
 *   }
 *
 *   Anything that is not a clean, self-consistent PASS blocks the upload:
 *     - the gate crashes, times out, or cannot be spawned   -> GATE_ERROR
 *     - stdout is not JSON, or not OUR JSON                 -> GATE_UNUSABLE
 *     - exit code outside {0,1} (2 = the gate itself broke) -> GATE_ERROR
 *     - exit 0 but verdict/FAIL disagree                    -> REGRESSION
 *     - declared tally disagrees with a recount of `checks` -> INCONSISTENT_TALLY
 *     - a known check id is missing, or PASS count dropped  -> CHECK_SHORTFALL
 *
 *   The last two rules are the whole point. A gate that stops counting while
 *   printing PASS is exactly the bug this mission keeps finding — so the
 *   wrapper recounts the tally itself instead of trusting `tally`.
 *
 * NOTE ON --skip-gate
 *   `deploy.js --skip-gate` means "I accept that I cannot prove the LIVE site
 *   afterwards". It must NOT silently disable this check: this one needs no
 *   network, no credentials and no deploy at all. The separate, louder
 *   `--allow-conn-regression` is the only way past it.
 */

const { spawnSync } = require('child_process');
const path = require('path');

const DEFAULT_TIMEOUT_MS = 60 * 1000;
const DEFAULT_GATE = path.join(__dirname, 'conn-diag-gate.js');

// We accept only a payload that self-identifies as this gate, so an unrelated
// JSON blob (wrangler noise, a future gate) can never be mistaken for green.
const GATE_ID = 'conn-diag-gate';

// W181 shipped G0..G10 (11 assertions) + INFO rows. The wrapper refuses to
// trust a green run that has FEWER assertions than the gate had when it was
// wired up: that is the silent-shortfall signature. Adding checks is fine
// (PASS grows); losing one is a block, and a human must update this constant
// consciously.
const EXPECTED_CHECK_IDS = ['G0', 'G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'G9', 'G10'];
const MIN_PASS = EXPECTED_CHECK_IDS.length;

const ALLOWED_STATUS = new Set(['PASS', 'FAIL', 'INFO']);

/**
 * Tolerate chatter around the JSON payload (deprecation warnings on stderr are
 * ignored; stdout may carry a banner before the payload). We scan from the last
 * '{' backwards until a payload self-identifies as ours.
 */
function parseGateJson(stdout) {
  const text = String(stdout || '').trim();
  if (!text) return null;
  const anchors = [];
  for (let i = text.indexOf('{'); i >= 0; i = text.indexOf('{', i + 1)) anchors.push(i);
  anchors.reverse(); // prefer the last (outermost payload) first
  for (const start of anchors) {
    try {
      const payload = JSON.parse(text.slice(start));
      if (payload && payload.gate === GATE_ID) return payload;
    } catch (e) {
      /* try the next anchor */
    }
  }
  return null;
}

/**
 * Shape validation. Deliberately strict: a payload we cannot read as
 * check-by-check evidence is not evidence.
 */
function validatePayload(payload) {
  const problems = [];
  if (!payload || typeof payload !== 'object') {
    return { ok: false, problems: ['payload is not an object'] };
  }
  if (!Array.isArray(payload.checks) || payload.checks.length === 0) {
    problems.push('payload.checks is missing or empty — a gate that ran no checks cannot be green');
  }
  if (!payload.tally || typeof payload.tally !== 'object') {
    problems.push('payload.tally is missing');
  }
  if (typeof payload.verdict !== 'string') problems.push('payload.verdict is missing');
  if (typeof payload.exit !== 'number') problems.push('payload.exit is missing or not a number');
  if (problems.length) return { ok: false, problems };

  for (let i = 0; i < payload.checks.length; i++) {
    const c = payload.checks[i];
    if (!c || typeof c.id !== 'string' || !ALLOWED_STATUS.has(c.status)) {
      problems.push(
        'checks[' + i + '] has no usable id/status (' +
          JSON.stringify(c && c.status) + ') — illegal status is treated as a failure of the gate itself'
      );
    }
  }
  return { ok: problems.length === 0, problems };
}

/** Recount the tally from `checks` ourselves. Never trust the self-report. */
function recount(checks) {
  const t = { PASS: 0, FAIL: 0, INFO: 0 };
  for (const c of checks || []) {
    if (c && ALLOWED_STATUS.has(c.status)) t[c.status]++;
  }
  return t;
}

function shape(opts, extra) {
  const allowed = !!extra.allowed;
  return {
    allowed,
    blocked: !allowed,
    reason: extra.reason,
    exitCode: typeof extra.exitCode === 'number' ? extra.exitCode : null,
    verdict: extra.verdict || null,
    tally: extra.tally || null,
    failed: extra.failed || [],
    checks: extra.checks || [],
    durationMs: extra.durationMs || 0,
    gatePath: opts && opts.gatePath ? opts.gatePath : DEFAULT_GATE,
    target: extra.target || (opts && opts.target) || null,
    forced: !!extra.forced,
    note: extra.note || null,
  };
}

function runConnDiagGate(opts) {
  opts = opts || {};
  const gatePath = opts.gatePath || DEFAULT_GATE;
  const nodeBin = opts.nodeBin || process.execPath;
  const cwd = opts.cwd || process.cwd();
  const timeoutMs = opts.timeoutMs || DEFAULT_TIMEOUT_MS;
  const allowRegression = !!opts.allowRegression;
  const startedAt = Date.now();

  const args = [gatePath, '--json'];
  if (opts.target) args.push('--target=' + opts.target);

  let run;
  try {
    run = spawnSync(nodeBin, args, {
      cwd,
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (err) {
    return shape(opts, {
      allowed: false,
      reason: 'GATE_ERROR',
      durationMs: Date.now() - startedAt,
      note: 'spawn threw: ' + (err && err.message ? err.message : String(err)),
    });
  }

  const elapsed = Date.now() - startedAt;

  // A spawn that never started (ENOENT, EACCES) or a killed child is "I could
  // not verify", which is not "verified".
  if (!run || run.error || run.signal) {
    return shape(opts, {
      allowed: false,
      reason: 'GATE_ERROR',
      exitCode: run && typeof run.status === 'number' ? run.status : null,
      durationMs: elapsed,
      note: run && run.error
        ? 'cannot run gate: ' + run.error.message
        : 'gate was killed by signal ' + (run && run.signal),
    });
  }

  const exitCode = typeof run.status === 'number' ? run.status : null;
  const payload = parseGateJson(run.stdout);

  if (exitCode !== null && exitCode !== 0 && exitCode !== 1) {
    return shape(opts, {
      allowed: false,
      reason: 'GATE_ERROR',
      exitCode,
      durationMs: elapsed,
      note:
        exitCode === 2
          ? 'gate exited 2 — the gate itself could not evaluate the artifact (fail-closed)'
          : 'gate exited ' + exitCode,
    });
  }

  if (!payload) {
    const errTail = String(run.stderr || '')
      .trim()
      .split('\n')
      .filter(Boolean)
      .slice(-4)
      .join(' | ');
    // A gate that CRASHES and a gate that prints garbage are different diagnoses
    // for whoever is awake at 3am. MEASURED in W182 (C9g): deleting the gate file
    // makes node itself exit 1 with "Cannot find module" on stderr — there is no
    // ENOENT spawn error at all, because the thing we spawn is node, not the
    // gate. The first version of this wrapper therefore reported
    // "could not parse JSON", which is true and useless. Classify on the exit
    // code and keep the stderr tail so the operator sees what actually broke.
    const crashed = exitCode !== 0;
    return shape(opts, {
      allowed: false,
      reason: crashed ? 'GATE_ERROR' : 'GATE_UNUSABLE',
      exitCode,
      durationMs: elapsed,
      note: crashed
        ? 'the gate did not produce evidence (exit ' + exitCode + ')' +
          (errTail ? ' — stderr: ' + errTail : ' — no stderr, no stdout')
        : 'could not parse a ' + GATE_ID + ' JSON payload from stdout (exit 0 but stdout was not our JSON)',
    });
  }

  const v = validatePayload(payload);
  if (!v.ok) {
    return shape(opts, {
      allowed: false,
      reason: 'GATE_UNUSABLE',
      exitCode,
      verdict: payload.verdict,
      durationMs: elapsed,
      note: v.problems.join('; '),
      checks: Array.isArray(payload.checks) ? payload.checks : [],
    });
  }

  const counted = recount(payload.checks);
  const declared = {
    PASS: Number(payload.tally.PASS) || 0,
    FAIL: Number(payload.tally.FAIL) || 0,
    INFO: Number(payload.tally.INFO) || 0,
  };
  const failed = payload.checks
    .filter((c) => c.status === 'FAIL')
    .map((c) => ({ id: c.id, detail: c.detail }));

  // (1) the gate's own arithmetic must survive a recount
  const drift = [];
  for (const k of ['PASS', 'FAIL', 'INFO']) {
    if (declared[k] !== counted[k]) drift.push(k + ' declared ' + declared[k] + ' but checks show ' + counted[k]);
  }
  if (drift.length) {
    return shape(opts, {
      allowed: false,
      reason: 'INCONSISTENT_TALLY',
      exitCode,
      verdict: payload.verdict,
      tally: declared,
      failed,
      checks: payload.checks,
      durationMs: elapsed,
      note: drift.join('; ') + ' — the gate stopped counting; this is the bug class the gate exists to catch',
    });
  }

  // (2) exit code, verdict and tally must all agree
  const disagree = [];
  if (exitCode === 1 && payload.verdict === 'PASS') disagree.push('exit 1 but verdict PASS');
  if (exitCode === 0 && payload.verdict !== 'PASS') disagree.push('exit 0 but verdict ' + payload.verdict);
  if (payload.verdict === 'PASS' && declared.FAIL > 0) disagree.push('verdict PASS but FAIL=' + declared.FAIL);
  if (payload.verdict !== 'PASS' && declared.FAIL === 0) disagree.push('verdict ' + payload.verdict + ' but FAIL=0');
  if (disagree.length) {
    return shape(opts, {
      allowed: false,
      reason: 'REGRESSION',
      exitCode,
      verdict: payload.verdict,
      tally: declared,
      failed,
      checks: payload.checks,
      durationMs: elapsed,
      note: 'gate self-contradicts: ' + disagree.join('; '),
    });
  }

  // (3) silent shortfall: a known assertion vanished, or PASS count dropped.
  // ONLY when nothing actually FAILED. A genuine red (FAIL>0) necessarily pushes
  // PASS below MIN_PASS, and reporting that as CHECK_SHORTFALL ("an assertion
  // vanished") would hide the real diagnosis — MEASURED in W182: test 9 expected
  // REGRESSION and got CHECK_SHORTFALL. Order the diagnoses by specificity.
  const ids = new Set(payload.checks.map((c) => c.id));
  const missing = EXPECTED_CHECK_IDS.filter((id) => !ids.has(id));
  if (counted.FAIL === 0 && (missing.length || counted.PASS < MIN_PASS)) {
    return shape(opts, {
      allowed: false,
      reason: 'CHECK_SHORTFALL',
      exitCode,
      verdict: payload.verdict,
      tally: declared,
      failed,
      checks: payload.checks,
      durationMs: elapsed,
      note:
        (missing.length ? 'missing assertion(s): ' + missing.join(', ') + '. ' : '') +
        'PASS=' + counted.PASS + ' but at least ' + MIN_PASS + ' were expected when this gate was wired into deploy. ' +
        'A shorter green run is the regression, not the proof.',
    });
  }

  // (4) genuine red
  if (payload.verdict !== 'PASS' || declared.FAIL > 0) {
    return shape(opts, {
      allowed: allowRegression,
      reason: allowRegression ? 'ALLOWED_BY_FLAG' : 'REGRESSION',
      exitCode,
      verdict: payload.verdict,
      tally: declared,
      failed,
      checks: payload.checks,
      durationMs: elapsed,
      forced: allowRegression,
      note: allowRegression
        ? '--allow-conn-regression: shipping a card that can no longer explain every failure'
        : 'the error card got quieter — a failure it cannot describe is a failure Boss cannot act on',
    });
  }

  return shape(opts, {
    allowed: true,
    reason: 'OK',
    exitCode,
    verdict: payload.verdict,
    tally: declared,
    checks: payload.checks,
    durationMs: elapsed,
    target: payload.target || null,
  });
}

function formatConnGateFailure(res) {
  const out = [];
  out.push('connection-diagnostics gate BLOCKED the upload (' + res.reason + ')');
  if (res.note) out.push('  ' + res.note);
  if (res.target) out.push('  target: ' + res.target);
  if (res.failed && res.failed.length) {
    out.push('  failing assertion(s):');
    for (const f of res.failed) out.push('    FAIL ' + f.id + '  ' + f.detail);
  }
  out.push('  reproduce: node scripts/chat-link-rig/conn-diag-gate.js');
  out.push('  ship anyway (loud): node scripts/chat-link-rig/deploy.js --allow-conn-regression');
  return out;
}

function formatConnGateSuccess(res) {
  const t = res.tally || { PASS: 0, FAIL: 0, INFO: 0 };
  return (
    'conn-diag PASS ' + t.PASS + ' · FAIL ' + t.FAIL + ' · INFO ' + t.INFO +
    ' (' + res.durationMs + 'ms)' + (res.forced ? ' [forced]' : '')
  );
}

module.exports = {
  runConnDiagGate,
  parseGateJson,
  validatePayload,
  recount,
  formatConnGateFailure,
  formatConnGateSuccess,
  DEFAULT_GATE,
  GATE_ID,
  EXPECTED_CHECK_IDS,
  MIN_PASS,
};
