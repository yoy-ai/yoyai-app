#!/usr/bin/env node
'use strict';

/**
 * recovery-pack.js — W228 (PLAN unit D8, mission m-chatlink-rnd-20261024)
 *
 * THE JOB, IN ONE SENTENCE
 *   Turn the measured 4-file recovery upload set into a package a human can
 *   double-click, upload, and then PROVE worked — in 30 seconds, without
 *   trusting any log.
 *
 * WHY THIS EXISTS (all measured, see W227/W228 evidence)
 *   W227 proved production static assets are an OLDER lineage than repo HEAD:
 *     chat.js     277,272 -> 235,104  (-42,168 B)  DRIFT_MATERIAL
 *     index.html   62,272 ->  60,833  ( -1,439 B)  DRIFT_MATERIAL
 *     sw.js        17,097 ->  17,097  (     0 B)   DRIFT_STAMP_ONLY (code IS live)
 *     buildid.txt      11 ->      11               DRIFT_STAMP_ONLY
 *   and that 7 of the 11 public assets are already byte-identical. So recovery
 *   is NOT "re-upload the site" — it is exactly FOUR files.
 *
 * THE FAILURE MODE THIS PACKAGE IS BUILT AROUND
 *   Cloudflare Pages, like most CDNs, will happily keep serving an old asset if
 *   the upload did not actually replace it — and it reports success either way.
 *   W226 is the standing proof: an upload "succeeded" and production still
 *   regressed to a lineage that exists in NO commit of this repo.
 *   Therefore: a build id is NOT evidence of a deploy. Only bytes are.
 *   This package therefore ships a verifier that compares sha256 per file and
 *   NAMES the file that is still stale, instead of printing "unknown error".
 *
 * THREE DESIGN DECISIONS THAT ARE NOT COSMETIC
 *   1. uploads/ contains EXACTLY the four files and nothing else.
 *      The Dashboard path is "drag files"; a folder with SHA256SUMS.txt inside
 *      invites dragging that too, which would publish a stray file to prod.
 *      (W219 added .assetsignore precisely because stray files bit us before.)
 *   2. Upload ORDER puts buildid.txt LAST.
 *      buildid.txt is what a phone polls to notice a new version. Publishing it
 *      first makes phones fetch a build id whose chat.js is not up yet — a
 *      self-inflicted half-deploy. Order is enforced by PACK.json, printed in
 *      README.txt, and asserted in a unit test.
 *   3. The generated verifier is STANDALONE (node builtins only).
 *      The pack gets unzipped onto whichever machine is near the browser that
 *      must be fixed. It must not depend on this repo being checked out there.
 *      It is generated from one template here and exercised for real by tests.
 *
 * FAIL-CLOSED, THREE-VALUED (house rule)
 *   PASS / FAIL_* / UNVERIFIABLE. A file that could not be probed (network
 *   error, non-200) is NEVER counted as matching. Exit 0 PASS, 1 FAIL, 2 UNVERIFIABLE.
 *
 * USAGE
 *   node scripts/chat-link-rig/recovery-pack.js build  [--manifest=P] [--out=D] [--no-zip] [--allow-drifted]
 *   node scripts/chat-link-rig/recovery-pack.js verify [--pack=D] [--expect-buildid=ID] [--base=U] [--json=P]
 *   node scripts/chat-link-rig/recovery-pack.js inspect [--pack=D]
 *
 *   build  --allow-drifted  permit building when disk sha256 differs from the
 *                           certified manifest (default: refuse — a pack whose
 *                           hashes lie is worse than no pack).
 *
 * No write access to production exists in this file: it only reads the artifact
 * tree and does GETs. Publishing is deploy.js's job and needs credentials.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const ARTIFACT_DIR = path.join(ROOT, 'deploy', 'chat-web');
const DEFAULT_MANIFEST = path.join(__dirname, 'manifests', 'prod-lineage.head.json');
const DEFAULT_OUT = path.join(ROOT, 'dist');
const SCHEMA = 'yoy.chat-web.recovery-pack/1';
const DEFAULT_BASE = 'https://chat.yoyai.io';

/**
 * The measured recovery set. Order is LOAD-BEARING (buildid.txt last) — see
 * header decision #2. `mode` mirrors prod-lineage-guard: 'bytes' means sha256
 * must match exactly; nothing here uses 'presence', because presence is exactly
 * the check that cannot detect "kept the old asset".
 */
const RECOVERY_SET = [
  { file: 'chat.js', url: '/chat.js?v={buildId}', mode: 'bytes', why: 'material drift -42,168 B (the file phones actually execute)' },
  { file: 'index.html', url: '/', mode: 'bytes', why: 'material drift -1,439 B' },
  { file: 'sw.js', url: '/sw.js', mode: 'bytes', why: 'stamp-only drift: code is already live, upload re-stamps it' },
  { file: 'buildid.txt', url: '/buildid.txt', mode: 'bytes', why: 'publish LAST - phones poll this to notice a new build' },
];

// ---------------------------------------------------------------------------
// Pure core (no fs, no net, no git): every branch unit-tested
// ---------------------------------------------------------------------------

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function short(h) {
  const s = typeof h === 'string' ? h : '';
  return s ? s.slice(0, 12) : '(none)';
}

function byFile(file) {
  return (a) => a && a.file === file;
}

/**
 * Decide whether the current artifact tree may become a pack, and with which
 * hashes. Reads NOTHING: caller passes what it measured on disk.
 *
 * Why refuse on drift instead of just using disk hashes: a pack is a promise
 * ("these bytes fix production"). If the tree moved after certification, the
 * promise names bytes nobody certified — and the verifier would then FAIL on a
 * perfectly good deploy, or (worse) PASS a deploy of unaudited code.
 *
 * @param {{buildId:string, git?:{head?:string}, assets:Array<{file:string,sha256:string,bytes:number}>}} manifest
 * @param {Object<string,{sha256:string,bytes:number,exists?:boolean}>} disk
 * @param {{allowDrifted?:boolean}} [opts]
 * @returns {{ok:boolean, buildId:string, files:Array, missing:string[], drifted:Array, reason:string}}
 */
function buildPlan(manifest, disk, opts) {
  const o = opts || {};
  const files = [];
  const missing = [];
  const drifted = [];

  for (const spec of RECOVERY_SET) {
    const want = (manifest.assets || []).find(byFile(spec.file));
    const got = disk[spec.file] || {};
    if (!want) {
      missing.push(spec.file + ' (absent from manifest)');
      continue;
    }
    if (got.exists === false) {
      missing.push(spec.file + ' (absent from artifact tree)');
      continue;
    }
    const entry = {
      file: spec.file,
      url: spec.url,
      mode: spec.mode,
      why: spec.why,
      sha256: got.sha256,
      bytes: got.bytes,
      manifestSha256: want.sha256,
      manifestBytes: want.bytes,
    };
    files.push(entry);
    if (want.sha256 !== got.sha256 || want.bytes !== got.bytes) {
      drifted.push(spec.file + ' (' + short(want.sha256) + '/' + want.bytes + 'B cert vs ' +
        short(got.sha256) + '/' + got.bytes + 'B disk)');
    }
  }

  if (missing.length > 0) {
    return { ok: false, buildId: manifest.buildId || null, files, missing, drifted, reason: 'missing from artifact tree: ' + missing.join(', ') };
  }
  if (drifted.length > 0 && o.allowDrifted !== true) {
    return {
      ok: false, buildId: manifest.buildId || null, files, missing, drifted,
      reason: 'artifact tree drifted from certified manifest: ' + drifted.join('; ') +
        ' -- re-emit the baseline (prod-lineage-guard.js emit) or pass --allow-drifted',
    };
  }
  return {
    ok: true,
    buildId: manifest.buildId || null,
    files,
    missing,
    drifted,
    reason: drifted.length > 0
      ? 'built WITH drift (--allow-drifted): ' + drifted.join('; ')
      : 'all 4 files byte-identical to the certified manifest',
  };
}

/**
 * Compare one expected file against one observation.
 * States mirror prod-lineage-guard so operators only learn one vocabulary.
 *
 * @returns {'MATCH'|'MISMATCH'|'MISSING'|'UNVERIFIABLE'}
 */
function classifyFile(expected, observed) {
  const obs = observed || {};
  if (obs.error) return 'UNVERIFIABLE';
  if (typeof obs.sha256 !== 'string' || obs.sha256 === '') return 'UNVERIFIABLE';
  if (obs.status === 404) return 'MISSING';
  if (typeof obs.status === 'number' && obs.status !== 200) return 'UNVERIFIABLE';
  if (!expected || typeof expected.sha256 !== 'string') return 'UNVERIFIABLE';
  if (obs.sha256 === expected.sha256) return 'MATCH';
  return 'MISMATCH';
}

/**
 * Turn per-file states into the ONE sentence an operator can act on.
 *
 * The KEPT_OLD_ASSET branch is the whole reason this file exists: it is the
 * signature of W226 (build id updated, bytes not). Without it the operator sees
 * "FAIL" and re-uploads everything, which is how the same mistake repeats.
 *
 * @param {Array<{file:string, state:string, expectedBytes?:number, observedBytes?:number}>} results
 * @param {{expectBuildId?:string|null}} [opts]
 * @returns {{verdict:string, headline:string, diagnosis:string[], stale:string[]}}
 */
function diagnose(results, opts) {
  const o = opts || {};
  const list = Array.isArray(results) ? results : [];
  const stale = list.filter((r) => r.state === 'MISMATCH').map((r) => r.file);
  const missing = list.filter((r) => r.state === 'MISSING').map((r) => r.file);
  const unknown = list.filter((r) => r.state === 'UNVERIFIABLE').map((r) => r.file);
  const matched = list.filter((r) => r.state === 'MATCH').map((r) => r.file);
  const diagnosis = [];

  if (list.length === 0) {
    return { verdict: 'UNVERIFIABLE', headline: 'no files were compared', diagnosis: ['the pack listed 0 files - refusing to report success'], stale: [] };
  }
  if (unknown.length > 0) {
    return {
      verdict: 'UNVERIFIABLE',
      headline: 'could not verify ' + unknown.length + ' of ' + list.length + ' file(s)',
      diagnosis: unknown.map((f) => f + ': probe did not complete (network/HTTP error) - NOT counted as matching'),
      stale,
    };
  }
  if (missing.length > 0) {
    return {
      verdict: 'FAIL_MISSING',
      headline: missing.length + ' file(s) are 404 on production',
      diagnosis: missing.map((f) => f + ': 404 - the upload did not land at all'),
      stale,
    };
  }
  if (stale.length === 0) {
    return {
      verdict: 'PASS',
      headline: 'all ' + list.length + ' files on production match the pack byte-for-byte',
      diagnosis: [matched.join(', ') + ': sha256 identical to the pack'],
      stale: [],
    };
  }

  const buildidStale = stale.includes('buildid.txt');
  if (!buildidStale) {
    // build id matches but code does not => the classic CDN "kept the old asset".
    diagnosis.push('buildid.txt matches the pack, but ' + stale.join(', ') + ' do(es) not.');
    diagnosis.push('That is the KEPT-OLD-ASSET signature: the version marker moved, the bytes did not. Cloudflare/Dashboard reported success anyway.');
    for (const r of list.filter((x) => x.state === 'MISMATCH')) {
      if (typeof r.expectedBytes === 'number' && typeof r.observedBytes === 'number') {
        const equalLen = r.expectedBytes === r.observedBytes;
        diagnosis.push(r.file + ': expected ' + r.expectedBytes + ' B, production has ' + r.observedBytes + ' B (delta ' + (r.observedBytes - r.expectedBytes) + ' B)' +
          // W227's distinction, kept here so a stamp-only diff is never sold as
          // "code is missing": sw.js and buildid.txt differ by the same byte count.
          (equalLen ? ' - SAME LENGTH, different bytes: consistent with a build-id stamp-only difference' : ''));
      } else {
        diagnosis.push(r.file + ': sha256 differs from the pack');
      }
    }
    diagnosis.push('Action: re-upload ONLY those file(s) from uploads/ and run verify again. Do not touch buildid.txt.');
    return { verdict: 'FAIL_KEPT_OLD_ASSET', headline: 'version marker updated but ' + stale.length + ' asset(s) still stale', diagnosis, stale };
  }

  if (stale.length === list.length) {
    return {
      verdict: 'FAIL_STALE',
      headline: 'none of the ' + list.length + ' file(s) are live yet',
      diagnosis: stale.map((f) => f + ': still serving the old bytes'),
      stale,
    };
  }
  return {
    verdict: 'FAIL_STAMP_NOT_APPLIED',
    headline: 'assets are live but the version marker is not (' + stale.join(', ') + ')',
    diagnosis: [
      stale.join(', ') + ': still old while the other files match',
      'Phones poll buildid.txt to notice a new build, so leaving it old keeps every installed PWA on the previous version.',
    ],
    stale,
  };
}

/** SHA256SUMS.txt in `shasum -a 256 -c` compatible form, paths relative to pack root. */
function sumsText(files) {
  return files.map((f) => f.sha256 + '  uploads/' + f.file).join('\n') + '\n';
}

/**
 * The standalone verifier shipped INSIDE the pack (node builtins only).
 * Generated rather than copied so there is exactly one place to reason about
 * what a pack check means; tests execute the generated text for real.
 */
function verifySource() {
  return `#!/usr/bin/env node
'use strict';
/* Generated by scripts/chat-link-rig/recovery-pack.js (W228). Standalone: node builtins only.
 * Verifies production against THIS pack, byte-for-byte, and names the stale file.
 * exit 0 PASS | 1 FAIL | 2 UNVERIFIABLE */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const HERE = __dirname;
const pack = JSON.parse(fs.readFileSync(path.join(HERE, 'PACK.json'), 'utf8'));

function arg(name, def) {
  const hit = process.argv.slice(2).find((a) => a.startsWith('--' + name + '='));
  if (hit) return hit.slice(name.length + 3);
  const i = process.argv.indexOf('--' + name);
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) return process.argv[i + 1];
  return def;
}
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

async function probe(url) {
  try {
    const res = await fetch(url, { headers: { 'cache-control': 'no-cache', pragma: 'no-cache', 'user-agent': 'yoy-recovery-verify/1' }, redirect: 'follow' });
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, bytes: buf.length, sha256: sha256(buf) };
  } catch (err) {
    return { error: (err && err.message) || String(err) };
  }
}

function classify(expected, observed) {
  const o = observed || {};
  if (o.error) return 'UNVERIFIABLE';
  if (typeof o.sha256 !== 'string' || o.sha256 === '') return 'UNVERIFIABLE';
  if (o.status === 404) return 'MISSING';
  if (typeof o.status === 'number' && o.status !== 200) return 'UNVERIFIABLE';
  if (!expected || typeof expected.sha256 !== 'string') return 'UNVERIFIABLE';
  return o.sha256 === expected.sha256 ? 'MATCH' : 'MISMATCH';
}

(async () => {
  const base = (arg('base', pack.base || 'https://chat.yoyai.io') || '').replace(/\\/$/, '');
  const expect = arg('expect-buildid', pack.buildId);
  const files = pack.files || [];
  const out = [];

  if (!expect) { console.error('verify: no expected build id in PACK.json and none passed'); process.exit(2); }
  if (expect !== pack.buildId) {
    console.error('verify: --expect-buildid=' + expect + ' does not match pack buildId ' + pack.buildId);
    console.error('  you are checking the wrong pack, or the pack is older than the deploy you mean to verify');
    process.exit(2);
  }

  console.log('recovery-pack verify  build ' + pack.buildId + '  base ' + base);
  await Promise.all(files.map(async (f) => {
    const url = base + String(f.url || ('/' + f.file)).replace('{buildId}', pack.buildId);
    const obs = await probe(url);
    out.push({ file: f.file, url, state: classify(f, obs), expectedBytes: f.bytes, observedBytes: obs.bytes, expectedSha: f.sha256, observedSha: obs.sha256 });
  }));
  out.sort((a, b) => files.findIndex((f) => f.file === a.file) - files.findIndex((f) => f.file === b.file));

  for (const r of out) {
    const mark = r.state === 'MATCH' ? 'OK  ' : r.state === 'UNVERIFIABLE' ? '??  ' : 'BAD ';
    console.log('  ' + mark + r.file.padEnd(13) + r.state.padEnd(13) + (typeof r.observedBytes === 'number' ? r.observedBytes + ' B' : '') +
      (r.state === 'MISMATCH' ? '  (pack: ' + r.expectedBytes + ' B)' : ''));
  }

  const stale = out.filter((r) => r.state === 'MISMATCH').map((r) => r.file);
  const unknown = out.filter((r) => r.state === 'UNVERIFIABLE').map((r) => r.file);
  const missing = out.filter((r) => r.state === 'MISSING').map((r) => r.file);

  if (unknown.length) { console.log('\\nUNVERIFIABLE: ' + unknown.join(', ') + ' - probe failed, NOT counted as matching'); process.exit(2); }
  if (missing.length) { console.log('\\nFAIL_MISSING: ' + missing.join(', ') + ' -> 404'); process.exit(1); }
  if (!stale.length) { console.log('\\nPASS: production matches pack ' + pack.buildId + ' byte-for-byte (' + out.length + ' files)'); process.exit(0); }
  if (!stale.includes('buildid.txt')) {
    console.log('\\nFAIL_KEPT_OLD_ASSET: build id is new but ' + stale.join(', ') + ' still old.');
    console.log('  -> re-upload ONLY those from uploads/, then run verify again.');
    process.exit(1);
  }
  console.log('\\nFAIL_STALE: ' + stale.length + '/' + out.length + ' file(s) still old: ' + stale.join(', '));
  process.exit(1);
})();
`;
}

/** The double-clickable wrapper (macOS Finder runs .command in Terminal). */
function commandSource() {
  return `#!/bin/sh
# Double-click to verify production against this pack. Needs node only.
cd "$(dirname "$0")" || exit 2
printf '\\n=== Chat Link recovery pack: live verification ===\\n'
node verify-live.js
code=$?
printf '\\n(answer code %s: 0=PASS 1=FAIL 2=UNVERIFIABLE)\\n' "$code"
printf 'Press Return to close.'
read _
exit $code
`;
}

function readmeText(plan) {
  const list = plan.files.map((f, i) => '  ' + (i + 1) + '. uploads/' + f.file + '  (' + f.bytes + ' B)  ' + f.why).join('\n');
  return [
    'Chat Link production recovery pack',
    '==================================',
    '',
    'Build id : ' + plan.buildId,
    'Certified commit: ' + (plan.certifiedCommit || '(see PACK.json)'),
    'Generated: ' + new Date().toISOString(),
    '',
    'Why 4 files: production static assets regressed to an older lineage while the',
    'edge worker stayed new (W226). Measured drift is chat.js -42,168 B and',
    'index.html -1,439 B; sw.js differs only by its build-id stamp. The other 7',
    'public assets are already byte-identical, so re-uploading them is not needed.',
    '',
    'STEP 1 - upload the four files, IN THIS ORDER',
    '  Cloudflare Dashboard -> Pages -> the chat project -> Create deployment.',
    '  Drag files from uploads/ one at a time (or drag all four: the folder holds',
    '  nothing else on purpose).',
    list,
    '',
    '  Do not drag the whole recovery-pack folder: it contains VERIFY.command,',
    '  verify-live.js, PACK.json, SHA256SUMS.txt and README.txt, which must not',
    '  be published.',
    '',
    'STEP 2 - prove it landed (30 seconds)',
    '  Double-click VERIFY.command  (or: node verify-live.js)',
    '    PASS  -> production matches this pack byte-for-byte.',
    '    FAIL_KEPT_OLD_ASSET -> build id is new but some asset is still old.',
    '                           Re-upload ONLY the files it names.',
    '    FAIL_STALE / FAIL_MISSING -> the upload did not land; retry step 1.',
    '    UNVERIFIABLE -> network/HTTP error; a probe that did not run is never',
    '                    counted as a pass.',
    '',
    'STEP 3 - confirm on the phone',
    '  Open the PWA, pull to refresh twice (service worker needs one reload to',
    '  activate), then check the version shown in the app equals ' + plan.buildId + '.',
    '',
    'Offline integrity check (no network):  shasum -a 256 -c SHA256SUMS.txt',
    '',
    'Rollback:  git checkout ' + (plan.certifiedCommit || '<commit>') + ' -- deploy/chat-web && npm run deploy:chat',
    '',
    'What this pack does NOT prove:',
    '  - that the upload reached the same Cloudflare account the domain uses;',
    '  - that the service worker on an installed phone has picked it up (step 3);',
    '  - that the QR/connect/auth path works end to end (separate units).',
    '',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// I/O
// ---------------------------------------------------------------------------

function readTextStamps() {
  const buildId = safeRead(path.join(ARTIFACT_DIR, 'buildid.txt')).toString('utf8').trim();
  return { buildId };
}

function safeRead(abs) {
  try {
    return fs.readFileSync(abs);
  } catch (_err) {
    return Buffer.alloc(0);
  }
}

function measureDisk() {
  const disk = {};
  for (const spec of RECOVERY_SET) {
    const abs = path.join(ARTIFACT_DIR, spec.file);
    let buf = null;
    try {
      buf = fs.readFileSync(abs);
    } catch (_err) {
      disk[spec.file] = { exists: false, sha256: null, bytes: 0 };
      continue;
    }
    disk[spec.file] = { exists: true, sha256: sha256(buf), bytes: buf.length };
  }
  return disk;
}

function gitHead() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch (_err) {
    return null;
  }
}

function hasZip() {
  try {
    execFileSync('zip', ['-v'], { stdio: 'ignore' });
    return true;
  } catch (_err) {
    return false;
  }
}

function argValue(argv, flag) {
  const withEq = argv.find((a) => a.startsWith(flag + '='));
  if (withEq) return withEq.slice(flag.length + 1);
  const i = argv.indexOf(flag);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1];
  return null;
}

function runBuild(argv) {
  const manifestPath = argValue(argv, '--manifest') || DEFAULT_MANIFEST;
  const outRoot = path.resolve(argValue(argv, '--out') || DEFAULT_OUT);
  const allowDrifted = argv.includes('--allow-drifted');
  const wantZip = !argv.includes('--no-zip');

  if (!fs.existsSync(manifestPath)) {
    console.error('recovery-pack: no certified baseline at ' + manifestPath);
    return 2;
  }
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    console.error('recovery-pack: baseline is not valid JSON (' + err.message + ')');
    return 2;
  }

  const stamps = readTextStamps();
  const plan = buildPlan(manifest, measureDisk(), { allowDrifted });
  plan.certifiedCommit = manifest.git && manifest.git.head ? manifest.git.head : null;

  if (!plan.ok) {
    console.error('recovery-pack: REFUSED to build');
    console.error('  ' + plan.reason);
    if (plan.buildId && stamps.buildId && plan.buildId !== stamps.buildId) {
      console.error('  note: buildid.txt on disk is ' + stamps.buildId + ' but the manifest certified ' + plan.buildId);
    }
    return 1;
  }
  if (stamps.buildId && plan.buildId && stamps.buildId !== plan.buildId) {
    console.error('recovery-pack: REFUSED - buildid.txt on disk (' + stamps.buildId + ') != manifest buildId (' + plan.buildId + ')');
    console.error('  the artifact tree was re-stamped after certification; re-emit the baseline first');
    return 1;
  }

  const packDir = path.join(outRoot, 'chat-web-recovery-' + plan.buildId);
  fs.rmSync(packDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(packDir, 'uploads'), { recursive: true });

  for (const f of plan.files) {
    fs.copyFileSync(path.join(ARTIFACT_DIR, f.file), path.join(packDir, 'uploads', f.file));
  }

  const pack = {
    schema: SCHEMA,
    generatedAt: new Date().toISOString(),
    generatedBy: 'scripts/chat-link-rig/recovery-pack.js build',
    base: DEFAULT_BASE,
    buildId: plan.buildId,
    certifiedCommit: plan.certifiedCommit,
    certifiedManifest: path.relative(ROOT, manifestPath),
    uploadOrder: plan.files.map((f) => f.file),
    reason: plan.reason,
    driftAccepted: plan.drifted,
    files: plan.files.map((f) => ({ file: f.file, url: f.url, mode: f.mode, sha256: f.sha256, bytes: f.bytes, why: f.why })),
    doesNotProve: [
      'that the upload reached the Cloudflare account this domain is served from',
      'that an installed PWA has activated the new service worker',
      'that the QR / connect / auth path works end to end',
    ],
  };

  fs.writeFileSync(path.join(packDir, 'PACK.json'), JSON.stringify(pack, null, 2) + '\n');
  fs.writeFileSync(path.join(packDir, 'SHA256SUMS.txt'), sumsText(plan.files));
  fs.writeFileSync(path.join(packDir, 'verify-live.js'), verifySource());
  fs.writeFileSync(path.join(packDir, 'README.txt'), readmeText(plan));
  const cmdPath = path.join(packDir, 'VERIFY.command');
  fs.writeFileSync(cmdPath, commandSource());
  for (const p of [cmdPath, path.join(packDir, 'verify-live.js')]) {
    try {
      fs.chmodSync(p, 0o755);
    } catch (_err) {
      /* non-fatal: node verify-live.js still works */
    }
  }

  let zipPath = null;
  if (wantZip) {
    if (!hasZip()) {
      console.log('note: `zip` not found - pack written as a directory only');
    } else {
      zipPath = path.join(outRoot, 'chat-web-recovery-' + plan.buildId + '.zip');
      fs.rmSync(zipPath, { force: true });
      execFileSync('zip', ['-q', '-r', '-X', path.basename(zipPath), path.basename(packDir)], { cwd: outRoot });
    }
  }

  console.log('recovery pack built');
  console.log('  build id   ' + plan.buildId);
  console.log('  commit     ' + short(plan.certifiedCommit));
  console.log('  files      ' + plan.files.length + '  ' + plan.files.reduce((n, f) => n + f.bytes, 0) + ' B total');
  for (const f of plan.files) console.log('    ' + f.file.padEnd(13) + String(f.bytes).padStart(8) + ' B  ' + short(f.sha256));
  console.log('  dir        ' + path.relative(ROOT, packDir));
  if (zipPath) console.log('  zip        ' + path.relative(ROOT, zipPath) + '  (' + fs.statSync(zipPath).size + ' B)');
  console.log('  basis      ' + plan.reason);
  console.log('');
  console.log('verify after upload:  ' + path.relative(ROOT, path.join(packDir, 'VERIFY.command')) + '  (or node ' + path.relative(ROOT, path.join(packDir, 'verify-live.js')) + ')');
  return 0;
}

async function probeUrl(url) {
  try {
    const res = await fetch(url, { headers: { 'cache-control': 'no-cache', pragma: 'no-cache', 'user-agent': 'yoy-recovery-pack/1' }, redirect: 'follow' });
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, bytes: buf.length, sha256: sha256(buf) };
  } catch (err) {
    return { error: (err && err.message) || String(err) };
  }
}

function loadPack(dirArg) {
  const dir = path.resolve(dirArg);
  const packPath = fs.existsSync(path.join(dir, 'PACK.json')) ? path.join(dir, 'PACK.json') : dir;
  return { dir: path.dirname(packPath), pack: JSON.parse(fs.readFileSync(packPath, 'utf8')) };
}

function printDiagnosis(d) {
  console.log('');
  console.log('VERDICT: ' + d.verdict + ' - ' + d.headline);
  for (const line of d.diagnosis) console.log('  ' + line);
}

async function runVerify(argv) {
  const packArg = argValue(argv, '--pack');
  if (!packArg) {
    console.error('recovery-pack: verify needs --pack=<dir> (or run the pack\'s own VERIFY.command)');
    return 2;
  }
  let loaded;
  try {
    loaded = loadPack(packArg);
  } catch (err) {
    console.error('recovery-pack: cannot read pack (' + err.message + ')');
    return 2;
  }
  const { pack } = loaded;
  const base = (argValue(argv, '--base') || pack.base || DEFAULT_BASE).replace(/\/$/, '');
  const expect = argValue(argv, '--expect-buildid') || pack.buildId;
  const jsonOut = argValue(argv, '--json');

  if (!expect) {
    console.error('recovery-pack: no build id to expect (pack has none, --expect-buildid not given)');
    return 2;
  }
  if (pack.buildId && expect !== pack.buildId) {
    console.error('recovery-pack: --expect-buildid=' + expect + ' != pack buildId ' + pack.buildId);
    console.error('  refusing to verify a pack against a different build');
    return 2;
  }

  const results = [];
  await Promise.all((pack.files || []).map(async (f) => {
    const url = base + String(f.url || ('/' + f.file)).replace('{buildId}', pack.buildId || '');
    const obs = await probeUrl(url);
    results.push({
      file: f.file,
      url,
      mode: f.mode,
      state: classifyFile(f, obs),
      expectedBytes: f.bytes,
      observedBytes: obs.bytes,
      expectedSha256: f.sha256,
      observedSha256: obs.sha256,
      status: obs.status,
      error: obs.error || null,
    });
  }));
  const order = (pack.files || []).map((f) => f.file);
  results.sort((a, b) => order.indexOf(a.file) - order.indexOf(b.file));

  const diag = diagnose(results, { expectBuildId: expect });

  console.log('recovery-pack verify  build ' + (pack.buildId || '(none)') + '  base ' + base);
  for (const r of results) {
    const mark = r.state === 'MATCH' ? 'OK  ' : r.state === 'UNVERIFIABLE' ? '??  ' : 'BAD ';
    console.log('  ' + mark + r.file.padEnd(13) + r.state.padEnd(13) +
      (typeof r.observedBytes === 'number' ? String(r.observedBytes).padStart(8) + ' B' : '        -') +
      (r.state === 'MISMATCH' ? '   pack: ' + r.expectedBytes + ' B' : ''));
  }
  printDiagnosis(diag);

  if (jsonOut) {
    fs.mkdirSync(path.dirname(path.resolve(jsonOut)), { recursive: true });
    fs.writeFileSync(path.resolve(jsonOut), JSON.stringify({
      schema: SCHEMA, checkedAt: new Date().toISOString(), base, expectBuildId: expect, packDir: loaded.dir, verdict: diag.verdict, headline: diag.headline, diagnosis: diag.diagnosis, results,
    }, null, 2) + '\n');
    console.log('\nreport written: ' + jsonOut);
  }

  if (diag.verdict === 'PASS') return 0;
  if (diag.verdict === 'UNVERIFIABLE') return 2;
  return 1;
}

function runInspect(argv) {
  const packArg = argValue(argv, '--pack');
  if (!packArg) {
    console.error('recovery-pack: inspect needs --pack=<dir>');
    return 2;
  }
  let loaded;
  try {
    loaded = loadPack(packArg);
  } catch (err) {
    console.error('recovery-pack: cannot read pack (' + err.message + ')');
    return 2;
  }
  const { pack } = loaded;
  console.log('pack       ' + loaded.dir);
  console.log('schema     ' + pack.schema);
  console.log('build id   ' + pack.buildId);
  console.log('commit     ' + short(pack.certifiedCommit));
  console.log('generated  ' + pack.generatedAt);
  console.log('upload order:');
  (pack.uploadOrder || []).forEach((f, i) => console.log('  ' + (i + 1) + '. ' + f));
  const onDisk = pack.files.map((f) => {
    const p = path.join(loaded.dir, 'uploads', f.file);
    if (!fs.existsSync(p)) return { file: f.file, state: 'MISSING' };
    const buf = fs.readFileSync(p);
    return { file: f.file, state: sha256(buf) === f.sha256 ? 'MATCH' : 'MISMATCH', bytes: buf.length };
  });
  const bad = onDisk.filter((r) => r.state !== 'MATCH').map((r) => r.file);
  console.log('self-check uploads/: ' + (bad.length === 0 ? 'all ' + onDisk.length + ' files intact' : 'CORRUPT: ' + bad.join(', ')));
  return bad.length === 0 ? 0 : 1;
}

async function main(argv) {
  const cmd = argv[0];
  if (cmd === 'build') return runBuild(argv);
  if (cmd === 'verify') return runVerify(argv);
  if (cmd === 'inspect') return runInspect(argv);
  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') {
    console.log('usage: recovery-pack.js build [--manifest=P] [--out=D] [--no-zip] [--allow-drifted]');
    console.log('       recovery-pack.js verify --pack=D [--expect-buildid=ID] [--base=U] [--json=P]');
    console.log('       recovery-pack.js inspect --pack=D');
    return cmd ? 0 : 2;
  }
  console.error('recovery-pack: unknown command ' + JSON.stringify(cmd) + ' (expected build | verify | inspect)');
  return 2;
}

module.exports = {
  SCHEMA,
  RECOVERY_SET,
  DEFAULT_OUT,
  sha256,
  buildPlan,
  classifyFile,
  diagnose,
  sumsText,
  verifySource,
  commandSource,
  readmeText,
};

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (err) => {
    console.error('recovery-pack: fatal ' + ((err && err.stack) || err));
    process.exit(2);
  });
}
