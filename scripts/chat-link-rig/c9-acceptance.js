#!/usr/bin/env node
/**
 * C9 ACCEPTANCE — Chat Link / Track Link 全打通 (mission m-chatlink-rnd-20261024)
 * =============================================================================
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * W208 ran the six deploy gates by hand, one at a time, and then said:
 *   "C9 驗收必須新增：Pages 顯示的 commit 要能在 origin 解析得到" (F2)
 *   "live-diag-audit 須由 SILENT→EXPLAINABLE、live-blob-lineage 須由
 *    OUT_OF_BAND→LINEAGE_COMMITTED、stamp-provenance 須由 FOREIGN_STAMP→
 *    PROVENANCE_OK" (F3/F6)
 * Nothing turned those words into something executable. Every heartbeat re-ran
 * them by hand, and a hand-run acceptance list is exactly how a deploy gets
 * called "done" on a subset of its own criteria.
 *
 * This runner is the acceptance list as code: ONE command, TEN checks, ONE
 * verdict, exit 0 only when every check is green. It is deliberately built so
 * that it CANNOT be green today — the live tree is a mix-and-match orphan
 * (W208 F6), so running it now must report C9_BLOCKED. A runner that goes green
 * before the deploy would be measuring the wrong thing.
 *
 * It never deploys. It never pushes. It reads repo state, reads the live origin,
 * and decides whether a deployment that already happened is acceptable.
 *
 * USAGE
 *   node scripts/chat-link-rig/c9-acceptance.js
 *   node scripts/chat-link-rig/c9-acceptance.js --expect-commit=<sha>
 *   node scripts/chat-link-rig/c9-acceptance.js --live-dir=<capture>      # reuse a capture
 *   node scripts/chat-link-rig/c9-acceptance.js --json                    # machine-readable
 *
 * EXIT
 *   0  C9_READY      every check green
 *   1  C9_BLOCKED    at least one check red (each named in the report)
 *   2  usage error   (never treated as a verdict — see W208 F7)
 *
 * @module scripts/chat-link-rig/c9-acceptance
 */

'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ORIGIN = 'https://chat.yoyai.io';
const RIG = 'scripts/chat-link-rig';

/**
 * The six gates, as "which verdict token means pass".
 *
 * Do NOT match a regex against the whole output. W209 self-caught: the first
 * draft of this file expected /VERDICT:\s*IN_SYNC/ and every gate looks like it
 * prints "VERDICT: X" — but live-blob-lineage prints "VERDICT OUT_OF_BAND"
 * (space, no colon), so its correct OUT_OF_BAND verdict was mis-read as
 * "NO_VERDICT_LINE", i.e. a measurement failure instead of a finding. Compare
 * the token, and take each gate's pass token from its own VERDICT enum.
 */
const GATES = [
  { id: 'dirty-tree-guard', script: 'dirty-tree-guard.js', argv: [], pass: ['CLEAN'] },
  { id: 'stamp-provenance', script: 'stamp-provenance.js', argv: ['--dir=deploy/chat-web'], pass: ['PROVENANCE_OK'] },
  { id: 'sw-convergence', script: 'sw-convergence.js', argv: [], pass: ['IN_SYNC'] },
  { id: 'live-diag-audit', script: 'live-diag-audit.js', argv: [], pass: ['EXPLAINABLE'] },
  { id: 'live-blob-lineage', script: 'live-blob-lineage.js', argv: [], pass: ['LINEAGE_COMMITTED'] },
  { id: 'pages-deploy-lineage', script: 'pages-deploy-lineage.js', argv: [], pass: ['REPRODUCIBLE'] },
];

/**
 * Both spellings are in use in this rig: "VERDICT: CLEAN" and "VERDICT OUT_OF_BAND".
 * One regex, so no gate can be mis-classified on punctuation alone.
 */
const VERDICT_RE = /VERDICT[:\s]\s*([A-Z][A-Z_]+)/;

/** Assets the phone actually receives. `index.html` needs -L: bare path 308s to 0 bytes (W208 F8). */
const ASSETS = [
  { name: 'sw.js', url: '/sw.js' },
  { name: 'chat.js', url: '/chat.js' },
  { name: 'strings.js', url: '/strings.js' },
  { name: 'index.html', url: '/', follow: true },
  { name: 'buildid.txt', url: '/buildid.txt' },
  { name: 'manifest.json', url: '/manifest.json' },
];

// ── helpers ─────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const out = { json: false, liveDir: null, expectCommit: null, repo: null, keep: false };
  for (const a of argv.slice(2)) {
    if (a === '--json') out.json = true;
    else if (a === '--keep') out.keep = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else if (a.startsWith('--live-dir=')) out.liveDir = a.slice('--live-dir='.length);
    else if (a.startsWith('--expect-commit=')) out.expectCommit = a.slice('--expect-commit='.length);
    else if (a.startsWith('--repo=')) out.repo = a.slice('--repo='.length);
    else return { error: `unknown argument: ${a}` };
  }
  return out;
}

function git(repo, args) {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function gitOk(repo, args) {
  try {
    git(repo, args);
    return true;
  } catch {
    return false;
  }
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * Capture the live origin into `dir`.
 * Two things learned the hard way and encoded here:
 *   1. index.html must be fetched with -L, or you get 308 + 0 bytes (W208 F8).
 *   2. a cache-buster on buildid.txt is useless if you then trust the etag —
 *      measure the BODY, not the header (W207 F3).
 */
function captureLive(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const captured = [];
  for (const asset of ASSETS) {
    const target = path.join(dir, asset.name);
    const args = ['-sS', '--max-time', '30', '-o', target];
    if (asset.follow) args.push('-L');
    args.push(`${ORIGIN}${asset.url}`);
    try {
      execFileSync('curl', args, { stdio: ['ignore', 'pipe', 'pipe'] });
      const bytes = fs.readFileSync(target);
      captured.push({ name: asset.name, bytes: bytes.length, sha256: sha256(bytes).slice(0, 12) });
    } catch (err) {
      captured.push({ name: asset.name, bytes: 0, sha256: null, error: String(err.message || err).slice(0, 120) });
    }
  }
  return captured;
}

/**
 * Run one gate and classify its output.
 *
 * The verdict LINE is authoritative; the exit code is not. W209 self-caught the
 * bug in the first draft: it treated "exit 2" as a usage error and nothing else,
 * because W208 F7 established that usage errors exit 2. But pages-deploy-lineage
 * maps its own UNMEASURABLE verdict to exit 2 as well (EXIT[VERDICT.UNMEASURABLE]
 * = 2), so a wrangler failure inside that gate was being reported as "my argv was
 * wrong". Both are failures, but only one of them is my mistake, and calling a
 * real measurement failure a usage error would let a red gate be dismissed.
 *
 * Rule: if the output carries a verdict token, that token decides. "exit 2 with
 * no verdict line" is the only shape that means usage error.
 */
function runGate(repo, gate, extraArgv) {
  const scriptPath = path.join(repo, RIG, gate.script);
  if (!fs.existsSync(scriptPath)) {
    return { id: gate.id, verdict: 'MISSING', exit: null, ok: false, detail: `${RIG}/${gate.script} not found`, output: '' };
  }
  let output = '';
  let exit = 0;
  try {
    output = execFileSync(process.execPath, [scriptPath, ...gate.argv, ...extraArgv], {
      encoding: 'utf8',
      cwd: repo,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    exit = typeof err.status === 'number' ? err.status : null;
    output = `${err.stdout || ''}${err.stderr || ''}`;
  }

  const m = VERDICT_RE.exec(output);

  if (!m) {
    if (exit === 2) {
      return { id: gate.id, verdict: 'USAGE_ERROR', exit, ok: false, detail: 'exit 2 with no verdict line = usage error (W208 F7)', output: output.slice(0, 400) };
    }
    if (exit === null) {
      return { id: gate.id, verdict: 'CRASHED', exit, ok: false, detail: 'gate died without a verdict line', output: output.slice(0, 400) };
    }
    return { id: gate.id, verdict: 'NO_VERDICT_LINE', exit, ok: false, detail: 'output had no VERDICT line', output: output.slice(0, 400) };
  }

  const verdict = m[1];
  const passList = gate.pass || [];
  const ok = passList.includes(verdict);
  // surface the gate's own reason when it prints one
  const reason = /NOTE\s*:\s*(.+)/.exec(output) || /error:\s*(.+)/i.exec(output);
  const detail = `verdict=${verdict}${ok ? '' : ''}${reason ? ` — ${reason[1].trim().slice(0, 160)}` : ''}`;
  return { id: gate.id, verdict, exit, ok, detail, output };
}

/**
 * CHECK 1 — the commit label Pages will print must exist on origin.
 * This is W208 F2, the finding that made "C9 is one command away" false:
 * local main had diverged 34/39 from origin/main and its tip 0043a6313
 * resolved nowhere upstream. A deployment whose Source label cannot be resolved
 * by anyone else is not a deployment you can audit.
 */
function checkOriginResolvable(repo, expectCommit) {
  const id = 'origin-resolvable';
  let sha = expectCommit;
  let shaFrom = 'argv';

  if (!sha) {
    try {
      sha = git(repo, ['rev-parse', 'HEAD']);
      shaFrom = 'HEAD';
    } catch {
      return { id, ok: false, verdict: 'UNMEASURABLE', detail: 'cannot resolve HEAD' };
    }
  }

  if (!gitOk(repo, ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`])) {
    return { id, ok: false, verdict: 'UNRESOLVABLE', detail: `commit ${sha} does not exist locally (from ${shaFrom})` };
  }

  const short = sha.slice(0, 9);
  const onOrigin = gitOk(repo, ['merge-base', '--is-ancestor', sha, 'origin/main']);
  if (!onOrigin) {
    let originTip = 'unknown';
    let counts = 'unknown';
    try {
      originTip = git(repo, ['rev-parse', '--short=9', 'origin/main']);
      counts = git(repo, ['rev-list', '--left-right', '--count', 'origin/main...' + sha]).replace(/\s+/g, '/');
    } catch { /* keep unknowns */ }
    return {
      id,
      ok: false,
      verdict: 'NOT_ON_ORIGIN',
      detail: `${short} (from ${shaFrom}) is not an ancestor of origin/main (${originTip}); origin-only/local-only = ${counts} — Pages Source label would be un-auditable`,
      short,
    };
  }
  return { id, ok: true, verdict: 'ON_ORIGIN', detail: `${short} (from ${shaFrom}) is an ancestor of origin/main`, short };
}

/**
 * CHECK — four-way build-id agreement of the LIVE tree.
 * buildid.txt, sw.js's _BUILD_ID, and index.html's ?v= all name the same build
 * or the staleness protocol can never settle. Measured on the live bytes because
 * that is what the phone sees.
 */
function checkLiveBuildIdSync(liveDir) {
  const id = 'live-buildid-sync';
  const read = (f) => {
    try {
      return fs.readFileSync(path.join(liveDir, f), 'utf8');
    } catch {
      return null;
    }
  };

  const buildidRaw = (read('buildid.txt') || '').trim();
  const sw = read('sw.js') || '';
  const html = read('index.html') || '';
  if (!buildidRaw || !sw || !html) {
    return { id, ok: false, verdict: 'UNMEASURABLE', detail: 'live capture incomplete — cannot compare build ids' };
  }

  const swMatch = /_BUILD_ID\s*=\s*['"`]([^'"`]+)['"`]/.exec(sw);
  const swBuild = swMatch ? swMatch[1] : null;
  const htmlMatch = /chat\.js\?v=([A-Za-z0-9]+)/.exec(html);
  const htmlBuild = htmlMatch ? htmlMatch[1] : null;

  const all = [buildidRaw, swBuild, htmlBuild].filter(Boolean);
  const unique = [...new Set(all)];
  const ok = all.length === 3 && unique.length === 1;
  return {
    id,
    ok,
    verdict: ok ? 'IN_SYNC' : 'DIVERGENT',
    detail: `buildid.txt=${buildidRaw || 'MISSING'} sw._BUILD_ID=${swBuild || 'MISSING'} index?v=${htmlBuild || 'MISSING'} distinct=${unique.length}`,
    values: { buildid: buildidRaw, sw: swBuild, html: htmlBuild },
  };
}

/**
 * CHECK — the phone must be able to explain a failed connect.
 * W208 F4: the live chat.js was 21,305 B smaller than the repo's and lacked
 * _DIAG_EXPECTED_ROWS, _connAdvice, _noteConnectSuccess. That is why Boss gets
 * "QR scanned → nothing happens" with no diagnosis: the code that would say WHY
 * never reached the phone.
 */
function checkDiagnosability(liveDir) {
  const id = 'diagnosability';
  let chat = '';
  try {
    chat = fs.readFileSync(path.join(liveDir, 'chat.js'), 'utf8');
  } catch {
    return { id, ok: false, verdict: 'UNMEASURABLE', detail: 'no live chat.js in capture' };
  }
  const required = ['_DIAG_EXPECTED_ROWS', '_connAdvice', '_noteConnectSuccess', 'diagnostics incomplete'];
  const missing = required.filter((m) => !chat.includes(m));
  return {
    id,
    ok: missing.length === 0,
    verdict: missing.length === 0 ? 'EXPLAINABLE' : 'SILENT',
    detail: missing.length === 0 ? `all ${required.length} diagnostic symbols present` : `absent from shipped bundle: ${missing.join(', ')}`,
    bytes: chat.length,
    sha256: sha256(chat).slice(0, 12),
  };
}

// ── main ────────────────────────────────────────────────────────────────────

function main(argv) {
  const args = parseArgs(argv);

  if (args.error) {
    process.stderr.write(`c9-acceptance: ${args.error}\n`);
    process.stderr.write('usage: c9-acceptance.js [--expect-commit=<sha>] [--live-dir=<dir>] [--json] [--keep]\n');
    return 2;
  }
  if (args.help) {
    process.stdout.write(fs.readFileSync(__filename, 'utf8').split('*/')[0].replace(/^\/\*\*?/, ''));
    return 0;
  }

  const repo = path.resolve(args.repo || path.join(__dirname, '..', '..'));
  const startedAt = new Date().toISOString();

  // live capture: reuse if given, else take a fresh one
  let liveDir = args.liveDir ? path.resolve(args.liveDir) : null;
  let captured = null;
  let tmpDir = null;
  if (!liveDir) {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c9-live-'));
    captured = captureLive(tmpDir);
    liveDir = tmpDir;
  }

  const checks = [];

  // 1. the red line W208 added: is this deployment auditable at all?
  const originCheck = checkOriginResolvable(repo, args.expectCommit);
  checks.push({ group: 'label', ...originCheck });

  // 2-7. the six deploy gates
  for (const gate of GATES) {
    // the lineage gates and the live audit measure the LIVE tree, so point them at the capture
    const extra = ['live-blob-lineage'].includes(gate.id) ? [`--dir=${liveDir}`, `--repo=${repo}`] : [];
    const result = runGate(repo, gate, extra);
    checks.push({ group: 'gate', ...result });
  }

  // 8. the red lines W208 derived from F4/F6
  checks.push({ group: 'live', ...checkDiagnosability(liveDir) });
  checks.push({ group: 'live', ...checkLiveBuildIdSync(liveDir) });

  // 9. stamp provenance of the LIVE bytes must be reproducible, not hand-edited
  const liveStamp = runGate(
    repo,
    { id: 'stamp-provenance(live)', script: 'stamp-provenance.js', argv: [`--dir=${liveDir}`], pass: ['PROVENANCE_OK'] },
    []
  );
  checks.push({ group: 'live', ...liveStamp });

  const blockers = checks.filter((c) => !c.ok);
  const ready = blockers.length === 0;

  const report = {
    check: 'C9_ACCEPTANCE',
    mission: 'm-chatlink-rnd-20261024',
    origin: ORIGIN,
    startedAt,
    repo,
    liveDir,
    head: (() => { try { return git(repo, ['rev-parse', '--short=9', 'HEAD']); } catch { return null; } })(),
    captured,
    checks: checks.map((c) => ({ group: c.group, id: c.id, ok: c.ok, verdict: c.verdict, exit: c.exit ?? null, detail: c.detail })),
    counts: { total: checks.length, green: checks.length - blockers.length, red: blockers.length },
    verdict: ready ? 'C9_READY' : 'C9_BLOCKED',
    blockers: blockers.map((b) => `${b.id}: ${b.verdict} — ${b.detail}`),
  };

  if (args.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    const L = [];
    L.push('');
    L.push('── C9 ACCEPTANCE — Chat Link / Track Link 全打通 ─────────────────');
    L.push(`  mission : ${report.mission}`);
    L.push(`  origin  : ${ORIGIN}`);
    L.push(`  repo    : ${repo}`);
    L.push(`  HEAD    : ${report.head}`);
    L.push(`  at      : ${startedAt}`);
    L.push(`  live    : ${liveDir}`);
    L.push('');
    if (captured) {
      for (const a of captured) {
        L.push(`    captured ${a.name.padEnd(14)} ${String(a.bytes).padStart(7)} B  ${a.sha256 || a.error || ''}`);
      }
      L.push('');
    }
    const groups = { label: 'AUDITABLE LABEL', gate: 'DEPLOY GATES', live: 'WHAT THE PHONE RECEIVES' };
    for (const [g, title] of Object.entries(groups)) {
      const rows = checks.filter((c) => c.group === g);
      if (!rows.length) continue;
      L.push(`  ${title}`);
      for (const c of rows) {
        L.push(`    ${c.ok ? 'PASS' : 'FAIL'}  ${c.id.padEnd(24)} ${String(c.verdict || '').padEnd(18)} ${c.detail}`);
      }
      L.push('');
    }
    L.push(`  ${report.counts.green}/${report.counts.total} green, ${report.counts.red} red`);
    L.push('');
    L.push(`  VERDICT: ${report.verdict} (exit ${ready ? 0 : 1})`);
    if (!ready) {
      L.push('  BLOCKERS:');
      for (const b of report.blockers) L.push(`    - ${b}`);
      L.push('');
      L.push('  A red check is not a reason to re-run this command until it is green.');
      L.push('  Each blocker above names a fact about the tree that is served right now.');
    }
    L.push('──────────────────────────────────────────────────────────────────');
    L.push('');
    process.stdout.write(L.join('\n'));
  }

  if (tmpDir && !args.keep) {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
  } else if (tmpDir) {
    process.stdout.write(`kept live capture at ${tmpDir}\n`);
  }

  return ready ? 0 : 1;
}

if (require.main === module) {
  process.exit(main(process.argv));
}

module.exports = { main, checkOriginResolvable, checkDiagnosability, checkLiveBuildIdSync, captureLive, runGate };
