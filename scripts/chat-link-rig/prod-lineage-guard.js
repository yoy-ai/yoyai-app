#!/usr/bin/env node
'use strict';

/**
 * prod-lineage-guard.js — W227 (PLAN unit D7, mission m-chatlink-rnd-20261024)
 *
 * THE QUESTION THIS ANSWERS, IN 30 SECONDS:
 *   "Has production been overwritten by an older lineage SINCE the last time we
 *    certified it?"  -> exit 0 IN_SYNC / exit 1 DRIFT / exit 2 UNVERIFIABLE
 *
 * WHY IT EXISTS (measured, not guessed)
 *   W166 recorded a successful deploy (buildid 97423e9eca). W225 then measured
 *   live buildid 326590cb41. W226 proved by git blob id that the live chat.js
 *   bytes exist in NO commit of this repo's 10,253-commit history. So the
 *   failure mode is not "we never deployed" and not "HTTP cache" -- it is
 *   "production static assets were replaced by an older lineage after the
 *   deploy, while the edge _worker.js stayed new".
 *
 *   Existing gates cannot catch that as a *regression*:
 *     deploy-gate.js        compares live vs repo at deploy time only.
 *     stamp-provenance.js   checks the stamp is well-formed, not the bytes.
 *     live-blob-lineage.js  says "these bytes were never committed" but needs a
 *                           hand-captured --dir and does not know what the
 *                           intended baseline WAS.
 *   None of them gives a durable per-asset fingerprint you can re-diff against
 *   tomorrow. That is what this file adds: a CERTIFIED BASELINE (sha256 + bytes
 *   per asset) plus a one-command re-diff of production against it.
 *
 * THE ONE HARD PROBLEM: stamp-only drift is not code drift
 *   Every deploy rewrites a 10-hex build id into index.html (?v=), sw.js
 *   (_BUILD_ID) and buildid.txt. W227 measured that live sw.js differs from
 *   repo HEAD by EXACTLY one line -- that stamp. A naive sha256 diff calls that
 *   "production is stale" and would have sent us chasing a redeploy of code that
 *   is already live. So every text asset carries TWO fingerprints:
 *       sha256           raw bytes
 *       sha256Unstamped  sha256 of the text with build-id tokens normalised
 *   If raw differs but unstamped matches => DRIFT_STAMP_ONLY: the code is live,
 *   only the stamp is old. If unstamped differs => DRIFT_MATERIAL: real code
 *   drift. The distinction is load-bearing, so it is unit-tested.
 *
 * THREE-VALUED, FAIL-CLOSED (house rule, see lib/buildid-provenance.js)
 *   MATCH / DRIFT_* / MISSING / ERROR. A probe that did not run can never be
 *   reported as MATCH, and an asset the manifest does not mention is never
 *   silently ignored: `check` re-reads the artifact dir and reports EXTRA files
 *   as evidence that the manifest itself is stale.
 *
 * USAGE
 *   node scripts/chat-link-rig/prod-lineage-guard.js emit [--manifest=P]
 *   node scripts/chat-link-rig/prod-lineage-guard.js check [--fast] [--json=P]
 *   node scripts/chat-link-rig/prod-lineage-guard.js check --no-net   (manifest only)
 *   node scripts/chat-link-rig/prod-lineage-guard.js check --expect-buildid=ID
 *
 *   --fast   probe only buildid.txt + chat.js + sw.js (3 requests, ~2s)
 *   --base=  override https://chat.yoyai.io
 *   --expect-buildid=ID
 *            assert the live buildid.txt IS this id (use right after an upload).
 *            It distinguishes two failures that look identical in a log:
 *              STAMP_MISMATCH                -> the upload did not apply at all
 *              STAMP_ONLY_KEPT_OLD_ASSET     -> stamp is new, bytes are old (W226)
 *            It can only ADD DRIFT/UNVERIFIABLE, never soften a verdict.
 *
 * npm aliases (guard:chat-lineage*) are pending the package.json WIP that currently
 * lives uncommitted in another wave's tree; invoke the node path until they land.
 *
 * No write access to production is possible from here: this file only does
 * GETs and reads. Publishing is deploy.js's job and requires credentials.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const ARTIFACT_DIR = path.join(ROOT, 'deploy', 'chat-web');
const DEFAULT_MANIFEST = path.join(__dirname, 'manifests', 'prod-lineage.head.json');
const SCHEMA = 'yoy.chat-web.prod-lineage/1';
const DEFAULT_BASE = 'https://chat.yoyai.io';

// Explicit, ordered list. Deliberately NOT a directory walk: a guard whose asset
// set is discovered at runtime cannot tell "asset removed" from "walk changed".
// `mode: 'presence'` means only the HTTP status is compared (used where Pages
// may rewrite the document); everything else is byte-exact.
const ASSET_SPECS = [
  { file: 'index.html', url: '/', mode: 'bytes', text: true },
  { file: 'chat.js', url: '/chat.js?v={stamp}', mode: 'bytes', text: true },
  { file: 'sw.js', url: '/sw.js', mode: 'bytes', text: true },
  { file: 'strings.js', url: '/strings.js?v={stamp}', mode: 'bytes', text: true },
  { file: 'manifest.json', url: '/manifest.json', mode: 'bytes', text: true },
  { file: 'buildid.txt', url: '/buildid.txt', mode: 'bytes', text: true, pureStamp: true },
  { file: 'icon-192.png', url: '/icon-192.png', mode: 'bytes' },
  { file: 'icon-512.png', url: '/icon-512.png', mode: 'bytes' },
  { file: 'splash-logo.png', url: '/splash-logo.png', mode: 'bytes' },
  { file: 'checkout/success/index.html', url: '/checkout/success', mode: 'presence', text: true },
  { file: 'checkout/cancel/index.html', url: '/checkout/cancel', mode: 'presence', text: true },
];

const FAST_SET = ['buildid.txt', 'chat.js', 'sw.js'];

const STAMP_TOKEN_RE = /[0-9a-f]{6,40}/g;
const STAMP_LINE_RE = /STAMP:|_BUILD_ID|\?v=[0-9a-f]{6,40}/;

// ---------------------------------------------------------------------------
// Pure core (no fs, no net, no git) -- every branch reachable from a unit test
// ---------------------------------------------------------------------------

/**
 * Normalise a text asset so that build-id tokens stop counting as content.
 * Only LINES that are visibly about the stamp are touched (see STAMP_LINE_RE);
 * stripping hex from arbitrary code would hide real drift.
 * @param {string} text
 * @param {{pureStamp?: boolean}} [opts]
 * @returns {string}
 */
function stripStamps(text, opts) {
  const o = opts || {};
  const src = typeof text === 'string' ? text : '';
  if (o.pureStamp === true) return src.replace(STAMP_TOKEN_RE, '<STAMP>');
  return src
    .split('\n')
    .map((line) => (STAMP_LINE_RE.test(line) ? line.replace(STAMP_TOKEN_RE, '<STAMP>') : line))
    .join('\n');
}

function short(h) {
  const s = typeof h === 'string' ? h : '';
  return s ? s.slice(0, 12) : '(none)';
}

/**
 * Extract the build id a text asset is pinned to.
 *
 * WHY THIS IS NOT "first hex run in the file" (W227, found by the first real run):
 *   that naive version reported live sw.js stamp = "bedded" -- the letters b/e/d
 *   are all hex digits, so the ordinary English word matched /[0-9a-f]{6,40}/.
 *   It printed `identical except build-id stamp (live bedded, repo ?)`: a
 *   verdict whose *reason* was nonsense while its *state* happened to be right.
 *   A guard that explains itself wrongly is worse than a quiet one, because the
 *   next reader trusts the explanation. Anchored patterns only.
 *
 * @param {string} text asset body
 * @param {string} file repo-relative file name (selects the anchor)
 * @returns {string} build id, or '' when the asset carries no stamp
 */
function extractStamp(text, file) {
  const src = typeof text === 'string' ? text : '';
  const name = String(file || '');
  const m =
    src.match(/_BUILD_ID\s*=\s*['"]([0-9a-f]{6,40})['"]/) ||
    src.match(/[?&]v=([0-9a-f]{6,40})/) ||
    (name === 'buildid.txt' ? src.trim().match(/^([0-9a-f]{6,40})$/) : null);
  return m ? m[1] : '';
}

/**
 * Classify one asset. Ordering is load-bearing:
 *   1. probe failure first  -- a request that did not happen says nothing about content
 *   2. absence second       -- a 404 is provable even when the manifest is odd
 *   3. 5xx / odd statuses   -- production answered badly; that is not "in sync"
 *   4. bytes, then sha256   -- cheap discriminator first, exact discriminator second
 *   5. stamp-only fallback  -- same content, different build id
 * @param {object} expected manifest asset entry
 * @param {object} observed {status, bytes, sha256, sha256Unstamped, error}
 * @returns {{state: string, detail: string}}
 */
function classifyAsset(expected, observed) {
  const e = expected || {};
  const o = observed || {};

  if (o.error) return { state: 'ERROR', detail: 'probe failed: ' + String(o.error) };

  const status = Number(o.status);
  if (!Number.isFinite(status) || status === 0) {
    return { state: 'ERROR', detail: 'no HTTP status observed' };
  }
  if (status === 404 || (status >= 400 && status < 500)) {
    return { state: 'MISSING', detail: 'HTTP ' + status + ' \u2014 asset absent from production' };
  }
  if (status >= 500) {
    return { state: 'ERROR', detail: 'HTTP ' + status + ' \u2014 production could not answer' };
  }
  if (status < 200 || status >= 300) {
    return { state: 'ERROR', detail: 'HTTP ' + status + ' \u2014 unexpected status, bytes not comparable' };
  }

  if (e.mode === 'presence') {
    return { state: 'MATCH', detail: 'HTTP 200 (presence-only asset)' };
  }
  if (!e.sha256) {
    return { state: 'ERROR', detail: 'manifest carries no sha256 for this asset' };
  }
  // W227, found by unit test 9: a 200 with no body digest observed means the
  // probe answered but its content was never hashed. Without this branch the
  // function fell through to the size/content comparisons and returned
  // DRIFT_MATERIAL from two `undefined`s -- inventing a red out of missing data.
  // Missing data is ERROR; only observed bytes may ever produce a verdict.
  if (typeof o.sha256 !== 'string' || o.sha256 === '') {
    return { state: 'ERROR', detail: 'probe returned no body digest (content was never hashed)' };
  }

  const eb = Number(e.bytes);
  const ob = Number(o.bytes);
  const sameSha = typeof o.sha256 === 'string' && o.sha256 === e.sha256;
  if (sameSha) return { state: 'MATCH', detail: 'bytes+sha256 identical (' + String(eb) + 'B)' };

  if (typeof o.sha256Unstamped === 'string' &&
      typeof e.sha256Unstamped === 'string' &&
      o.sha256Unstamped === e.sha256Unstamped) {
    return {
      state: 'DRIFT_STAMP_ONLY',
      detail: 'identical except build-id stamp (live ' + String(o.stamp || '?') +
        ', repo ' + String(e.stamp || '?') + ') \u2014 code IS live',
    };
  }

  if (Number.isFinite(eb) && Number.isFinite(ob) && eb !== ob) {
    const delta = ob - eb;
    return {
      state: 'DRIFT_MATERIAL',
      detail: 'bytes ' + String(ob) + ' != ' + String(eb) + ' (' + (delta > 0 ? '+' : '') + String(delta) +
        'B); sha256 ' + short(o.sha256) + ' != ' + short(e.sha256),
    };
  }

  return {
    state: 'DRIFT_MATERIAL',
    detail: 'same size (' + String(ob) + 'B) but different content; sha256 ' +
      short(o.sha256) + ' != ' + short(e.sha256),
  };
}

/**
 * Whole-production verdict.
 * @param {object} manifest
 * @param {object} observations map file -> observation
 * @param {{expectedFiles?: string[]}} [opts]
 * @returns {object} verdict
 */
function computeVerdict(manifest, observations, opts) {
  const m = manifest || {};
  const obs = observations || {};
  const o = opts || {};
  const assets = Array.isArray(m.assets) ? m.assets : [];

  const problems = [];
  if (!m.schema || m.schema !== SCHEMA) problems.push('manifest schema is not ' + SCHEMA);
  if (assets.length === 0) problems.push('manifest lists zero assets');
  if (!m.buildId) problems.push('manifest carries no buildId');
  if (problems.length > 0) {
    return {
      overall: 'UNVERIFIABLE',
      reason: problems.join('; '),
      assets: [],
      counts: { MATCH: 0, DRIFT_STAMP_ONLY: 0, DRIFT_MATERIAL: 0, MISSING: 0, ERROR: 0 },
      minimalUploadSet: [],
      extraInArtifact: [],
    };
  }

  // W227, found by running --fast: a PARTIAL probe must judge only what it
  // probed. Without this scope the 8 unprobed assets became NOT_OBSERVED ->
  // ERROR -> DRIFT, and a 3-request check ordered an 11-file upload.
  const only = Array.isArray(o.onlyFiles) && o.onlyFiles.length > 0 ? new Set(o.onlyFiles) : null;
  const considered = only ? assets.filter((a) => only.has(a.file)) : assets;
  const notProbed = only ? assets.filter((a) => !only.has(a.file)).map((a) => a.file) : [];

  const counts = { MATCH: 0, DRIFT_STAMP_ONLY: 0, DRIFT_MATERIAL: 0, MISSING: 0, ERROR: 0 };
  const rows = considered.map((e) => {
    const observed = Object.prototype.hasOwnProperty.call(obs, e.file)
      ? obs[e.file]
      : { error: 'NOT_OBSERVED (guard never probed this asset)' };
    const verdict = classifyAsset(e, observed);
    counts[verdict.state] = (counts[verdict.state] || 0) + 1;
    return {
      file: e.file,
      url: e.url,
      mode: e.mode || 'bytes',
      state: verdict.state,
      detail: verdict.detail,
      expectedBytes: e.bytes,
      expectedSha256: e.sha256,
      observedBytes: observed.bytes === undefined ? null : observed.bytes,
      observedSha256: observed.sha256 || null,
      observedStatus: observed.status === undefined ? null : observed.status,
    };
  });

  const driftCount = counts.DRIFT_MATERIAL + counts.DRIFT_STAMP_ONLY + counts.MISSING;
  let overall;
  if (driftCount > 0) overall = 'DRIFT';
  else if (counts.ERROR > 0) overall = 'UNVERIFIABLE';
  else overall = 'IN_SYNC';

  const known = new Set(assets.map((a) => a.file));
  const extraInArtifact = Array.isArray(o.expectedFiles)
    ? o.expectedFiles.filter((f) => !known.has(f))
    : [];

  return {
    overall,
    reason: overall === 'IN_SYNC'
      ? 'every probed asset matches the certified baseline'
      : overall === 'DRIFT'
        ? driftCount + ' asset(s) do not match the certified baseline'
        : counts.ERROR + ' asset(s) could not be probed',
    assets: rows,
    counts,
    scope: only
      ? 'partial (probed ' + rows.length + ' of ' + assets.length + ' assets)'
      : 'full (probed ' + rows.length + ' of ' + assets.length + ' assets)',
    notProbed,
    // The actionable artefact: what a recovery deploy must actually upload.
    minimalUploadSet: rows.filter((r) => r.state !== 'MATCH').map((r) => r.file),
    extraInArtifact,
  };
}

/**
 * Is the repo-side stamp self-consistent? A deploy with an inconsistent stamp is
 * invisible for up to 4h at the edge (see DEPLOY-RUNBOOK.md "cache trap"), so
 * this is a precondition of the recovery pack, not a nicety.
 * @param {{buildId: string, indexChatJs: string, indexStrings: string, swBuildId: string}} s
 */
function computeStampGate(s) {
  const v = s || {};
  const buildId = String(v.buildId || '');
  if (!/^[0-9a-f]{6,40}$/.test(buildId)) {
    return { ok: false, detail: 'buildid.txt is not a build id (' + JSON.stringify(buildId) + ')' };
  }
  const bad = [];
  if (v.indexChatJs !== buildId) bad.push('index.html chat.js ?v=' + String(v.indexChatJs));
  if (v.indexStrings !== buildId) bad.push('index.html strings.js ?v=' + String(v.indexStrings));
  if (v.swBuildId !== buildId) bad.push('sw.js _BUILD_ID=' + String(v.swBuildId));
  if (bad.length > 0) {
    return {
      ok: false,
      detail: 'stamp is stale: buildid.txt=' + buildId + ' but ' + bad.join(', ') +
        ' \u2014 run `npm run stamp:chat`',
    };
  }
  return { ok: true, detail: 'buildid.txt, index.html ?v= and sw.js _BUILD_ID all agree on ' + buildId };
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** git blob id, computed without shelling out: sha1('blob <len>\0' + content) */
function gitBlobId(buf) {
  return crypto.createHash('sha1').update('blob ' + buf.length + '\0').update(buf).digest('hex');
}

// ---------------------------------------------------------------------------
// World-observing layer
// ---------------------------------------------------------------------------

function git(args) {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch (err) {
    return '';
  }
}

function readTextStamps() {
  const bid = safeRead(path.join(ARTIFACT_DIR, 'buildid.txt')).toString('utf8').trim();
  const html = safeRead(path.join(ARTIFACT_DIR, 'index.html')).toString('utf8');
  const sw = safeRead(path.join(ARTIFACT_DIR, 'sw.js')).toString('utf8');
  const pick = (text, re) => {
    const m = text.match(re);
    return m ? m[1] : '';
  };
  return {
    buildId: bid,
    indexChatJs: pick(html, /chat\.js\?v=([0-9a-f]{6,40})/),
    indexStrings: pick(html, /strings\.js\?v=([0-9a-f]{6,40})/),
    swBuildId: pick(sw, /_BUILD_ID\s*=\s*['"]([0-9a-f]{6,40})['"]/),
  };
}

function safeRead(file) {
  try {
    return fs.readFileSync(file);
  } catch (err) {
    return Buffer.alloc(0);
  }
}

function emitManifest() {
  const stamps = readTextStamps();
  const assets = [];
  for (const spec of ASSET_SPECS) {
    const abs = path.join(ARTIFACT_DIR, spec.file);
    const buf = safeRead(abs);
    const entry = {
      file: spec.file,
      url: spec.url.replace('{stamp}', stamps.buildId),
      mode: spec.mode,
      bytes: buf.length,
      sha256: sha256(buf),
      gitBlob: gitBlobId(buf),
      lastCommit: git(['log', '-1', '--format=%H %cI', '--', path.join('deploy/chat-web', spec.file)]).split(' ')[0] || null,
    };
    if (spec.text === true && buf.length > 0) {
      entry.sha256Unstamped = sha256(Buffer.from(stripStamps(buf.toString('utf8'), { pureStamp: spec.pureStamp === true }), 'utf8'));
      entry.stamp = extractStamp(buf.toString('utf8'), spec.file);
    }
    assets.push(entry);
  }

  const stampGate = computeStampGate(stamps);
  const dirty = git(['status', '--porcelain', '--', 'deploy/chat-web']);

  return {
    schema: SCHEMA,
    generatedAt: new Date().toISOString(),
    generatedBy: 'scripts/chat-link-rig/prod-lineage-guard.js emit',
    base: DEFAULT_BASE,
    buildId: stamps.buildId,
    stamp: {
      indexHtmlChatJs: stamps.indexChatJs,
      indexHtmlStrings: stamps.indexStrings,
      swBuildId: stamps.swBuildId,
      consistent: stampGate.ok,
      detail: stampGate.detail,
    },
    git: {
      head: git(['rev-parse', 'HEAD']) || null,
      branch: git(['rev-parse', '--abbrev-ref', 'HEAD']) || null,
      artifactTreeClean: dirty === '',
      artifactTreeDirtyPaths: dirty === '' ? [] : dirty.split('\n'),
    },
    assets,
    recovery: {
      // Written into the manifest so the recovery pack cannot drift from the tool.
      deploy: 'npm run stamp:chat && npm run gate:chat && npm run deploy:chat',
      dryRun: 'npm run deploy:chat:dry',
      verify: 'npm run guard:chat-lineage',
      rollbackOneCommand: 'git checkout <certifiedCommit> -- deploy/chat-web && npm run deploy:chat',
      certifiedCommitIs: 'git.head above \u2014 every asset sha256 in this file is reproducible from it',
    },
  };
}

async function probe(url, spec) {
  const headers = { 'cache-control': 'no-cache', pragma: 'no-cache', 'user-agent': 'yoy-prod-lineage-guard/1' };
  try {
    const res = await fetch(url, { headers, redirect: 'follow' });
    const buf = Buffer.from(await res.arrayBuffer());
    const out = { status: res.status, bytes: buf.length, sha256: sha256(buf) };
    if (spec && spec.text === true && buf.length > 0 && buf.length < 4 * 1024 * 1024) {
      const text = buf.toString('utf8');
      out.sha256Unstamped = sha256(Buffer.from(stripStamps(text, { pureStamp: spec.pureStamp === true }), 'utf8'));
      out.stamp = extractStamp(text, spec.file);
    }
    return out;
  } catch (err) {
    return { error: (err && err.message) || String(err) };
  }
}

async function runCheck(argv) {
  const manifestPath = argValue(argv, '--manifest') || DEFAULT_MANIFEST;
  const base = (argValue(argv, '--base') || DEFAULT_BASE).replace(/\/$/, '');
  const jsonOut = argValue(argv, '--json');
  const fast = argv.includes('--fast');
  const noNet = argv.includes('--no-net');
  // W228: --expect-buildid answers a different question from "is production
  // stale?" -- "did the upload I just did actually land?" A CDN can accept an
  // upload and keep the old asset (W226). Without this flag, a check run right
  // after an upload cannot tell "deployed, and I am looking at the old stamp"
  // from "deployed, stamp is new, code is stale".
  const expectBuildId = argValue(argv, '--expect-buildid');

  if (!fs.existsSync(manifestPath)) {
    console.error('prod-lineage-guard: no certified baseline at ' + manifestPath);
    console.error('  create one from the current artifact tree: npm run guard:chat-lineage:emit');
    return 2;
  }
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    console.error('prod-lineage-guard: baseline is not valid JSON (' + err.message + ')');
    return 2;
  }

  const specs = fast
    ? ASSET_SPECS.filter((s) => FAST_SET.includes(s.file))
    : ASSET_SPECS;

  const observations = {};
  if (noNet) {
    for (const spec of specs) observations[spec.file] = { error: 'network disabled (--no-net)' };
  } else {
    await Promise.all(specs.map(async (spec) => {
      const url = base + spec.url.replace('{stamp}', manifest.buildId || '');
      observations[spec.file] = await probe(url, spec);
      observations[spec.file].url = url;
    }));
  }

  const expectedFiles = ASSET_SPECS.filter((s) => fs.existsSync(path.join(ARTIFACT_DIR, s.file))).map((s) => s.file);
  const verdict = computeVerdict(manifest, observations, {
    expectedFiles,
    onlyFiles: fast ? FAST_SET : null,
  });
  verdict.base = base;
  verdict.manifestPath = path.relative(ROOT, manifestPath);
  verdict.manifestBuildId = manifest.buildId;
  verdict.manifestGitHead = manifest.git && manifest.git.head ? manifest.git.head : null;
  verdict.checkedAt = new Date().toISOString();
  verdict.fast = fast;
  verdict.networkDisabled = noNet;
  verdict.recovery = manifest.recovery || null;

  // --expect-buildid enforcement (W228).
  // Two distinct failures are possible and they must NOT be conflated:
  //   (a) live buildid.txt != expected        -> the upload did not apply at all
  //   (b) live buildid.txt == expected, but a
  //       text/asset body is DRIFT_MATERIAL    -> kept-old-asset (W226's shape)
  // (b) is already visible in the per-asset states, so this block only has to
  // own (a). It never softens a DRIFT into IN_SYNC: it can only add DRIFT.
  if (expectBuildId) {
    const obs = observations['buildid.txt'] || {};
    const liveBuildId = typeof obs.stamp === 'string' && obs.stamp !== '' ? obs.stamp : null;
    verdict.expectBuildId = expectBuildId;
    verdict.liveBuildId = liveBuildId;
    if (fast === false && observations['buildid.txt'] === undefined) {
      verdict.expectBuildIdState = 'NOT_PROBED';
      verdict.overall = 'UNVERIFIABLE';
    } else if (obs.error) {
      verdict.expectBuildIdState = 'UNVERIFIABLE';
      verdict.overall = 'UNVERIFIABLE';
    } else if (liveBuildId === null) {
      verdict.expectBuildIdState = 'UNPARSEABLE';
      verdict.overall = 'UNVERIFIABLE';
    } else if (liveBuildId !== expectBuildId) {
      verdict.expectBuildIdState = 'STAMP_MISMATCH';
      verdict.overall = 'DRIFT';
      if (!Array.isArray(verdict.expectBuildIdNotes)) verdict.expectBuildIdNotes = [];
      verdict.expectBuildIdNotes.push(
        'live buildid.txt is ' + liveBuildId + ' but --expect-buildid=' + expectBuildId +
        ' -> the upload did not apply (or was published to a different project/account)',
      );
    } else {
      // Stamp landed. Whether the BYTES landed is answered by the per-asset states.
      const material = verdict.assets
        .filter((r) => r.state === 'DRIFT_MATERIAL' || r.state === 'MISSING')
        .map((r) => r.file);
      verdict.expectBuildIdState = material.length === 0 ? 'STAMP_AND_BYTES' : 'STAMP_ONLY_KEPT_OLD_ASSET';
      if (material.length > 0) {
        verdict.overall = 'DRIFT';
        if (!Array.isArray(verdict.expectBuildIdNotes)) verdict.expectBuildIdNotes = [];
        verdict.expectBuildIdNotes.push(
          'build id ' + expectBuildId + ' IS live, but ' + material.join(', ') +
          ' still hold old bytes -> KEPT-OLD-ASSET (a CDN reporting success while keeping the old file)',
        );
      }
    }
  }

  printVerdict(verdict);
  if (jsonOut) {
    fs.mkdirSync(path.dirname(path.resolve(jsonOut)), { recursive: true });
    fs.writeFileSync(path.resolve(jsonOut), JSON.stringify(verdict, null, 2) + '\n');
    console.log('\nreport written: ' + jsonOut);
  }

  if (verdict.overall === 'IN_SYNC') return 0;
  if (verdict.overall === 'DRIFT') return 1;
  return 2;
}

function printVerdict(v) {
  const label = {
    IN_SYNC: 'IN_SYNC',
    DRIFT: 'DRIFT (production does not match the certified baseline)',
    UNVERIFIABLE: 'UNVERIFIABLE (the guard could not certify)',
  }[v.overall] || v.overall;

  console.log('prod-lineage-guard \u2014 ' + v.base + '  vs  ' + v.manifestPath);
  console.log('certified baseline: buildId ' + String(v.manifestBuildId) + ' @ ' +
    String((v.manifestGitHead || '').slice(0, 10)) + (v.fast ? '   [--fast: 3 assets]' : ''));
  console.log('');
  console.log('STATE              BYTES(exp/obs)      FILE');
  for (const r of v.assets) {
    const b = String(r.expectedBytes === null ? '-' : r.expectedBytes) + '/' +
      String(r.observedBytes === null ? '-' : r.observedBytes);
    console.log(r.state.padEnd(18) + b.padEnd(20) + r.file);
    if (r.state !== 'MATCH') console.log(' '.repeat(18) + r.detail);
  }
  if (v.extraInArtifact.length > 0) {
    console.log('\nEXTRA in artifact tree but not in baseline (regenerate the baseline): ' + v.extraInArtifact.join(', '));
  }
  if (Array.isArray(v.notProbed) && v.notProbed.length > 0) {
    console.log('\nscope: ' + v.scope + ' \u2014 NOT checked: ' + v.notProbed.join(', ') +
      ' (run a full check before declaring recovery done)');
  }
  console.log('\ncounts: ' + JSON.stringify(v.counts));
  if (v.expectBuildId) {
    console.log('\nexpected build id: ' + v.expectBuildId + '   live: ' + String(v.liveBuildId) +
      '   state: ' + String(v.expectBuildIdState));
    for (const n of (v.expectBuildIdNotes || [])) console.log('  ' + n);
  }
  console.log('VERDICT: ' + label);
  if (v.minimalUploadSet.length > 0) {
    console.log('\nMINIMAL RECOVERY UPLOAD SET (' + v.minimalUploadSet.length + ' file(s)): ' + v.minimalUploadSet.join(', '));
    const material = v.assets.filter((r) => r.state === 'DRIFT_MATERIAL' || r.state === 'MISSING').map((r) => r.file);
    console.log('  real code drift : ' + (material.length ? material.join(', ') : '(none)'));
    const stampOnly = v.assets.filter((r) => r.state === 'DRIFT_STAMP_ONLY').map((r) => r.file);
    console.log('  stamp only      : ' + (stampOnly.length ? stampOnly.join(', ') : '(none)'));
    console.log('\n  next: ' + (v.recovery && v.recovery.deploy ? v.recovery.deploy : 'npm run deploy:chat'));
    console.log('  undo: ' + (v.recovery && v.recovery.rollbackOneCommand
      ? v.recovery.rollbackOneCommand.replace('<certifiedCommit>', String((v.manifestGitHead || '').slice(0, 10) || '<commit>'))
      : 'git checkout <commit> -- deploy/chat-web'));
  }
}

function argValue(argv, name) {
  const hit = argv.find((a) => a.startsWith(name + '='));
  return hit ? hit.slice(name.length + 1) : null;
}

async function main(argv) {
  const cmd = argv[0] || 'check';
  if (cmd === 'emit') {
    const manifest = emitManifest();
    const out = argValue(argv, '--manifest') || DEFAULT_MANIFEST;
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(path.resolve(out), JSON.stringify(manifest, null, 2) + '\n');
    console.log('baseline written: ' + path.relative(ROOT, path.resolve(out)));
    console.log('buildId ' + manifest.buildId + '  assets ' + manifest.assets.length +
      '  total ' + manifest.assets.reduce((n, a) => n + a.bytes, 0) + 'B  git ' + String(manifest.git.head).slice(0, 10) +
      (manifest.git.artifactTreeClean ? ' (artifact tree clean)' : ' (ARTIFACT TREE DIRTY: ' + manifest.git.artifactTreeDirtyPaths.join(', ') + ')'));
    console.log('stamp gate: ' + (manifest.stamp.consistent ? 'OK' : 'FAIL') + ' \u2014 ' + manifest.stamp.detail);
    return manifest.stamp.consistent ? 0 : 1;
  }
  if (cmd === 'check') return runCheck(argv);
  if (cmd === '--help' || cmd === '-h' || cmd === 'help') {
    console.log('usage: prod-lineage-guard.js emit [--manifest=P] | check [--fast] [--json=P] [--base=U] [--no-net] [--expect-buildid=ID]');
    return 0;
  }
  console.error('prod-lineage-guard: unknown command ' + JSON.stringify(cmd) +
    ' (expected emit | check)');
  return 2;
}

module.exports = {
  SCHEMA,
  ASSET_SPECS,
  FAST_SET,
  stripStamps,
  extractStamp,
  classifyAsset,
  computeVerdict,
  computeStampGate,
  gitBlobId,
  sha256,
  emitManifest,
};

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (err) => {
    console.error('prod-lineage-guard: fatal ' + ((err && err.stack) || err));
    process.exit(2);
  });
}
