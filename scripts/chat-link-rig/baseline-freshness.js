'use strict';
/**
 * Chat Link — baseline freshness classifier  (W234 / P9-3 D9c)
 * ---------------------------------------------------------------
 * ONE QUESTION, TWO OPPOSITE REMEDIES
 *   "This file's bytes differ from the certified baseline." That sentence is
 *   true for two completely different situations, and the fix for one DESTROYS
 *   the other:
 *
 *     STALE_MANIFEST  the baseline is OLDER than the tree. A re-stamp rewrote
 *                     buildid.txt / index.html / sw.js on purpose. The code is
 *                     fine. Remedy: re-emit the baseline. Reverting here would
 *                     delete real work.
 *     MATERIAL_DRIFT  the CODE changed after the baseline was emitted. Remedy:
 *                     decide whether you meant it, then commit + re-emit (or
 *                     revert). Re-emitting here silently blesses an unreviewed
 *                     change.
 *
 *   Telling them apart is not a heuristic. prod-lineage-guard.js writes a
 *   SECOND fingerprint per text asset — sha256Unstamped, computed after
 *   stripStamps() removes the build-id / ?v= markers. If the bytes moved but the
 *   unstamped bytes did not, only the stamp moved. Measured 2026-10-27 (W234):
 *   a simulated re-stamp produced STALE_MANIFEST on index.html / sw.js /
 *   buildid.txt while one edited character in chat.js produced MATERIAL_DRIFT.
 *
 * WHY THIS IS NOT A SECOND OPINION ON C11
 *   C11 asks "can the 4-file recovery pack be built?" and its file set is
 *   RECOVERY_SET — chat.js, index.html, sw.js, buildid.txt, nothing else
 *   (measured: recovery-preflight reports exactly those four). The baseline
 *   describes TEN assets. strings.js, manifest.json, the icons and the two
 *   checkout documents can drift away from the baseline while C11 stays green.
 *   So drift inside the pack set is C11's red and is reported here as INFO only
 *   (with the cause NAMED); drift outside it is this module's FAIL.
 *
 * Pure: no fs, no net, no git, no clock. Callers supply bytes.
 */

const crypto = require('crypto');

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const STALE = 'STALE_MANIFEST';
const MATERIAL = 'MATERIAL_DRIFT';
const UNSTAMPABLE = 'UNSTAMPABLE_DRIFT';

/**
 * @param {object} manifest  parsed prod-lineage.head.json
 * @param {object} disk      { 'chat.js': Buffer, ... } — only files that exist
 * @param {object} opts      { inPack: string[], stripStamps: fn, only?: string[] }
 * @returns {{
 *   verdict: 'CURRENT'|'BASELINE_DRIFTED'|'PACK_SET_ONLY'|'NO_MANIFEST',
 *   certified: string[], certifiedCount: number, compared: number,
 *   outside: Array<{file,kind,why}>,        // this module's FAIL set
 *   inPack:  Array<{file,kind,why}>,        // C11's set — INFO here
 *   counts: {stale:number, material:number, unstampable:number}
 * }}
 */
function classify(manifest, disk, opts) {
  const o = opts || {};
  const inPack = new Set(o.inPack || []);
  const stripStamps = o.stripStamps;
  const only = Array.isArray(o.only) ? new Set(o.only) : null;

  const out = {
    verdict: 'CURRENT',
    certified: [],
    certifiedCount: 0,
    compared: 0,
    outside: [],
    inPack: [],
    counts: { stale: 0, material: 0, unstampable: 0 },
  };

  if (!manifest || !Array.isArray(manifest.assets)) {
    out.verdict = 'NO_MANIFEST';
    return out;
  }

  for (const a of manifest.assets) {
    if (!a || !a.file) continue;
    if (only && !only.has(a.file)) continue;
    // 'presence' assets are compared by HTTP status only; byte freshness is
    // not a thing for them, so claiming either verdict would be invention.
    if (a.mode === 'presence') continue;
    const buf = disk && disk[a.file];
    if (!buf) continue; // absent-from-disk belongs to C11 (MISSING), not here

    out.compared++;
    if (sha256(buf) === a.sha256) {
      out.certified.push(a.file);
      out.certifiedCount++;
      continue;
    }

    let kind = null;
    if (a.sha256Unstamped == null) {
      // A binary asset (or a text asset emitted before W227) has no unstamped
      // fingerprint, so a stamp-only change cannot be disproved. Guessing
      // "stale" would tell an operator to re-emit on top of a real edit.
      kind = UNSTAMPABLE;
    } else if (typeof stripStamps !== 'function') {
      kind = UNSTAMPABLE;
    } else {
      const unstamped = sha256(
        Buffer.from(stripStamps(buf.toString('utf8'), { pureStamp: a.file === 'buildid.txt' }), 'utf8')
      );
      kind = unstamped === a.sha256Unstamped ? STALE : MATERIAL;
    }

    if (kind === STALE) out.counts.stale++;
    else if (kind === MATERIAL) out.counts.material++;
    else out.counts.unstampable++;

    const row = { file: a.file, kind, why: whyFor(a, kind) };
    if (inPack.has(a.file)) out.inPack.push(row);
    else out.outside.push(row);
  }

  if (out.outside.length > 0) out.verdict = 'BASELINE_DRIFTED';
  else if (out.inPack.length > 0) out.verdict = 'PACK_SET_ONLY';
  else out.verdict = 'CURRENT';
  return out;
}

function whyFor(a, kind) {
  if (kind === STALE) {
    return 'bytes differ, unstamped fingerprint matches => only the stamp moved; the baseline is older than the tree (re-emit, do NOT revert)';
  }
  if (kind === MATERIAL) {
    return 'bytes differ AND the unstamped fingerprint differs => the code itself changed after the baseline was emitted (review, commit, then re-emit)';
  }
  return 'bytes differ and no unstamped fingerprint exists for this asset, so a stamp-only change cannot be ruled out (re-emit to keep the baseline honest)';
}

/** One-line summary for a gate detail field. Always names the counts. */
function summarize(res) {
  const c = res.counts;
  const bits = [];
  if (c.stale) bits.push(c.stale + ' STALE_MANIFEST');
  if (c.material) bits.push(c.material + ' MATERIAL_DRIFT');
  if (c.unstampable) bits.push(c.unstampable + ' UNSTAMPABLE_DRIFT');
  return bits.length ? bits.join(', ') : 'no drift';
}

module.exports = { classify, summarize, whyFor, sha256, STALE, MATERIAL, UNSTAMPABLE };
