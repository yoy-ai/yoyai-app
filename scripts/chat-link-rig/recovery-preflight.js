#!/usr/bin/env node
'use strict';

/**
 * recovery-preflight.js — W229 (PLAN unit D9, mission m-chatlink-rnd-20261024)
 *
 * THE JOB, IN ONE SENTENCE
 *   Answer — with no network, in milliseconds — "can the 4-file recovery pack be
 *   built from this tree RIGHT NOW, and are all four files certified?", so that a
 *   green deploy gate implies a buildable recovery path instead of merely
 *   implying an optimistic log line.
 *
 * WHY THIS EXISTS (measured, not imagined)
 *   W227 established that production static assets are an OLDER lineage than repo
 *   HEAD: chat.js -42,168 B, index.html -1,439 B, sw.js/buildid.txt stamp-only.
 *   W228 shipped the double-click pack that fixes it. But NOTHING enforced that
 *   the pack can still be BUILT. `recovery-pack build` refuses when the artifact
 *   tree has drifted from the certified baseline (`prod-lineage.head.json`) — and
 *   that refusal is correct, because a pack whose hashes lie is worse than no
 *   pack. The gap is the other side of the equivalence:
 *
 *       "build succeeded"  <=>  "all four upload files are certified"
 *
 *   before W229 that equivalence was maintained by a human remembering to run
 *   the builder. W226 is the standing proof of what human memory is worth: an
 *   upload "succeeded", production still regressed, and the regression lived in
 *   NO commit of this repo.
 *
 * WHAT THIS FILE IS *NOT*
 *   - It is not a verifier. It makes ZERO network calls. Whether live is fixed is
 *     `recovery-pack verify` / `prod-lineage-guard check`'s job.
 *   - It is not a second opinion on the manifest. It imports RECOVERY_SET and
 *     buildPlan from recovery-pack.js, so the upload set and the certification
 *     rule have exactly ONE definition in this repo. A duplicated file list is
 *     how "the pack" and "the check" slowly stop describing the same four files.
 *
 * THREE DESIGN DECISIONS THAT ARE NOT COSMETIC
 *   1. NOT-CERTIFIED is a distinct state, not a boolean `ok:false`.
 *      MISSING / DRIFT / STAMP_MISMATCH demand three different remedies (restore
 *      a file from the certified commit / revert or re-emit the baseline /
 *      re-emit because the tree was re-stamped after certification). Collapsing
 *      them into one red X is the W184 "hunt a bug that does not exist" shape.
 *   2. STAMP_MISMATCH is checked SEPARATELY from bytes, because W226's accident
 *      was "stamp updated, bytes kept". Bytes alone cannot see a half-stamp in
 *      which the file that embeds the stamp is the file that was reverted; the
 *      stamps are read from two independent sites (buildid.txt and sw.js) and
 *      compared against the manifest's buildId.
 *   3. Exit codes are three-valued and fail-closed, matching the house rule used
 *      by deploy-gate / prod-lineage-guard: 0 CERTIFIED, 1 not-certified (a real
 *      defect), 2 UNVERIFIABLE (manifest unreadable — never counted as pass).
 *
 * USAGE
 *   node scripts/chat-link-rig/recovery-preflight.js                 # human
 *   node scripts/chat-link-rig/recovery-preflight.js --json          # machine
 *   node scripts/chat-link-rig/recovery-preflight.js --json=out.json # + file
 *   node scripts/chat-link-rig/recovery-preflight.js --manifest=P --dir=D
 *
 * Library:
 *   const { preflight, evaluate, measure, readStamps } = require('./recovery-preflight');
 *   const r = preflight();               // real repo paths
 *   r.verdict  -> 'CERTIFIED' | 'MISSING' | 'DRIFT' | 'STAMP_MISMATCH' | 'UNVERIFIABLE'
 *   r.buildable -> r.verdict === 'CERTIFIED'   (i.e. recovery-pack build will not refuse)
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Single source of truth: the upload set and the certification rule live in
// recovery-pack.js and are IMPORTED, never restated here.
const { RECOVERY_SET, buildPlan } = require('./recovery-pack');

const ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_MANIFEST = path.join(__dirname, 'manifests', 'prod-lineage.head.json');
const DEFAULT_ARTIFACT = path.join(ROOT, 'deploy', 'chat-web');
const SCHEMA = 'yoy.chat-web.recovery-preflight/1';

// ---------------------------------------------------------------------------
// I/O (thin, injectable — every path is a parameter so tests need no repo)
// ---------------------------------------------------------------------------

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * Read the two independent on-disk stamp sites.
 * A missing site is reported as null + an error string; it is NEVER silently
 * treated as "agrees".
 */
function readStamps(dir) {
  const out = { buildidTxt: null, swBuildId: null, errors: [] };
  try {
    const raw = fs.readFileSync(path.join(dir, 'buildid.txt'), 'utf8').trim();
    out.buildidTxt = raw || null;
    if (!raw) out.errors.push('buildid.txt is empty');
  } catch (err) {
    out.errors.push('buildid.txt: ' + ((err && err.code) || 'read error'));
  }
  try {
    const sw = fs.readFileSync(path.join(dir, 'sw.js'), 'utf8');
    const m = sw.match(/const _BUILD_ID = '([0-9a-f]{6,40})';/);
    out.swBuildId = m ? m[1] : null;
    if (!m) out.errors.push('sw.js: no _BUILD_ID marker');
  } catch (err) {
    out.errors.push('sw.js: ' + ((err && err.code) || 'read error'));
  }
  return out;
}

/** Measure the certified upload set on disk: sha256 + bytes, or exists:false. */
function measure(dir) {
  const disk = {};
  const errors = [];
  for (const spec of RECOVERY_SET) {
    let buf = null;
    try {
      buf = fs.readFileSync(path.join(dir, spec.file));
    } catch (err) {
      disk[spec.file] = { exists: false, sha256: null, bytes: 0 };
      errors.push(spec.file + ': ' + ((err && err.code) || 'read error'));
      continue;
    }
    disk[spec.file] = { exists: true, sha256: sha256(buf), bytes: buf.length };
  }
  return { disk, errors };
}

function loadManifest(manifestPath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    return { manifest: parsed, error: null };
  } catch (err) {
    return { manifest: null, error: ((err && err.message) || 'unreadable') };
  }
}

// ---------------------------------------------------------------------------
// Pure core — no fs, no net. Every branch is unit-tested.
// ---------------------------------------------------------------------------

/**
 * @param {{manifest:object|null, disk:object, stamps:object, readErrors?:string[]}} input
 * @returns {{schema:string, verdict:string, buildable:boolean, buildId:string|null,
 *            files:Array, missing:string[], drifted:string[],
 *            stamps:object, reasons:string[], remedy:string|null}}
 */
function evaluate(input) {
  const inp = input || {};
  const manifest = inp.manifest;
  const disk = inp.disk || {};
  const stamps = inp.stamps || {};
  const readErrors = inp.readErrors || [];

  const out = {
    schema: SCHEMA,
    verdict: 'UNVERIFIABLE',
    buildable: false,
    buildId: null,
    files: [],
    missing: [],
    drifted: [],
    stamps: {
      buildidTxt: stamps.buildidTxt || null,
      swBuildId: stamps.swBuildId || null,
      manifestBuildId: null,
    },
    reasons: [],
    remedy: null,
  };

  // 1. The baseline itself must be usable. No manifest => UNVERIFIABLE, never PASS.
  if (!manifest || typeof manifest !== 'object' || !Array.isArray(manifest.assets)) {
    out.reasons.push('certified baseline is unreadable or has no assets[]');
    out.remedy = 're-emit the baseline: node scripts/chat-link-rig/prod-lineage-guard.js emit';
    return out;
  }
  out.buildId = manifest.buildId || null;
  out.stamps.manifestBuildId = out.buildId;

  // 2. Reuse the pack builder's own certification rule. If this ever diverges
  //    from what `recovery-pack build` decides, the equivalence D9 asserts is
  //    fiction — so we call the same function instead of copying it.
  const plan = buildPlan(manifest, disk, { allowDrifted: false });
  out.missing = plan.missing.slice();
  out.drifted = plan.drifted.slice();
  out.files = plan.files.map((f) => ({
    file: f.file,
    bytes: f.bytes,
    sha256: f.sha256,
    certSha256: f.manifestSha256,
    certBytes: f.manifestBytes,
    state: f.manifestSha256 === f.sha256 && f.manifestBytes === f.bytes ? 'CERTIFIED' : 'DRIFT',
  }));

  const stampFaults = [];
  if (!stamps.buildidTxt) stampFaults.push('buildid.txt unreadable/empty');
  else if (out.buildId && stamps.buildidTxt !== out.buildId) stampFaults.push('buildid.txt=' + stamps.buildidTxt);
  if (!stamps.swBuildId) stampFaults.push('sw.js _BUILD_ID unreadable');
  else if (out.buildId && stamps.swBuildId !== out.buildId) stampFaults.push('sw.js _BUILD_ID=' + stamps.swBuildId);
  out.reasons.push.apply(out.reasons, readErrors);

  // 3. Precedence: MISSING (cannot build at all) > DRIFT > STAMP_MISMATCH.
  if (out.missing.length > 0) {
    out.verdict = 'MISSING';
    out.reasons.push('not in the artifact tree: ' + out.missing.join(', '));
    out.remedy = 'restore from the certified commit: git checkout ' +
      shortCommit(manifest) + ' -- deploy/chat-web';
    return out;
  }

  if (out.drifted.length > 0) {
    out.verdict = 'DRIFT';
    out.reasons.push('bytes differ from the certified baseline: ' + out.drifted.join('; '));
    // A re-stamp rewrites exactly these two files, so stamp mismatch + drift on
    // sw.js/buildid.txt is not "someone edited code" — it is "the baseline is
    // older than the tree". Different remedy, so we say which one it is.
    if (stampFaults.length > 0) {
      out.reasons.push('stamp sites disagree with the baseline (' + stampFaults.join(', ') +
        ') => the tree was re-stamped AFTER certification');
      out.remedy = 're-emit the baseline before building a pack: node scripts/chat-link-rig/prod-lineage-guard.js emit';
    } else {
      out.remedy = 'revert to the certified commit (' + shortCommit(manifest) +
        ') or re-emit the baseline if this change is intended: node scripts/chat-link-rig/prod-lineage-guard.js emit';
    }
    return out;
  }

  if (stampFaults.length > 0) {
    out.verdict = 'STAMP_MISMATCH';
    out.reasons.push('bytes are certified but the stamp sites disagree with the baseline: ' + stampFaults.join(', '));
    out.remedy = 're-emit the baseline: node scripts/chat-link-rig/prod-lineage-guard.js emit';
    return out;
  }

  out.verdict = 'CERTIFIED';
  out.buildable = true;
  return out;
}

function shortCommit(manifest) {
  const head = manifest && manifest.git && manifest.git.head;
  return head ? String(head).slice(0, 10) : '<certified commit>';
}

/** Full run against real (or injected) paths. */
function preflight(opts) {
  const o = opts || {};
  const artifactDir = o.artifactDir || DEFAULT_ARTIFACT;
  const manifestPath = o.manifestPath || DEFAULT_MANIFEST;

  const loaded = loadManifest(manifestPath);
  if (loaded.error) {
    const out = evaluate({ manifest: null, disk: {}, stamps: {} });
    out.reasons.push('baseline at ' + manifestPath + ': ' + loaded.error);
    out.paths = { artifactDir, manifestPath };
    return out;
  }
  const measured = measure(artifactDir);
  const stamps = readStamps(artifactDir);
  const out = evaluate({
    manifest: loaded.manifest,
    disk: measured.disk,
    stamps,
    readErrors: measured.errors.concat(stamps.errors),
  });
  out.paths = { artifactDir, manifestPath };
  out.measuredAt = new Date().toISOString();
  return out;
}

const EXIT = { CERTIFIED: 0, MISSING: 1, DRIFT: 1, STAMP_MISMATCH: 1, UNVERIFIABLE: 2 };

function argValue(argv, flag) {
  const withEq = argv.find((a) => a.startsWith(flag + '='));
  if (withEq) return withEq.slice(flag.length + 1);
  const i = argv.indexOf(flag);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1];
  return null;
}

function main(argv) {
  const manifestPath = argValue(argv, '--manifest') || DEFAULT_MANIFEST;
  const artifactDir = argValue(argv, '--dir') || DEFAULT_ARTIFACT;
  const result = preflight({ manifestPath, artifactDir });
  const code = EXIT[result.verdict] === undefined ? 2 : EXIT[result.verdict];

  const jsonArg = argv.find((a) => a === '--json' || a.startsWith('--json='));
  if (jsonArg) {
    const text = JSON.stringify(result, null, 2) + '\n';
    const dest = jsonArg.includes('=') ? jsonArg.split('=').slice(1).join('=') : null;
    if (dest) fs.writeFileSync(dest, text);
    process.stdout.write(text);
  } else {
    console.log('\nRecovery preflight — ' + result.verdict + '  (offline, no network)');
    console.log('─'.repeat(78));
    console.log('artifact    ' + result.paths.artifactDir);
    console.log('baseline    ' + result.paths.manifestPath + '  buildId=' + (result.buildId || '(none)'));
    console.log('stamps      buildid.txt=' + (result.stamps.buildidTxt || '?') +
      '  sw.js=' + (result.stamps.swBuildId || '?') +
      '  manifest=' + (result.stamps.manifestBuildId || '?'));
    for (const f of result.files) {
      console.log('  ' + (f.state === 'CERTIFIED' ? '✅' : '❌') + ' ' + f.file.padEnd(14) +
        String(f.bytes).padStart(7) + 'B  disk=' + String(f.sha256 || '').slice(0, 12) +
        '  cert=' + String(f.certSha256 || '').slice(0, 12));
    }
    for (const r of result.reasons) console.log('  · ' + r);
    console.log('─'.repeat(78));
    if (result.buildable) {
      console.log('VERDICT: CERTIFIED — recovery-pack build will succeed for all ' + result.files.length + ' files.');
    } else {
      console.log('VERDICT: ' + result.verdict + ' — the recovery pack CANNOT be built from this tree.');
      if (result.remedy) console.log('         remedy: ' + result.remedy);
    }
    console.log('exit=' + code + '\n');
  }
  return code;
}

module.exports = {
  SCHEMA,
  EXIT,
  DEFAULT_MANIFEST,
  DEFAULT_ARTIFACT,
  sha256,
  evaluate,
  measure,
  readStamps,
  loadManifest,
  preflight,
};

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}
