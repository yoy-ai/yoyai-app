'use strict';
/**
 * Chat Link — Pre-upload LOCAL gate  (W172 / change 0007)
 * ---------------------------------------------------------------
 * WHY THIS EXISTS
 *   `deploy-gate.js` answers "is the live site the code in this repo?" — but
 *   today it is only called AFTER `wrangler pages deploy` has already pushed
 *   bytes to production (deploy.js step 3 VERIFY). That ordering has two
 *   consequences measured in W169–W171:
 *
 *     1. A locally inconsistent artifact is uploaded FIRST and judged SECOND.
 *        Anything the gate would have caught (stale `?v=` stamp, `_headers`
 *        regression, a marker that cannot exist) reaches phones before anyone
 *        sees red. On a no-cache HTML + 4h-TTL asset setup that is 4 hours of
 *        a broken phone build.
 *     2. Detection depended on a human remembering to run the gate at all.
 *        W167 reported "IN SYNC exit=0" while production was drifted, because
 *        the only gate that ever ran was the one a person typed.
 *
 *   So the gate must run BEFORE the upload, on the LOCAL tree only, and it
 *   must be FAIL-CLOSED: anything that is not a clean "LOCAL_ONLY exit 0" —
 *   including the gate crashing, timing out, or printing something we cannot
 *   parse — blocks the upload. "I could not verify" is not "verified".
 *
 * CONTRACT
 *   runLocalGate(opts) -> {
 *     allowed   boolean   // may the upload proceed?
 *     blocked   boolean   // !allowed
 *     reason    'OK' | 'LOCAL_DRIFT' | 'GATE_ERROR' | 'GATE_UNUSABLE' | 'ALLOWED_BY_FLAG'
 *     exitCode  number|null
 *     verdict   string|null    // LOCAL_ONLY / DRIFT / ERROR / null
 *     failed    [{id,name,detail,remedy}]
 *     errored   [{id,name,detail,remedy}]
 *     checks    array     // raw gate checks (for the JSON report)
 *     durationMs, gatePath, forced
 *   }
 *
 *   opts = { gatePath, nodeBin, cwd, timeoutMs, allowDrift }
 *
 * NOTE ON --skip-gate
 *   `deploy.js --skip-gate` deliberately means "I accept that I cannot prove
 *   the *live* site afterwards". It must NOT silently disable this check,
 *   which needs no network and no credentials. The escape hatch for this gate
 *   is the separate, louder `--allow-local-drift`.
 */

const { spawnSync } = require('child_process');
const path = require('path');

const DEFAULT_TIMEOUT_MS = 60 * 1000;
const DEFAULT_GATE = path.join(__dirname, 'deploy-gate.js');

// Actionable text per check id. A red check with no next step is just noise.
const REMEDY = {
  C1: 'deploy/chat-web/_headers must declare "Cache-Control: no-cache" for /sw.js, /chat.js and /index.html',
  C0: 'a REQUIRED_LIVE_MARKERS needle is absent from the LOCAL artifact — the gate is demanding a symbol the bundle can never contain; fix the marker list, not the artifact',
  C6: 'node scripts/chat-link-rig/stamp-assets.js   # re-stamp, then re-run the pre-flight gate',
  C7: 'node scripts/chat-link-rig/stamp-assets.js --check   # (change 0005) names which of the six stamp points drifted',
  C7s: 'the stamper still hashes the raw sw.js (self-referential id) — apply change 0005',
  NET: 'network check — must never run in pre-flight mode',
};

function remedyFor(id) {
  return REMEDY[id] || 'see the check detail; re-run: node scripts/chat-link-rig/deploy-gate.js --offline';
}

function toRows(list) {
  return (list || []).map((c) => ({
    id: c.id,
    name: c.name,
    detail: c.detail,
    remedy: remedyFor(c.id),
  }));
}

/**
 * Tolerate chatter around the JSON payload (wrangler warnings, deprecation
 * notices). We accept only a payload that self-identifies as our gate, so a
 * random JSON blob can never be mistaken for a green gate.
 */
function parseGateJson(stdout) {
  const text = String(stdout || '').trim();
  if (!text) return null;
  const starts = [];
  starts.push(text.lastIndexOf('\n{'));
  starts.push(text.indexOf('{'));
  for (const s of starts) {
    if (s < 0) continue;
    const slice = text.slice(s === 0 ? 0 : s + (text[s] === '\n' ? 1 : 0));
    try {
      const payload = JSON.parse(slice);
      if (payload && payload.gate === 'chat-link-deploy') return payload;
    } catch (e) {
      /* try the next anchor */
    }
  }
  return null;
}

function result(extra) {
  const allowed = !!extra.allowed;
  return {
    allowed,
    blocked: !allowed,
    reason: extra.reason,
    exitCode: typeof extra.exitCode === 'number' ? extra.exitCode : null,
    verdict: extra.verdict || null,
    failed: extra.failed || [],
    errored: extra.errored || [],
    checks: extra.checks || [],
    durationMs: extra.durationMs || 0,
    gatePath: extra.gatePath || null,
    forced: !!extra.forced,
    note: extra.note || null,
  };
}

function runLocalGate(opts) {
  opts = opts || {};
  const gatePath = opts.gatePath || DEFAULT_GATE;
  const nodeBin = opts.nodeBin || process.execPath;
  const cwd = opts.cwd || process.cwd();
  const timeoutMs = opts.timeoutMs || DEFAULT_TIMEOUT_MS;
  const startedAt = Date.now();

  let run;
  try {
    run = spawnSync(nodeBin, [gatePath, '--offline', '--json'], {
      cwd,
      encoding: 'utf8',
      timeout: timeoutMs,
      env: Object.assign({}, process.env, { NO_COLOR: '1' }),
    });
  } catch (err) {
    return result({
      allowed: false,
      reason: 'GATE_UNUSABLE',
      gatePath,
      durationMs: Date.now() - startedAt,
      note: 'spawn threw: ' + String((err && err.message) || err),
    });
  }

  const durationMs = Date.now() - startedAt;

  if (run.error) {
    const code = run.error.code || 'SPAWN_ERROR';
    const timedOut = code === 'ETIMEDOUT';
    return result({
      allowed: false,
      reason: 'GATE_UNUSABLE',
      gatePath,
      durationMs,
      note: timedOut
        ? 'gate exceeded ' + timeoutMs + 'ms and was killed — treated as BLOCKED (fail-closed)'
        : 'gate could not be executed (' + code + ') — treated as BLOCKED (fail-closed)',
    });
  }

  const payload = parseGateJson(run.stdout);
  const stderrTail = String(run.stderr || '').trim().split('\n').slice(-3).join(' | ');

  if (!payload) {
    return result({
      allowed: false,
      reason: 'GATE_UNUSABLE',
      exitCode: typeof run.status === 'number' ? run.status : null,
      gatePath,
      durationMs,
      note:
        'gate produced no parseable payload (exit ' + run.status + ')' +
        (stderrTail ? ' — stderr: ' + stderrTail : ''),
    });
  }

  const failed = toRows(payload.checks.filter((c) => c.status === 'FAIL'));
  const errored = toRows(payload.checks.filter((c) => c.status === 'ERROR'));

  if (run.status === 0) {
    return result({
      allowed: true,
      reason: 'OK',
      exitCode: 0,
      verdict: payload.verdict,
      checks: payload.checks,
      gatePath,
      durationMs,
    });
  }

  const reason = run.status === 1 ? 'LOCAL_DRIFT' : 'GATE_ERROR';

  if (opts.allowDrift) {
    return result({
      allowed: true,
      forced: true,
      reason: 'ALLOWED_BY_FLAG',
      exitCode: typeof run.status === 'number' ? run.status : null,
      verdict: payload.verdict,
      failed,
      errored,
      checks: payload.checks,
      gatePath,
      durationMs,
      note: '--allow-local-drift given: uploading an artifact the gate just failed (' + payload.verdict + ')',
    });
  }

  return result({
    allowed: false,
    reason,
    exitCode: typeof run.status === 'number' ? run.status : null,
    verdict: payload.verdict,
    failed,
    errored,
    checks: payload.checks,
    gatePath,
    durationMs,
  });
}

/** Lines to print when the upload is blocked. Always names a next step. */
function formatGateFailure(res) {
  const out = [];
  const headline =
    res.reason === 'LOCAL_DRIFT'
      ? 'local artifact is internally inconsistent — upload refused'
      : res.reason === 'GATE_ERROR'
        ? 'local gate reported an ERROR it could not resolve — upload refused (fail-closed)'
        : 'local gate could not be trusted — upload refused (fail-closed)';
  out.push('\u274C local gate: ' + headline);
  if (res.verdict) out.push('   verdict=' + res.verdict + '  exit=' + res.exitCode);
  for (const c of res.failed) out.push('   FAIL ' + c.id + ' ' + c.name + '\n        ' + c.detail + '\n        fix: ' + c.remedy);
  for (const c of res.errored) out.push('   ERROR ' + c.id + ' ' + c.name + '\n        ' + c.detail + '\n        fix: ' + c.remedy);
  if (res.note) out.push('   ' + res.note);
  out.push('   nothing was uploaded. Emergency override: --allow-local-drift (say so out loud when you use it)');
  return out;
}

/** One line when the pre-flight is green. */
function formatGateSuccess(res) {
  if (res.forced) {
    return '\u26A0\uFE0F  local gate: BYPASSED by --allow-local-drift (gate said ' + res.verdict + ')';
  }
  const ids = (res.checks || [])
    .filter((c) => c.status === 'PASS')
    .map((c) => c.id)
    .join(',');
  return (
    '\u2705 local gate: ' + (res.verdict || 'LOCAL_ONLY') +
    ' (' + (ids || 'no checks') + ') in ' + res.durationMs + 'ms — safe to upload'
  );
}

module.exports = {
  runLocalGate,
  formatGateFailure,
  formatGateSuccess,
  parseGateJson,
  remedyFor,
  DEFAULT_TIMEOUT_MS,
};
