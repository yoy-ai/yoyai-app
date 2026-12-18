#!/usr/bin/env node
/**
 * Chat Link — One-Click Deploy (W6)
 * ---------------------------------------------------------------
 * Problem this kills
 *   On 2026-10-24 the deploy pipeline for https://chat.yoyai.io was found
 *   to be *pure human muscle*: no wrangler.toml, no CI workflow, no npm
 *   deploy script, no Cloudflare credentials on this machine. Someone had
 *   manually uploaded sw.js at some point but never chat.js, so the live
 *   phone PWA sat 3,409 bytes behind the repo while every "fixed" report
 *   was wrong (W5 gate: C2/C3/C4 all FAIL).
 *
 *   W6 turns that into ONE command that either proves the deploy or refuses
 *   to pretend. It never reports success on a deploy it did not verify.
 *
 *   [CHANGE 0008 — W173] The verdict is now derived from EVIDENCE, not from
 *   the exit code. Before 0008, `--dry-run` and `--preflight-only` reached
 *   finish(0) and printed "DEPLOYED + VERIFIED — live site == repo. Safe to
 *   say this fix is live" after uploading nothing at all. A preflight-clean
 *   run now says PREFLIGHT CLEAN and states that the live site was not
 *   touched. `report.verdict` carries {uploaded, verified, live, text} so a
 *   machine consumer cannot be fooled either.
 *
 * What it does
 *   1. PREFLIGHT  — checks the artifact, the fix markers, git state and
 *                   whether credentials exist at all (before touching prod).
 *   2. DEPLOY     — `wrangler pages deploy` of deploy/chat-web.
 *   3. VERIFY     — immediately runs deploy-gate.js against the live site.
 *                   Deploy is only "done" when the gate exits 0.
 *
 * Credentials (resolved per key, first hit wins)
 *   1. env            CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID / CF_PAGES_PROJECT
 *                     (+ aliases CF_API_TOKEN / CF_ACCOUNT_ID)
 *   2. macOS keychain service `yoy-cloudflare`, accounts: api_token,
 *                     account_id, pages_project
 *   3. <repo>/.cloudflare.env   (gitignored — *.env rule)
 *
 *   One-time setup:
 *     security add-generic-password -a api_token     -s yoy-cloudflare -w 'CF_TOKEN'  -U
 *     security add-generic-password -a account_id    -s yoy-cloudflare -w 'ACCT_ID'   -U
 *     security add-generic-password -a pages_project -s yoy-cloudflare -w 'PROJECT'   -U
 *
 * Usage
 *   node scripts/chat-link-rig/deploy.js                # preflight -> deploy -> gate
 *   node scripts/chat-link-rig/deploy.js --dry-run      # preflight only, no prod touch
 *   node scripts/chat-link-rig/deploy.js --verify-only  # run the gate only
 *   node scripts/chat-link-rig/deploy.js --preflight-only
 *   node scripts/chat-link-rig/deploy.js --project=yoy-chat --branch=main
 *   node scripts/chat-link-rig/deploy.js --skip-gate    # deploy, do NOT claim live
 *   node scripts/chat-link-rig/deploy.js --allow-conn-regression  # W182: ship even
 *                                         # though the phone's error card can no
 *                                         # longer explain every failure (recorded)
 *
 * Exit codes
 *   0  deploy verified live (gate green)
 *   1  gate FAILED after deploy  -> code is uploaded but live != repo
 *   2  preflight blocked         -> nothing was deployed
 *   3  deploy command failed     -> nothing verified
 *   4  blocked BEFORE upload     -> local artifact inconsistent (change 0007, fail-closed)
 *                                   override: --allow-local-drift (say it out loud)
 *   5  blocked BEFORE upload     -> deploy/chat-web is not the bytes of any commit
 *                                   (W202 / sixth gate). Nothing was uploaded.
 *                                   override: --allow-dirty-label (labelProven=NO, never exit 0)
 */

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ARGS = process.argv.slice(2);
const has = (f) => ARGS.includes(f);
const val = (k, d) => {
  const hit = ARGS.find((a) => a.startsWith('--' + k + '='));
  return hit ? hit.split('=').slice(1).join('=') : d;
};

const DRY_RUN = has('--dry-run');
const VERIFY_ONLY = has('--verify-only');
const PREFLIGHT_ONLY = has('--preflight-only') || DRY_RUN;
const SKIP_GATE = has('--skip-gate');
// change 0007: independent of --skip-gate (which is about post-deploy proof).
const ALLOW_LOCAL_DRIFT = has('--allow-local-drift');
// W182/C9g: the connection-diagnostics gate has its OWN escape hatch. It is not
// folded into --allow-local-drift (a different question: artifact consistency)
// and it is NOT folded into --skip-gate (which is about post-deploy proof).
const ALLOW_CONN_REGRESSION = has('--allow-conn-regression');
// W202 / C10 step 2 — the SIXTH gate is wired here. W201 shipped dirty-tree-guard
// as a library; deploy.js still said WARN and then uploaded with
// --commit-dirty=true, which is precisely how W200 measured 4 deployments
// claiming one commit while serving 3 different index.html files.
const ALLOW_DIRTY_LABEL = has('--allow-dirty-label');
// W234/P9-3 D9c — the stamp step is the ONLY thing that makes a new build
// visible to a phone whose asset is pinned by a 4h TTL. It was skippable via a
// bare `--no-stamp` that only earned a WARN, and `blocked` is computed from
// FAIL||ERROR, so the skip never blocked anything. It now requires this flag,
// which exists for one legitimate case: re-uploading bytes that are ALREADY
// stamped and already live (e.g. restoring a recovery pack unchanged).
const ALLOW_STALE_STAMP = has('--allow-stale-stamp');
const dirtyTreeGuard = require('./dirty-tree-guard.js');
const DIRTY_COMMIT_FLAG = ALLOW_DIRTY_LABEL ? ' --commit-dirty=true' : '';
const JSON_OUT = has('--json');
const BRANCH = val('branch', 'main');
const BASE = val('base', 'https://chat.yoyai.io');
const WRANGLER_PKG = val('wrangler', 'wrangler@latest');

const ROOT = path.resolve(__dirname, '..', '..');
const WEB = path.join(ROOT, 'deploy', 'chat-web');
const GATE = path.join(ROOT, 'scripts', 'chat-link-rig', 'deploy-gate.js');
// change 0007: the gate has to run BEFORE the upload, not only after it.
// W216/P6: the P10 verdict is a pure function so it can be asserted, not just run.
const { computeBuildIdProvenance } = require('./lib/buildid-provenance');
const { runLocalGate, formatGateFailure, formatGateSuccess } = require('./preflight-gate');
// W182/C9g: W181's gate becomes a deploy-path blocker instead of a thing a human
// remembers to type. Fail-closed contract lives in conn-gate-preflight.js.
const {
  runConnDiagGate,
  formatConnGateFailure,
  formatConnGateSuccess,
} = require('./conn-gate-preflight');
const KEYCHAIN_SERVICE = 'yoy-cloudflare';

const REQUIRED_FILES = ['index.html', 'chat.js', 'sw.js', '_worker.js'];

// Markers proving the artifact we ship really contains the fixes W5 measured
// as missing in production.
const REQUIRED_LOCAL_MARKERS = [
  // W172/F19: asserted a SYNTAX (`p === '/chat.js'`) that was refactored away
  // into a path->policy map, so this FAILed on every run and preflight could
  // never pass (exit 2 before any upload). Assert the POLICY instead: the
  // /chat.js key must carry a no-cache directive somewhere on its line.
  { file: '_worker.js', re: /['"]\/chat\.js['"][^\n]*no-cache/i, why: 'no-cache policy for chat.js (C2 fix) — pattern, not syntax' },
  { file: 'chat.js', needle: '[FIX R5-E2E', why: 'R5 phone-side registration fix' },
  { file: 'chat.js', needle: 'yoyControl', why: 'R5 yoyControl envelope decode (phone-side symbol)' },
];

const report = { preflight: [], credentials: {}, deploy: null, gate: null, localGate: null, connGate: null };

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);
// change 0008 — JSON mode is PURE: stdout carries exactly one JSON document,
// so a CI consumer never has to strip human prose to reach report.verdict.
const line = (s) => { if (!JSON_OUT) console.log(s === undefined ? '' : s); };
const ok = (s) => '\u2705 ' + s;
const bad = (s) => '\u274C ' + s;
const warn = (s) => '\u26A0\uFE0F  ' + s;

function mark(id, name, status, detail) {
  report.preflight.push({ id: id, name: name, status: status, detail: detail });
  const icon = status === 'PASS' ? ok('') : status === 'FAIL' ? bad('') : warn('');
  line('  ' + icon + ' ' + id + ' ' + name + (detail ? ' \u2014 ' + detail : ''));
  return status !== 'FAIL';
}

function run(cmd, args, opts) {
  opts = opts || {};
  return spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: opts.capture ? 'pipe' : 'inherit',
    env: Object.assign({}, process.env, opts.env || {}),
    timeout: opts.timeout || 15 * 60 * 1000,
  });
}

function readEnvFile(file) {
  if (!fs.existsSync(file)) return {};
  const out = {};
  for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
    const l = raw.trim();
    if (!l || l.startsWith('#')) continue;
    const i = l.indexOf('=');
    if (i < 0) continue;
    out[l.slice(0, i).trim()] = l.slice(i + 1).trim().replace(/^["']|["']$/g, '');
  }
  return out;
}

function keychainGet(account) {
  const r = spawnSync('security', ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', account, '-w'], { encoding: 'utf8' });
  if (r.status === 0) return (r.stdout || '').trim() || null;
  return null;
}

function resolveKey(envNames, keychainAccount, fileKeys) {
  for (const n of envNames) {
    if (process.env[n] && process.env[n].trim()) return { value: process.env[n].trim(), source: 'env:' + n };
  }
  const kc = keychainGet(keychainAccount);
  if (kc) return { value: kc, source: 'keychain' };
  const file = readEnvFile(path.join(ROOT, '.cloudflare.env'));
  for (const k of fileKeys) {
    if (file[k]) return { value: file[k], source: '.cloudflare.env:' + k };
  }
  return { value: null, source: 'missing' };
}

// ── W8: wrangler OAuth fallback (kills a recurring FALSE blocker) ────────────
// `wrangler login` stores its credential at
//   ~/Library/Preferences/.wrangler/config/default.toml   (macOS)
// NOT at ~/.wrangler — which is exactly why six consecutive heartbeats reported
// "no Cloudflare credentials, only Boss can deploy" while `wrangler pages deploy`
// worked fine (proved 2026-10-24 20:55, W7). Preflight must recognise this path,
// otherwise the one-click deploy refuses to run on a machine that CAN deploy.
const WRANGLER_OAUTH_FILE = path.join(os.homedir(), 'Library', 'Preferences', '.wrangler', 'config', 'default.toml');
const DEFAULT_PAGES_PROJECT = 'yoy-chat'; // verified present: `wrangler pages project list` 2026-10-24 21:0x

// W139-H: a stale `expiration_time` ON DISK is not proof that the credential is
// dead. W11 (below) correctly stopped an expired token from printing a false
// green, but it then over-corrected into a FALSE RED and that red is what
// blocked six heartbeats.
//
// Proved 2026-10-27 02:48 local (handshake observed, not inferred):
//   default.toml said  expiration_time = 2026-10-26T12:25:04Z
//   wall clock was     2026-10-26T15:48:51Z     -> 3h22m "expired"
//   preflight printed   "TOKEN EXPIRED ... a non-TTY shell cannot refresh it"
//   `wrangler whoami`   SUCCEEDED anyway: "You are logged in with an OAuth
//                       Token, associated with the email andy@liteco.com.au",
//                       account e8e49705..., scopes include pages (write)
//   the same call REWROTE the file to expiration_time = 2026-10-26T16:48:33Z
//
// So the refresh_token was always valid and wrangler refreshes on demand during
// ANY command. The static check was reading a stale CACHE of the expiry, not the
// credential itself, and the rig then refused to run on a machine that could
// deploy. Rule: consult the on-disk expiry as a HINT, then PROBE before calling
// the credential dead.
function wranglerWhoami() {
  const candidates = [
    [path.join(ROOT, 'node_modules', '.bin', 'wrangler'), ['whoami']],
    ['wrangler', ['whoami']],
  ];
  for (const [bin, args] of candidates) {
    let r;
    try {
      r = spawnSync(bin, args, {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 90 * 1000,
        env: Object.assign({}, process.env, { CI: '1', WRANGLER_SEND_METRICS: 'false' }),
      });
    } catch (e) {
      continue;
    }
    if (r.error && r.error.code === 'ENOENT') continue;
    const out = (r.stdout || '') + '\n' + (r.stderr || '');
    if (r.status === 0 && /You are logged in/i.test(out)) {
      // whoami prints the account id as a 32-char hex cell in its table.
      const acct = (out.match(/\b[0-9a-f]{32}\b/) || [])[0] || null;
      return { ok: true, accountId: acct, raw: out };
    }
    // A definitive "you are not logged in" outranks a silent retry.
    if (/not logged in|You are not authenticated/i.test(out)) return { ok: false, raw: out };
  }
  return { ok: false, raw: '' };
}

function wranglerOauth(opts) {
  opts = opts || {};
  const readBody = () => {
    try {
      if (!fs.existsSync(WRANGLER_OAUTH_FILE)) return null;
      return fs.readFileSync(WRANGLER_OAUTH_FILE, 'utf8');
    } catch (e) {
      return null;
    }
  };
  const parse = (body) => {
    if (!body || !/refresh_token/.test(body)) return null;
    const scopesRaw = (body.match(/scopes\s*=\s*\[([^\]]*)\]/) || [])[1] || '';
    // W11: an EXPIRED access token must never be reported as a healthy credential.
    // Proved 2026-10-24 22:0x: expiration_time was 2026-10-24T10:49:50Z (past),
    // the refresh exchange answered HTTP 403 (code 1010), and wrangler fell back
    // to opening an INTERACTIVE browser login - yet P5 printed a green
    // 'wrangler-oauth (pages:write)'. That false green is what let earlier
    // heartbeats keep claiming 'deploy is one command away'.
    const expiresAt = (body.match(/^expiration_time\s*=\s*"([^"]+)"/m) || [])[1] || null;
    const ms = expiresAt ? Date.parse(expiresAt) : NaN;
    return {
      path: WRANGLER_OAUTH_FILE,
      pagesWrite: scopesRaw === '' ? true : /pages:write/.test(scopesRaw),
      expiresAt: expiresAt,
      expired: Number.isFinite(ms) ? ms <= Date.now() : false,
    };
  };

  let oauth = parse(readBody());
  if (!oauth) return null;

  // W139-H: only the PROBE may declare the credential unusable.
  if (oauth.expired && !opts.skipProbe) {
    const probe = wranglerWhoami();
    if (probe.ok) {
      const after = parse(readBody()); // the probe usually rewrote the file
      if (after) oauth = after;
      oauth.expired = false; // live probe outranks the stale on-disk hint
      oauth.refreshedByProbe = true;
      oauth.probeAccountId = probe.accountId;
    } else {
      oauth.probeFailed = true;
    }
  }
  return oauth;
}

const mask = (v) => (!v ? '(unset)' : v.length <= 8 ? '*'.repeat(v.length) : v.slice(0, 4) + '\u2026' + v.slice(-4) + ' (' + v.length + ' chars)');

// AME u255 / R157: the preflight() body lives in ./deploy-preflight.js (byte-verbatim).
// The stub hands it the deploy.js module scope it has always closed over.
const preflight = require('./deploy-preflight.js')({
    ALLOW_DIRTY_LABEL, ALLOW_STALE_STAMP, DEFAULT_PAGES_PROJECT, REQUIRED_FILES,
    REQUIRED_LOCAL_MARKERS, ROOT, WEB, WRANGLER_PKG, computeBuildIdProvenance,
    dirtyTreeGuard, fs, has, line, mark, mask, os, path, report, resolveKey, run, sha,
    spawnSync, val, wranglerOauth,
});

// ── W172 (change 0007): PRE-UPLOAD LOCAL GATE ───────────────────────────────
// Runs deploy-gate.js --offline against the LOCAL artifact and refuses to upload
// unless it comes back green. Fail-closed by construction: a crash, a timeout or
// an unparseable payload all block. Rationale + measured history: see
// preflight-gate.js.
function gateBeforeUpload() {
  line('');
  line('\u2500\u2500 LOCAL GATE (pre-upload) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500');
  const res = runLocalGate({ gatePath: GATE, allowDrift: ALLOW_LOCAL_DRIFT });
  if (res.allowed) {
    line('  ' + formatGateSuccess(res));
  } else {
    for (const l of formatGateFailure(res)) line('  ' + l);
  }
  return res;
}

// ── W182 (C9g): PRE-UPLOAD CONNECTION-DIAGNOSTICS GATE ──────────────────────
// deploy-gate.js proves the live site matches the repo. It does NOT prove the
// phone can still explain WHY a connection failed. W181 built that proof
// (conn-diag-gate.js, 11 assertions, mutation-tested 8/8) — but as a script a
// human had to remember. Four consecutive waves (W177-W180) each shipped a
// check that silently stopped counting while the screen stayed green, so this
// one runs HERE, before any byte reaches Cloudflare, and it refuses on:
//   GATE_ERROR (crash/timeout/exit 2) · GATE_UNUSABLE (unreadable JSON)
//   INCONSISTENT_TALLY (declared tally != recount) · CHECK_SHORTFALL (an
//   assertion vanished) · REGRESSION (the card got quieter).
function connGateBeforeUpload() {
  line('');
  line('\u2500\u2500 CONN-DIAG GATE (pre-upload) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500');
  const res = runConnDiagGate({ allowRegression: ALLOW_CONN_REGRESSION });
  if (res.allowed) {
    line('  ' + formatConnGateSuccess(res));
    if (res.forced && res.note) line('  ' + warn(res.note));
  } else {
    for (const l of formatConnGateFailure(res)) line('  ' + l);
  }
  return res;
}

function deploy(creds) {
  // W176 / F24 — `creds.proj.value` is the RAW env/keychain lookup and is null
  // whenever wrangler's OAuth config is the only credential (the W175 machine).
  // Read the RESOLVED name instead: CLI > env/keychain > OAuth default.
  const project = val('project', null) ||
    (creds && creds.proj && creds.proj.value) ||
    (creds && creds.projResolved && creds.projResolved.value) || null;
  // Fail CLOSED. Handing the literal string "null" to the Cloudflare API is not a
  // harmless no-op: it returns code 7003 and leaves the operator guessing.
  if (!project) {
    line(bad('no Pages project resolved - refusing to run wrangler'));
    line('  fix: pass --project=<name>, or set CF_PAGES_PROJECT, or run: wrangler login');
    report.deploy = { status: 'FAILED', exit: null, url: null, command: null, reason: 'no project name resolved' };
    return { ok: false, url: null };
  }
  line('');
  line('\u2500\u2500 DEPLOY \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500');
  const cmdPreview = 'npx --yes ' + WRANGLER_PKG + ' pages deploy deploy/chat-web --project-name=' + project + ' --branch=' + BRANCH + DIRTY_COMMIT_FLAG;
  line('  ' + cmdPreview);
  line('  account: ' + (creds.acct && creds.acct.value ? mask(creds.acct.value) : 'wrangler-oauth') +
    '   token: ' + (creds.token && creds.token.value ? mask(creds.token.value) : 'wrangler-oauth'));

  if (DRY_RUN) {
    line('');
    line(warn('dry-run \u2014 nothing deployed. Remove --dry-run to ship.'));
    report.deploy = { status: 'DRY_RUN', command: cmdPreview };
    return { ok: true, url: null };
  }

  // W176 / F24 — a literal null/undefined in these env vars is NOT "unset" to a
  // child process: spawnSync coerces it to the STRING "null", which then
  // OVERRIDES the very OAuth credential preflight just verified and produces
  //   Could not route to /client/v4/accounts/null/pages/projects/null [code: 7003]
  // Export only what actually resolved; otherwise let wrangler use its own config.
  const env = { WRANGLER_SEND_METRICS: 'false' };
  if (creds.token && creds.token.value) env.CLOUDFLARE_API_TOKEN = creds.token.value;
  if (creds.acct && creds.acct.value) env.CLOUDFLARE_ACCOUNT_ID = creds.acct.value;

  const r = run('npx', ['--yes', WRANGLER_PKG, 'pages', 'deploy', 'deploy/chat-web', '--project-name=' + project, '--branch=' + BRANCH].concat(ALLOW_DIRTY_LABEL ? ['--commit-dirty=true'] : []), { env: env, capture: true });

  const out = (r.stdout || '') + (r.stderr || '');
  const urls = (out.match(/https?:\/\/[^\s"'<>]+/g) || []);
  const deployUrl = urls.find((u) => u.indexOf('pages.dev') >= 0) || null;
  report.deploy = { status: r.status === 0 ? 'SUCCESS' : 'FAILED', exit: r.status, url: deployUrl, command: cmdPreview };

  if (r.status !== 0) {
    line(bad('deploy failed (exit ' + r.status + ')'));
    line(out.split('\n').slice(-25).join('\n'));
    return { ok: false, url: deployUrl };
  }

  line(ok('deploy command succeeded' + (deployUrl ? ' \u2192 ' + deployUrl : '')));
  if (deployUrl) line('  (custom domain ' + BASE + ' may take a few seconds to reflect the new build)');
  return { ok: true, url: deployUrl };
}

function verify() {
  line('');
  line('\u2500\u2500 VERIFY (deploy gate) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500');
  const r = run('node', [GATE, '--base=' + BASE], { capture: true });
  const out = (r.stdout || '') + (r.stderr || '');
  line(out.trimEnd());
  report.gate = { exit: r.status, base: BASE, summary: out.trim().split('\n').slice(-12).join('\n') };
  return r.status === 0;
}

function verdictOf(code, ran) {
  const dep = report.deploy || {};
  const uploaded = dep.status === 'SUCCESS';
  const gateExit = report.gate && typeof report.gate.exit === 'number' ? report.gate.exit : null;
  const gateGreen = gateExit === 0;
  const base = { code: code, ran: ran || 'DEPLOY', uploaded: uploaded, verified: gateGreen, live: uploaded && gateGreen };

  // W183/C9h - the conn-diag gate is a claim about the PRODUCT, not only a
  // pre-upload checkbox. --allow-conn-regression lets the upload happen; it must
  // never launder itself into "this fix is live". That is the W173 bug (exit code
  // treated as evidence) wearing a green hat, so read what the wrapper recorded.
  const cg = report.connGate || null;
  const connForced = !!(cg && cg.forced === true);
  const connVerdict = cg && typeof cg.verdict === 'string' ? cg.verdict : null;
  const connGateState = !cg ? 'not-run' : (connForced ? 'overridden' : (cg.allowed ? 'green' : 'red'));
  base.connGate = connGateState;
  // W185/C9j - SAME HOLE, one gate over. --allow-local-drift lets a drifted
  // artifact upload; a real run (/tmp/w185-sb, _headers drift -> verdict DRIFT)
  // then printed "PREFLIGHT CLEAN - this proves the artifact is ready to ship"
  // at level ok while report.localGate said forced:true / verdict DRIFT. Reading
  // only the conn gate was never enough: EVERY gate with an escape hatch needs
  // its own owner in the verdict, or the hatch launders itself into a green claim.
  const lg = report.localGate || null;
  const localForced = !!(lg && lg.forced === true);
  const localVerdict = lg && typeof lg.verdict === 'string' ? lg.verdict : null;
  const localGateState = !lg ? 'not-run' : (localForced ? 'overridden' : (lg.allowed ? 'green' : 'red'));
  base.localGate = localGateState;
  // W186/C9k - THE POST-DEPLOY GATE ALSO HAS AN ESCAPE HATCH, AND NO OWNER.
  // report.gate comes in two shapes: {exit,base,summary} from verify(), and
  // {status:'SKIPPED'} from --skip-gate. deploy-gate.js has a THREE-valued exit
  // contract: 0=IN_SYNC, 1=DRIFT (checks ran and failed), 2=ERROR/crash (network,
  // config, uncaught throw - deploy-gate.js finish() + main().catch). Before this
  // change nothing but `gateExit === 0` was ever read, so a gate that NEVER RAN
  // was described as drift, and a skipped gate could only be described in prose.
  const gateStatus = report.gate && typeof report.gate.status === 'string' ? report.gate.status : null;
  const gateCrashed = gateExit !== null && gateExit !== 0 && gateExit !== 1;
  const gateState = !report.gate
    ? 'not-run'
    : (gateStatus === 'SKIPPED' ? 'skipped' : (gateExit === 0 ? 'green' : (gateCrashed ? 'error' : 'red')));
  base.gate = gateState;
  // W184/C9i - a BLOCKED run is decided first, before any other branch can
  // describe it. It uploaded nothing, so no other claim about the live site is
  // even statable; and 'UNKNOWN OUTCOME (exit 6)' sends a human hunting a deploy
  // bug that does not exist (same shape as W182 self-correction #2).
  if (code === 6 || base.ran === 'BLOCKED_CONN_DIAG') {
    return Object.assign(base, { level: 'bad', text: 'BLOCKED BEFORE UPLOAD \u2014 the connection-diagnostics gate is red, so NOTHING was sent to Cloudflare. This is a product regression (the phone error card can no longer explain a failure), not a deploy failure. Fix the card, or ship knowingly with --allow-conn-regression.' });
  }

  // W186/C9k (P2) - THE GATE COULD NOT RUN IS NOT THE LIVE SITE DRIFTED.
  // Real runs, not code reading:
  //   a) node deploy-gate.js --base=https://nonexistent-....invalid
  //      -> VERDICT: ERROR - gate could not complete (network/config), exit=2
  //   b) node deploy.js --verify-only --base=<same> --json
  //      -> gate.exit=2, nothing uploaded, verdict said UNKNOWN OUTCOME (exit 1)
  //   c) same truth table with uploaded:true (real verdictOf, fabricated report)
  //      -> UPLOADED BUT GATE FAILED - live != repo (gate exit 2)
  // (b) and (c) both assert a fact nobody established. Same disease as W184's
  // exit 6: the exit code was read as a diagnosis. A three-valued gate needs a
  // three-valued verdict, so exit>=2 gets its own branch, above every drift claim.
  if (gateState === 'error') {
    return Object.assign(base, { level: 'bad', text: (uploaded ? 'UPLOADED, BUT VERIFICATION DID NOT RUN' : 'NOTHING WAS UPLOADED AND VERIFICATION DID NOT RUN') + ' \u2014 the deploy gate exited ' + String(gateExit) + ' (ERROR: network/config/crash), so NOTHING here is evidence about the live site either way. This is NOT "live != repo": no check ever decided drift. Re-run the gate before claiming anything is live.' });
  }

  // INVARIANT (change 0008). "DEPLOYED + VERIFIED" is a factual claim about the
  // live site, so it may ONLY be produced when the upload really happened AND the
  // live gate really passed. The exit code alone is not evidence: W173 caught
  // `--dry-run` (and `--preflight-only`) reaching finish(0) and printing
  //   DEPLOYED + VERIFIED — live site == repo. Safe to say "this fix is live".
  // after uploading nothing at all.
  // W183/C9h - shipping over a product regression is a deploy, but it is NOT a
  // clean one. Before W183 this fell straight through to the green branch below
  // and printed 'DEPLOYED + VERIFIED ... Safe to say "this fix is live"' while
  // Boss's error card had already lost the ability to explain a failure.
  if (connForced && uploaded && gateGreen) {
    return Object.assign(base, { level: 'bad', text: 'DEPLOYED OVER A PRODUCT REGRESSION \u2014 the upload is live, but the connection-diagnostics gate is RED (verdict ' + String(connVerdict) + ') and --allow-conn-regression was used. Report this as shipped over a known product regression, never as a clean deploy.' });
  }
  if (localForced && uploaded && gateGreen && !connForced) {
    return Object.assign(base, { level: 'bad', text: 'DEPLOYED OVER A DRIFTED ARTIFACT \u2014 the upload is live, but the local gate was RED (verdict ' + String(localVerdict) + ') and --allow-local-drift was used. The artifact you shipped disagrees with itself, so any "live site == repo" claim is unsupported.' });
  }
  if (code === 0 && base.ran === 'DEPLOY' && uploaded && gateGreen && !connForced && !localForced) {
    return Object.assign(base, { level: 'ok', text: 'DEPLOYED + VERIFIED \u2014 live site == repo. Safe to say "this fix is live".' });
  }
  if (code !== 0 && base.ran === 'DEPLOY' && uploaded && gateGreen) {
    return Object.assign(base, { level: 'bad', text: 'GATE GREEN AFTER UPLOAD but the run exited ' + code + ' \u2014 do not claim the fix is live until the exit code and the evidence agree.' });
  }
  if (connForced && !uploaded) {
    return Object.assign(base, { level: 'bad', text: 'NOTHING WAS UPLOADED, BUT THE CARD IS REGRESSED \u2014 the connection-diagnostics gate is RED (verdict ' + String(connVerdict) + ') and only --allow-conn-regression let the run get this far. Re-running without that flag aborts before the upload with exit 6. This proves nothing about the live site.' });
  }
  if (localForced && !uploaded) {
    return Object.assign(base, { level: 'bad', text: 'NOTHING WAS UPLOADED, BUT THE ARTIFACT IS DRIFTED \u2014 the local gate said ' + String(localVerdict) + ' and only --allow-local-drift got the run this far. Without that flag it aborts before the upload with exit 4. This proves nothing about the artifact, and certainly nothing about the live site.' });
  }
  // W185/C9j (ordering) - BLOCKED_LOCAL is a DECIDED outcome: the local gate
  // refused and nothing was uploaded. It is pinned ABOVE the catch-all "nothing
  // was uploaded" branches on purpose: otherwise any future change that leaves
  // report.deploy non-null while the gate blocks would describe a refused run as
  // "the artifact is ready to ship". A decided outcome outranks a catch-all.
  if (base.ran === 'BLOCKED_LOCAL') {
    return Object.assign(base, { level: 'bad', text: 'LOCAL GATE BLOCKED \u2014 nothing was uploaded. The local artifact disagrees with itself; fix it and re-run (--allow-local-drift overrides, and that is a lie you have to own).' });
  }
  // W186/C9k (P3) - ORDERING, same lesson as W185 P5: a DECIDED outcome must
  // outrank the catch-all. With --dry-run --skip-gate the run reaches
  // finish(1,'UNVERIFIED') while report.deploy.status is DRY_RUN, so the old
  // order fell into the PREFLIGHT_ONLY/DRY_RUN catch-all and printed PREFLIGHT
  // CLEAN ("this proves the artifact is ready to ship") for a run whose operator
  // explicitly declined to prove anything. Level was already bad, so nothing was
  // laundered - but the SENTENCE lied about intent, and prose is what a human
  // reads. Split by `uploaded` so the branch cannot claim an upload that did not
  // happen (the reason the old ordering looked harmless).
  if (base.ran === 'UNVERIFIED') {
    return Object.assign(base, { level: 'bad', text: uploaded
      ? 'UPLOADED, NOT VERIFIED \u2014 --skip-gate was used, so the live gate never ran. Report this as "code deployed, not verified". Nothing here shows the live site matches the repo.'
      : 'NOTHING WAS UPLOADED AND THE LIVE GATE WAS SKIPPED \u2014 --skip-gate was used and the run never reached an upload. This proves nothing about the artifact and nothing about the live site; it is NOT a PREFLIGHT CLEAN result.' });
  }
  if (base.ran === 'PREFLIGHT_ONLY' || dep.status === 'DRY_RUN' || dep.status === 'NOT_RUN') {
    return Object.assign(base, { level: code === 0 ? 'ok' : 'bad',
      text: 'PREFLIGHT CLEAN \u2014 nothing was uploaded and the live site was NOT touched. This proves the artifact is ready to ship; it is NOT proof that any fix is live.' });
  }
  if (base.ran === 'DEPLOY' && uploaded && !gateGreen) {
    return Object.assign(base, { level: 'bad', text: 'UPLOADED BUT GATE FAILED \u2014 live != repo (gate exit ' + String(gateExit) + '). You may NOT claim the fix is live.' });
  }
  if (base.ran === 'UNVERIFIED') {
    return Object.assign(base, { level: 'bad', text: 'UPLOADED, NOT VERIFIED \u2014 --skip-gate was used, so the live gate never ran. Report this as "code deployed, not verified".' });
  }
  if (code === 2 || base.ran === 'BLOCKED_PREFLIGHT') {
    return Object.assign(base, { level: 'bad', text: 'PREFLIGHT BLOCKED \u2014 nothing was deployed. Fix the \u274C items above.' });
  }
  if (dep.status === 'FAILED') {
    return Object.assign(base, { level: 'bad', text: 'DEPLOY FAILED \u2014 nothing verified. See wrangler output above.' });
  }
  return Object.assign(base, { level: 'bad', text: 'UNKNOWN OUTCOME (exit ' + code + ') \u2014 nothing may be reported as live. Read the log above.' });
}

function finish(code, ran) {
  let claim = verdictOf(code, ran);
  // W183/C9h invariant, deliberately independent of branch order: a GREEN claim
  // is a claim about the product. If the conn-diag gate was overridden, no green
  // claim may survive. Fail closed instead of trusting the ordering above.
  const cgInFinish = report.connGate || null;
  // W185/C9j - same order-independent backstop as the conn gate: if ANY gate with
  // an escape hatch was overridden, no green claim may survive, whatever the
  // branch ordering above decided.
  const lgInFinish = report.localGate || null;
  if (claim && claim.level === 'ok' && lgInFinish && lgInFinish.forced === true) {
    claim = Object.assign({}, claim, { localGate: 'overridden', level: 'bad',
      text: 'REFUSING A GREEN CLAIM \u2014 the local gate was overridden (--allow-local-drift) and its verdict was ' + String(lgInFinish.verdict) + '. ' + claim.text });
  }
  if (claim && claim.level === 'ok' && cgInFinish && cgInFinish.forced === true) {
    claim = Object.assign({}, claim, { connGate: 'overridden', level: 'bad',
      text: 'REFUSING A GREEN CLAIM \u2014 the connection-diagnostics gate was overridden (--allow-conn-regression) and its verdict was ' + String(cgInFinish.verdict) + '. ' + claim.text });
  }
  // W186/C9k (P4) - the third escape hatch, same order-independent backstop:
  // a green claim about the live site requires that the live gate ACTUALLY RAN.
  // report.gate.status === 'SKIPPED' (--skip-gate) or an exit>=2 (gate crashed)
  // must therefore kill any ok-level claim, whatever the branch order above
  // decided. W183 and W185 each needed this belt because ordering alone had
  // already been wrong once per gate.
  // W202 / C10 step 2 - the FOURTH escape hatch, same order-independent backstop
  // as W183/W185/W186. --allow-dirty-label lets the upload happen; it must never
  // launder itself into a green claim, and it must never leave exit 0 behind.
  const dgInFinish = report.dirtyGate || null;
  if (claim && claim.level === 'ok' && dgInFinish) {
    if (dgInFinish.forced === true) {
      claim = Object.assign({}, claim, { dirtyGate: 'overridden', level: 'bad',
        text: 'REFUSING A GREEN CLAIM \u2014 the dirty-tree gate was overridden (--allow-dirty-label) with verdict ' + String(dgInFinish.verdict) + ' (labelProven=NO). ' + claim.text });
    } else if (dgInFinish.verdict === 'UNMEASURABLE') {
      claim = Object.assign({}, claim, { dirtyGate: 'unmeasurable', level: 'bad',
        text: 'REFUSING A GREEN CLAIM \u2014 the dirty-tree gate could not measure the artifact (UNMEASURABLE), and a measurement that failed is not a pass. ' + claim.text });
    }
  }
  if (code === 0 && dgInFinish && dgInFinish.forced === true) code = 1;
  const gInFinish = report.gate || null;
  const gSkipped = !!(gInFinish && gInFinish.status === 'SKIPPED');
  const gCrashed = !!(gInFinish && typeof gInFinish.exit === 'number' && gInFinish.exit !== 0 && gInFinish.exit !== 1);
  if (claim && claim.level === 'ok' && (gSkipped || gCrashed)) {
    claim = Object.assign({}, claim, { gate: gSkipped ? 'skipped' : 'error', level: 'bad',
      text: 'REFUSING A GREEN CLAIM \u2014 ' + (gSkipped ? '--skip-gate was used, so the live gate never ran' : 'the deploy gate exited ' + String(gInFinish.exit) + ' (ERROR: it could not complete)') + '. No green claim about the live site may survive that. ' + claim.text });
  }
  report.verdict = claim;
  if (JSON_OUT) console.log(JSON.stringify(report, null, 2));
  else {
    line('');
    line('\u2500\u2500 VERDICT \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500');
    line(claim.level === 'ok' ? ok(claim.text) : bad(claim.text));
  }
  process.exit(code);
}

function main() {
  line('Chat Link \u2014 one-click deploy (W6)');
  line('repo: ' + ROOT);
  line('target: ' + BASE + '   branch: ' + BRANCH);

  if (VERIFY_ONLY) {
    const green = verify();
    report.preflight.push({ id: 'V', name: 'verify-only', status: green ? 'PASS' : 'FAIL', detail: BASE });
    finish(green ? 0 : 1);
    return;
  }

  const pre = preflight();

  // W202 / C10 step 2 — THE LOCK. Measured reason, not style: W200 F4 found one
  // claimed commit serving 3 different index.html; W201 F1 found the production
  // line (P4 WARN + --commit-dirty=true). Shipping on purpose stays possible,
  // but it has to be said out loud, and finish() refuses to call it green.
  if (report.dirtyGate && report.dirtyGate.verdict !== 'CLEAN') {
    if (!ALLOW_DIRTY_LABEL) {
      line('');
      line(bad('\u274C ' + report.dirtyGate.verdict +
        ' \u2014 deploy/chat-web is not the bytes of any commit. Nothing was uploaded.'));
      line('   ' + String(report.dirtyGate.detail || report.dirtyGate.verdict));
      if (report.dirtyGate.reasons && report.dirtyGate.reasons.length) {
        for (const r of report.dirtyGate.reasons) line('   - ' + r);
      }
      line('   Uploading now would write HEAD ' + String(report.dirtyGate.head) +
        ' into Cloudflare as the Source while serving other bytes.');
      line('');
      line('   fix: git add -f deploy/chat-web && git commit   (.gitignore:80 ignores deploy/)');
      line('        then re-run. To ship anyway, saying the label is a lie: --allow-dirty-label');
      finish(5, 'BLOCKED_DIRTY_LABEL');
      return;
    }
    report.dirtyGate.forced = true;
    line('');
    line(warn('--allow-dirty-label: uploading bytes that name no commit (' + report.dirtyGate.verdict + ').'));
    line(warn('  labelProven=NO — this run can never be reported as "HEAD is live".'));
  }

  // change 0007 — LOCAL consistency is checked BEFORE credentials and BEFORE
  // the upload, so a drifted artifact can never reach production first.
  report.localGate = gateBeforeUpload();
  if (!report.localGate.allowed) {
    line('');
    line('Upload blocked by the local gate. Nothing was sent to Cloudflare.');
    line('Fix the items above, then re-run. To ship anyway: --allow-local-drift');
    finish(4, 'BLOCKED_LOCAL');
    return;
  }

  // W182/C9g — the phone's diagnostic card is a product surface. A card that can
  // no longer distinguish "never paired" from "PAIRED 10 MINUTES AGO ON THIS
  // BUILD" sends Boss to the wrong fix, which IS the "connect 經常失敗" report.
  report.connGate = connGateBeforeUpload();
  if (!report.connGate.allowed) {
    line('');
    line('Upload blocked by the connection-diagnostics gate. Nothing was sent to Cloudflare.');
    line('This is a PRODUCT regression, not a deploy problem: the error card lost its ability');
    line('to explain a failure. To ship anyway (loud, recorded in the report): --allow-conn-regression');
    finish(6, 'BLOCKED_CONN_DIAG');
    return;
  }

  if (pre.blocked) {
    line('');
    line('Blocked items above must be resolved first.');
    line('If the only \u274C are credentials, set them up once:');
    line('  security add-generic-password -a api_token     -s ' + KEYCHAIN_SERVICE + " -w '<CF_API_TOKEN>' -U");
    line('  security add-generic-password -a account_id    -s ' + KEYCHAIN_SERVICE + " -w '<ACCOUNT_ID>'   -U");
    line('  security add-generic-password -a pages_project -s ' + KEYCHAIN_SERVICE + " -w '<PROJECT_NAME>' -U");
    line('Or export CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID / CF_PAGES_PROJECT.');
    finish(2, 'BLOCKED_PREFLIGHT');
    return;
  }

  if (PREFLIGHT_ONLY) {
    line('');
    line(ok('preflight clean \u2014 ready to deploy (run without --dry-run / --preflight-only)'));
    report.deploy = { status: 'NOT_RUN' };
    finish(0, 'PREFLIGHT_ONLY');
    return;
  }

  const dep = deploy(pre);
  if (!dep.ok) finish(3);

  if (SKIP_GATE) {
    line('');
    line(warn('--skip-gate: uploaded but UNVERIFIED. Report as "code deployed, not yet verified".'));
    report.gate = { status: 'SKIPPED' };
    finish(1, 'UNVERIFIED');
    return;
  }

  finish(verify() ? 0 : 1);
}

main();
