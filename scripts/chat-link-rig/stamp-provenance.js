#!/usr/bin/env node
/**
 * stamp-provenance.js — W198
 *
 * QUESTION THIS ANSWERS (and nothing else):
 *   Could the `_BUILD_ID` sitting in the live sw.js have been PRODUCED by
 *   stamping the bytes that are actually being served — or is it a stamp carried
 *   in from some other content set that is not on the server at all?
 *
 * WHY IT EXISTS (W197 could not answer this)
 *   deploy-gate C7 and W197's sw-convergence both compare ids for EQUALITY:
 *   "do the six sites agree?". Equality of coordinates is necessary but not
 *   sufficient — an id can be agreeably wrong. If a stamp was hand-edited, or
 *   copied from a sibling artifact, or written by a build that was never
 *   committed, every site can agree on a number that no set of bytes on this
 *   planet produces. W198's live measurement is exactly that case:
 *
 *     sw.js  _BUILD_ID   = 960f8c63ae   (live, 2026-10-27T03:29Z)
 *     derived from live bytes            = 63ca6a3dbc   <- nobody serves this
 *     buildid.txt / shell refs / chip    = 326590cb41
 *
 *   Three different ids. `git log -S 960f8c63ae` finds it in NO commit, so the
 *   SW was stamped in a working tree and uploaded without ever landing in git.
 *   That is direct evidence of an out-of-band upload — the suspected origin of
 *   the phone-side torn build, which until now was only a suspicion.
 *
 * HOW THE ID IS SUPPOSED TO BE MADE
 *   scripts/chat-link-rig/stamp-assets.js buildId():
 *       sha256( chat.js || strings.js || sw.js-with-marker-blanked )[0..10]
 *   This probe calls the SAME derivation on the served bytes. It deliberately
 *   duplicates the 8-line recipe rather than importing stamp-assets.js: that
 *   file is a mutating script (it writes four artifacts) and W196's lesson was
 *   that a checker must never be able to modify what it judges. If the recipe
 *   ever changes, T1/T2 here go red.
 *
 * VERDICT / EXIT (three-valued, W194 discipline):
 *   PROVENANCE_OK  exit 0 — declared id is reproducible from the served bytes
 *   FOREIGN_STAMP  exit 1 — declared id is well-formed but NOT reproducible
 *                           => the SW came from a content set that is not live
 *   UNMEASURABLE   exit 2 — no marker, ambiguous marker, or a required asset
 *                           missing/unreadable. Never a pass.
 *
 * `--allow-foreign` changes the exit code only. It never changes the verdict.
 *
 * SCOPE / doesNotProve
 *   - Says nothing about WHICH content set produced a foreign stamp (no
 *     historical snapshots exist; the bytes are gone).
 *   - Does not judge the shell side. buildid.txt / index refs / chip are
 *     REPORTED for context and never influence the verdict — W197's
 *     sw-convergence owns cross-channel equality.
 *   - Assumes the server serves sw.js byte-identically to what was uploaded
 *     (CF may transform it). A transform other than identity will surface as
 *     FOREIGN_STAMP, which is a conservative failure, not a false pass.
 *   - Single measurement, single moment. It cannot tell you when the tear
 *     happened.
 *
 * Usage:
 *   node scripts/chat-link-rig/stamp-provenance.js --dir=<downloaded-assets>
 *   node scripts/chat-link-rig/stamp-provenance.js --dir=. --json
 *   node scripts/chat-link-rig/stamp-provenance.js --dir=. --allow-foreign
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/** Byte-for-byte the marker contract from stamp-assets.js. */
const MARK_RE = /const _BUILD_ID = '[0-9a-f]{6,40}';/g;
const MARK_CAPTURE = /const _BUILD_ID = '([0-9a-f]{6,40})';/;
const PLACEHOLDER = "const _BUILD_ID = '__BUILD_ID__';";
const ID_LEN = 10;
const HEX = /^[0-9a-f]{6,40}$/;

const REQUIRED = ['sw.js', 'chat.js', 'strings.js'];
const OPTIONAL_SHELL = ['shell.html', 'index.html'];

const EXIT = { PROVENANCE_OK: 0, FOREIGN_STAMP: 1, UNMEASURABLE: 2 };

function norm(v) {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return HEX.test(t) ? t : null;
}

/**
 * Derive the id the way stamp-assets.js does: hash the two app bundles plus the
 * SW with its marker blanked to a fixed placeholder, so the injected value can
 * never feed back into its own hash.
 *
 * Returns { ok, derived, reason }. `ok === false` is UNMEASURABLE, never "same".
 */
function deriveId({ swText, chatJs, stringsJs }) {
  if (typeof swText !== 'string' || swText.length === 0) {
    return { ok: false, derived: null, reason: 'sw.js empty or unreadable' };
  }
  if (chatJs == null) return { ok: false, derived: null, reason: 'chat.js unreadable' };
  if (stringsJs == null) return { ok: false, derived: null, reason: 'strings.js unreadable' };

  const matches = swText.match(MARK_RE) || [];
  if (matches.length === 0) {
    return { ok: false, derived: null, reason: 'sw.js has no _BUILD_ID marker' };
  }
  if (matches.length > 1) {
    // String.replace() would only touch the first one, so the "derived" value
    // would describe bytes nobody actually hashes. Ambiguity is not a pass.
    return { ok: false, derived: null, reason: `sw.js has ${matches.length} _BUILD_ID markers` };
  }

  const h = crypto.createHash('sha256');
  h.update(Buffer.isBuffer(chatJs) ? chatJs : Buffer.from(String(chatJs), 'utf8'));
  h.update(Buffer.isBuffer(stringsJs) ? stringsJs : Buffer.from(String(stringsJs), 'utf8'));
  h.update(Buffer.from(swText.replace(MARK_RE, PLACEHOLDER), 'utf8'));
  return { ok: true, derived: h.digest('hex').slice(0, ID_LEN), reason: null };
}

function pickHex(text, re) {
  if (typeof text !== 'string' || text.length === 0) return null;
  const m = text.match(re);
  return m ? norm(m[1]) : null;
}

/**
 * Pure analysis. `assets` = { swText, chatJs, stringsJs, buildidText?, shellHtml? }
 * The sibling ids are context only; classify() never reads them.
 */
function analyzeProvenance(assets) {
  const a = assets || {};
  const marker = typeof a.swText === 'string' ? a.swText.match(MARK_CAPTURE) : null;
  const declared = marker ? norm(marker[1]) : null;
  const d = deriveId(a);

  const facts = {
    hasSw: typeof a.swText === 'string' && a.swText.length > 0,
    hasChat: a.chatJs != null,
    hasStrings: a.stringsJs != null,
    markerCount: typeof a.swText === 'string' ? (a.swText.match(MARK_RE) || []).length : 0,
    declared,
    derived: d.derived,
    derivable: d.ok,
    reason: d.reason,
    // context only — reported, never scored
    buildidId: pickHex(typeof a.buildidText === 'string' ? a.buildidText.trim() : null, /([0-9a-f]{6,40})/),
    shellRefId: pickHex(a.shellHtml, /chat\.js\?v=([0-9a-f]{6,40})/),
    chipId: pickHex(a.shellHtml, /id="hdr-build"[^>]*>([0-9a-f]{6,40})</),
  };

  facts.measurable = facts.derivable && facts.declared !== null;
  facts.declaredMatchesDerived = facts.measurable ? facts.declared === facts.derived : null;
  facts.verdict = classify(facts);
  facts.exitCode = exitFor(facts.verdict);
  return facts;
}

/** Verdict is a function of provenance alone. Sibling ids may not upgrade it. */
function classify(facts) {
  if (!facts || !facts.measurable) return 'UNMEASURABLE';
  return facts.declared === facts.derived ? 'PROVENANCE_OK' : 'FOREIGN_STAMP';
}

function exitFor(verdict, { allowForeign = false } = {}) {
  const base = EXIT[verdict];
  if (base === undefined) return EXIT.UNMEASURABLE; // unknown verdict is never a pass
  if (verdict === 'FOREIGN_STAMP' && allowForeign) return 0;
  return base;
}

/** Read a downloaded asset directory. Missing files become null, never ''. */
function loadDir(dir) {
  const read = (f) => {
    try {
      return fs.readFileSync(path.join(dir, f));
    } catch (_) {
      return null;
    }
  };
  const swBuf = read('sw.js');
  const shell = OPTIONAL_SHELL.map(read).find((b) => b && b.length > 0) || null;
  const buildidBuf = read('buildid.txt');
  return {
    dir,
    missing: REQUIRED.filter((f) => read(f) === null),
    assets: {
      swText: swBuf === null ? null : swBuf.toString('utf8'),
      chatJs: read('chat.js'),
      stringsJs: read('strings.js'),
      buildidText: buildidBuf === null ? null : buildidBuf.toString('utf8'),
      shellHtml: shell === null ? null : shell.toString('utf8'),
    },
  };
}

/** True only if every required asset was present AND the id is reproducible. */
function auditDir(dir, opts = {}) {
  const loaded = loadDir(dir);
  const facts = analyzeProvenance(loaded.assets);
  if (loaded.missing.length > 0) {
    return {
      ...facts,
      verdict: 'UNMEASURABLE',
      exitCode: EXIT.UNMEASURABLE,
      reason: `missing required asset(s): ${loaded.missing.join(', ')}`,
      missing: loaded.missing,
      dir,
    };
  }
  return { ...facts, exitCode: exitFor(facts.verdict, opts), missing: [], dir };
}

function renderReport(facts, meta = {}) {
  const L = [];
  L.push('W198 stamp-provenance — can the live SW stamp be reproduced from live bytes?');
  if (meta.dir) L.push(`dir       : ${meta.dir}`);
  L.push(`measured  : ${meta.at || new Date().toISOString()}`);
  L.push('');
  L.push(`  sw.js marker count      : ${facts.markerCount}`);
  L.push(`  declared  (_BUILD_ID)   : ${facts.declared || '(none)'}`);
  L.push(`  derived   (from bytes)  : ${facts.derived || '(none)'}`);
  L.push(`  reproducible?           : ${facts.measurable ? String(facts.declaredMatchesDerived) : 'NO (unmeasurable)'}`);
  if (facts.reason) L.push(`  why not measurable      : ${facts.reason}`);
  L.push('');
  L.push('  context only (never scored here — W197 owns cross-channel equality):');
  L.push(`    buildid.txt           : ${facts.buildidId || '(none)'}`);
  L.push(`    index chat.js?v=      : ${facts.shellRefId || '(none)'}`);
  L.push(`    #hdr-build chip       : ${facts.chipId || '(none)'}`);
  L.push('');
  if (facts.verdict === 'PROVENANCE_OK') {
    L.push('VERDICT: PROVENANCE_OK — the served bytes produce the served id.');
  } else if (facts.verdict === 'FOREIGN_STAMP') {
    L.push('VERDICT: FOREIGN_STAMP — the served sw.js carries an id this content set');
    L.push('         cannot produce. A re-stamp of these bytes would yield');
    L.push(`         ${facts.derived}. The SW was built somewhere else and uploaded.`);
  } else {
    L.push('VERDICT: UNMEASURABLE — provenance could not be established. Not a pass.');
  }
  return L.join('\n');
}

function parseArgs(argv) {
  const out = { dir: null, json: false, allowForeign: false };
  for (const a of argv.slice(2)) {
    if (a === '--json') out.json = true;
    else if (a === '--allow-foreign') out.allowForeign = true;
    else if (a.startsWith('--dir=')) out.dir = a.slice('--dir='.length);
  }
  return out;
}

function main(argv) {
  const args = parseArgs(argv);
  if (!args.dir) {
    process.stderr.write(
      'usage: stamp-provenance.js --dir=<dir with sw.js,chat.js,strings.js> [--json] [--allow-foreign]\n'
    );
    process.exit(EXIT.UNMEASURABLE);
  }
  const facts = auditDir(args.dir, { allowForeign: args.allowForeign });
  if (args.json) {
    process.stdout.write(JSON.stringify({ ...facts, at: new Date().toISOString() }, null, 2) + '\n');
  } else {
    process.stdout.write(renderReport(facts, { dir: facts.dir, at: new Date().toISOString() }) + '\n');
  }
  process.exit(facts.exitCode);
}

module.exports = {
  deriveId,
  analyzeProvenance,
  classify,
  exitFor,
  loadDir,
  auditDir,
  renderReport,
  norm,
  MARK_RE,
  PLACEHOLDER,
  ID_LEN,
  EXIT,
};

if (require.main === module) {
  main(process.argv);
}
