#!/usr/bin/env node
/**
 * Chat Link — LIVE diagnostic-capability audit (W196 / C9)
 * -------------------------------------------------------
 * Single question: "can the phone that Boss is holding RIGHT NOW still tell him
 * WHY a connection failed?"
 *
 * Why this exists (measured, not theorised — 2026-10-27T03:1xZ)
 *   W178–W181 built a diagnostic card that measures five things and derives its
 *   own advice sentence. W181 wrapped those invariants in conn-diag-gate.js, and
 *   W182 wired that gate into deploy.js BEFORE upload (connGateBeforeUpload).
 *   Both are green. Yet the live phone cannot explain anything:
 *
 *     node conn-diag-gate.js --target=deploy/chat-web/chat.js   -> PASS 11 / FAIL 0, exit 0
 *     node conn-diag-gate.js --target=<live chat.js>            -> PASS 2  / FAIL 8, exit 1
 *
 *   Cause: every gate in the pipeline audits the REPO artifact. Nothing audits
 *   the SHIPPED artifact. deploy-gate.js C4 ("phone-side fix markers are LIVE")
 *   only demands two needles — '[FIX R5-E2E' and 'yoyControl' — and both are
 *   present in the September build. So C4 is green while _DIAG_EXPECTED_ROWS,
 *   _connAdvice, _noteConnectSuccess and 'diagnostics incomplete' are all absent
 *   from live. That is the exact W177–W180 family bug the mission fights: a
 *   check that stops counting while the screen stays green.
 *
 * What this does
 *   Downloads the artifact the phone actually receives (live chat.js), runs the
 *   SAME conn-diag-gate.js against it, and classifies the outcome. It never
 *   reimplements the checks — one implementation, two targets, so the repo gate
 *   and the live audit can never drift apart (W178 applier lesson).
 *
 * Usage
 *   node scripts/chat-link-rig/live-diag-audit.js                 # audit live
 *   node scripts/chat-link-rig/live-diag-audit.js --json          # machine output
 *   node scripts/chat-link-rig/live-diag-audit.js --target=/path  # audit a file
 *   node scripts/chat-link-rig/live-diag-audit.js --allow-regression  # exit 0 anyway
 *
 * Exit codes (three-valued, same discipline as W194 live-fingerprint)
 *   0 = the SHIPPED artifact can still explain a failed connection
 *   1 = the shipped artifact is quieter than the repo (REGRESSION)
 *   2 = could not measure (download failed / gate crashed / unusable JSON)
 *
 * scope.doesNotProve
 *   Source-level invariants only. This does NOT prove the card renders, that a
 *   deploy happened, or that an A2HS install works on iOS. Rendering evidence
 *   lives in evidence/W180/ (real Chrome). A PASS here after a deploy is the
 *   first moment "the phone can explain itself" is a MEASURED claim.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const http = require('http');
const { spawnSync } = require('child_process');

const DEFAULT_BASE = 'https://chat.yoyai.io';
const GATE = path.join(__dirname, 'conn-diag-gate.js');

// The primitives whose absence makes a card silent. Kept here (not imported)
// purely for the human report; the verdict itself comes from conn-diag-gate.
const SILENCE_PRIMITIVES = [
  '_DIAG_EXPECTED_ROWS',
  '_connAdvice',
  '_noteConnectSuccess',
  'diagnostics incomplete',
];

/**
 * Pure: turn a conn-diag-gate JSON report into our three-valued verdict.
 * Never throws on shape surprises — an unreadable report is exit 2, not a PASS.
 */
function summarise(gateJson, meta) {
  const m = meta || {};
  const out = {
    gate: 'live-diag-audit',
    wave: 'W196 (C9)',
    target: m.target || null,
    origin: m.origin || null,
    bytes: typeof m.bytes === 'number' ? m.bytes : null,
    sha256: m.sha256 || null,
    sourceVerdict: null,
    sourceExit: null,
    tally: null,
    exit: 2,
    verdict: 'UNAVAILABLE',
    reason: '',
  };

  if (!gateJson || typeof gateJson !== 'object') {
    out.reason = 'CONTRACT_VIOLATION: conn-diag-gate produced no JSON object';
    return out;
  }

  out.sourceVerdict = typeof gateJson.verdict === 'string' ? gateJson.verdict : null;
  out.sourceExit = typeof gateJson.exit === 'number' ? gateJson.exit : null;
  out.tally = gateJson.tally && typeof gateJson.tally === 'object' ? gateJson.tally : null;

  if (!out.sourceVerdict) {
    out.reason = 'CONTRACT_VIOLATION: report has no verdict string';
    return out;
  }

  // Tally must be self-consistent before any verdict may be trusted. A gate
  // that prints PASS while tallying nothing is the W180 bug, one level up.
  if (out.tally) {
    const p = out.tally.PASS;
    const f = out.tally.FAIL;
    if (typeof p === 'number' && typeof f === 'number' && Array.isArray(gateJson.checks)) {
      const recounted = gateJson.checks.filter((c) => c && c.status === 'FAIL').length;
      if (recounted !== f) {
        out.reason =
          'INCONSISTENT_TALLY: declared FAIL=' + f + ' but ' + recounted + ' checks are FAIL';
        return out;
      }
    }
  }

  if (out.sourceVerdict === 'PASS') {
    out.exit = 0;
    out.verdict = 'EXPLAINABLE';
    out.reason = 'the shipped artifact can still measure itself and name the failure';
    return out;
  }
  if (out.sourceVerdict === 'REGRESSION') {
    out.exit = 1;
    out.verdict = 'SILENT';
    out.reason = 'the shipped artifact got quieter than the repo — Boss cannot be told why it failed';
    return out;
  }

  out.reason = 'CONTRACT_VIOLATION: unknown verdict "' + out.sourceVerdict + '"';
  return out;
}

/** Fetch a URL to a Buffer with a hard timeout. Rejects on non-200. */
function fetchBuffer(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('http:') ? http : https;
    let settled = false;
    const done = (fn, arg) => {
      if (settled) return;
      settled = true;
      fn(arg);
    };
    const req = mod.get(url, { headers: { 'cache-control': 'no-cache' } }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return done(reject, new Error('HTTP ' + res.statusCode + ' from ' + url));
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => done(resolve, Buffer.concat(chunks)));
      res.on('error', (e) => done(reject, e));
    });
    req.setTimeout(typeof timeoutMs === 'number' ? timeoutMs : 20000, () => {
      req.destroy(new Error('timeout after ' + (timeoutMs || 20000) + 'ms fetching ' + url));
    });
    req.on('error', (e) => done(reject, e));
  });
}

function sha256(buf) {
  return require('crypto').createHash('sha256').update(buf).digest('hex');
}

function runGate(targetPath) {
  const r = spawnSync(process.execPath, [GATE, '--json', '--target=' + targetPath], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    timeout: 60000,
  });
  let json = null;
  const raw = r.stdout || '';
  try {
    json = JSON.parse(raw);
  } catch (_) {
    json = null;
    const first = raw.indexOf('{');
    const last = raw.lastIndexOf('}');
    if (first >= 0 && last > first) {
      try {
        json = JSON.parse(raw.slice(first, last + 1));
      } catch (__) {
        json = null;
      }
    }
  }
  return { json, status: r.status, stderr: r.stderr || '' };
}

function humanLines(res, extras) {
  const L = [];
  L.push('');
  L.push('Chat Link — LIVE diagnostic-capability audit (' + res.origin + ')');
  L.push('─'.repeat(78));
  L.push('target : ' + res.target);
  if (res.bytes !== null) L.push('bytes  : ' + res.bytes);
  if (res.sha256) L.push('sha256 : ' + res.sha256.slice(0, 12) + '…');
  L.push('');
  if (extras && extras.silent && extras.silent.length) {
    L.push('absent from the shipped artifact (never reached the phone):');
    for (const s of extras.silent) L.push('  - ' + s);
    L.push('');
  }
  L.push('VERDICT: ' + res.verdict + ' — ' + res.reason);
  if (res.verdict === 'SILENT') {
    L.push('         Do not call any phone-side fix "live" while this is SILENT.');
  }
  L.push('scope  : source-level invariants only — not proof of rendering, deploy or install.');
  L.push('─'.repeat(78));
  return L;
}

async function main(argv) {
  const args = argv || process.argv.slice(2);
  const jsonMode = args.includes('--json');
  const allowRegression = args.includes('--allow-regression');
  const baseArg = args.find((a) => a.startsWith('--base='));
  const targetArg = args.find((a) => a.startsWith('--target='));
  const base = baseArg ? baseArg.split('=').slice(1).join('=') : DEFAULT_BASE;

  let targetPath = null;
  let tmp = null;
  let bytes = null;
  let digest = null;
  const origin = base;

  try {
    if (targetArg) {
      targetPath = targetArg.split('=').slice(1).join('=');
      const buf = fs.readFileSync(targetPath);
      bytes = buf.length;
      digest = sha256(buf);
    } else {
      const url = base.replace(/\/$/, '') + '/chat.js';
      const buf = await fetchBuffer(url, 20000);
      bytes = buf.length;
      digest = sha256(buf);
      tmp = path.join(os.tmpdir(), 'live-diag-audit-' + process.pid + '.js');
      fs.writeFileSync(tmp, buf);
      targetPath = tmp;
    }
  } catch (e) {
    const res = summarise(null, { origin, bytes: null, sha256: null });
    res.target = targetPath || origin + '/chat.js';
    res.reason = 'CANNOT_MEASURE: ' + (e && e.message ? e.message : String(e));
    if (jsonMode) {
      process.stdout.write(JSON.stringify(res, null, 2) + '\n');
    } else {
      process.stdout.write(humanLines(res, null).join('\n') + '\n');
    }
    return 2;
  }

  const g = runGate(targetPath);
  const res = summarise(g.json, { origin, target: targetPath, bytes, sha256: digest });

  if (res.verdict === 'UNAVAILABLE' && g.status === 2) {
    res.reason = res.reason || 'gate could not run (exit 2)';
  }
  if (res.verdict === 'UNAVAILABLE' && !res.reason) {
    res.reason = 'CANNOT_MEASURE: gate produced no usable report';
  }

  // Human extras: which primitives are missing (report only, not the verdict).
  let extras = null;
  if (!jsonMode) {
    try {
      const text = fs.readFileSync(targetPath, 'utf8');
      const silent = SILENCE_PRIMITIVES.filter((p) => text.indexOf(p) === -1);
      extras = { silent };
    } catch (_) {
      extras = null;
    }
  }

  if (jsonMode) {
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
  } else {
    process.stdout.write(humanLines(res, extras).join('\n') + '\n');
  }

  if (tmp) {
    try {
      fs.unlinkSync(tmp);
    } catch (_) {
      /* best effort */
    }
  }

  if (res.exit === 1 && allowRegression) return 0;
  return res.exit;
}

module.exports = { summarise, SILENCE_PRIMITIVES };

if (require.main === module) {
  main()
    .then((code) => process.exit(code))
    .catch((e) => {
      process.stderr.write('live-diag-audit: ' + (e && e.message ? e.message : String(e)) + '\n');
      process.exit(2);
    });
}
