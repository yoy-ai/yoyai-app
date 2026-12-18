/**
 * W216 (PLAN unit P6) — buildid.txt provenance verdict, extracted from
 * scripts/chat-link-rig/deploy.js so it can be ASSERTED instead of only run.
 *
 * WHY THIS FILE EXISTS
 *   W213 added the P10 gate to deploy.js and certified it with three one-off
 *   real runs (positive PASS / negative ABSENT / negative UNTRACKED). W215 then
 *   measured the hole that left open: `grep -l buildid` across the whole tree
 *   found 10 files, and not one of them tested P10's fail-closed semantics.
 *   A gate whose only proof is three manual runs is a gate that any future edit
 *   to deploy.js can delete while `vitest run` stays 621/621 green.
 *
 *   P10 could not be imported for testing because deploy.js resolves ROOT from
 *   __dirname (no env override) and ends with a bare `main()` call, so requiring
 *   it would attempt a real deploy against the real artifact tree. There is no
 *   way to fabricate the ABSENT / UNTRACKED cases in a test without this split.
 *
 * CONTRACT (three-valued, same as P9 and P4)
 *   'PASS'  — provenance proven: present, build-id shaped, git-tracked, not ignored
 *   'FAIL'  — the artifact PROVABLY cannot carry a reproducible stamp
 *   'ERROR' — the check could not run; says NOTHING about whether it is tracked
 *
 *   Ordering is deliberate and load-bearing (and tested):
 *     1. absence first     — a missing file is provably missing even when git is
 *                            also broken, so `exists:false` must outrank ERROR.
 *     2. content second    — existence alone is not provenance: empty/prose
 *                            values pass "exists" and "tracked" and are useless.
 *     3. git-runnability   — "no index" (tarball/CI) is a DIFFERENT fact from
 *                            "the file is untracked", with a different fix, so
 *                            it must not collapse into the same red.
 *     4. tracked last      — the W211 root cause: on disk, git-ignored, absent
 *                            from every clean checkout.
 *
 * This module is PURE: it performs no fs or git I/O. Callers observe the world
 * and pass the facts in; this function only decides. That is what makes every
 * branch reachable from a unit test.
 *
 * No escape hatch is exported. Every legitimate deploy path has the file
 * tracked, so an override could only ever be used to recreate the W211 bug.
 */

'use strict';

// The exact accepted shape of a build id, as measured in W213 (real stamp value
// is 10 lowercase hex chars; the band is deliberately wider than that so a
// stamper change to 6..40 hex does not silently turn into a false red).
const BUILD_ID_RE = /^[0-9a-f]{6,40}$/;

const DEFAULT_REL = 'deploy/chat-web/buildid.txt';

/**
 * @param {object} obs observed world (all optional; missing = "could not observe")
 * @param {string} [obs.path]       repo-relative path, for the message only
 * @param {boolean} obs.exists      does the file exist on disk
 * @param {string} [obs.value]      trimmed file contents ('' when absent/empty)
 * @param {number} [obs.bytes]      on-disk size, for the PASS message
 * @param {boolean} obs.gitRan      did `git ls-files` actually run
 * @param {boolean} [obs.tracked]   `git ls-files --error-unmatch` exit 0
 * @param {boolean} [obs.gitIgnored] `git check-ignore -q` exit 0
 * @param {string} [obs.gitErrorCode] e.g. 'ENOENT' when the spawn itself failed
 * @returns {{state: 'PASS'|'FAIL'|'ERROR', detail: string}}
 */
function computeBuildIdProvenance(obs) {
  const o = obs || {};
  const rel = typeof o.path === 'string' && o.path ? o.path : DEFAULT_REL;
  const exists = o.exists === true;
  const value = typeof o.value === 'string' ? o.value : '';
  const bytes = typeof o.bytes === 'number' && isFinite(o.bytes) ? o.bytes : 0;
  const gitRan = o.gitRan === true;
  const tracked = o.tracked === true;
  const gitIgnored = o.gitIgnored === true;
  const gitErrorCode = o.gitErrorCode === undefined || o.gitErrorCode === null
    ? 'unknown'
    : String(o.gitErrorCode);

  if (!exists) {
    return {
      state: 'FAIL',
      detail: rel + ' ABSENT \u2014 the upload manifest will carry no build id and Pages keeps the previous one',
    };
  }

  if (!BUILD_ID_RE.test(value)) {
    // An empty or prose-valued file passes "exists" and "tracked" and is still
    // useless to stamp-provenance — existence alone is not provenance.
    return {
      state: 'FAIL',
      detail: rel + ' exists but does not contain a build id (' + JSON.stringify(value.slice(0, 40)) +
        ') \u2014 stamp-provenance cannot read it',
    };
  }

  if (!gitRan) {
    return {
      state: 'ERROR',
      detail: 'git could not be run (' + gitErrorCode + ') \u2014 this says NOTHING about whether ' +
        rel + ' is tracked',
    };
  }

  if (tracked && gitIgnored) {
    // Impossible in a real repo: git will not both track a path and ignore it.
    // If we ever observe both, one of the two answers is wrong, so the honest
    // verdict is ERROR ("the check did not reliably run") rather than PASS.
    // Certifying provenance on contradictory evidence is exactly the class of
    // silent-success this gate exists to prevent.
    return {
      state: 'ERROR',
      detail: 'git reported ' + rel + ' as BOTH tracked and ignored \u2014 contradictory observations, so provenance cannot be certified',
    };
  }

  if (!tracked) {
    return {
      state: 'FAIL',
      detail: rel + ' EXISTS ON DISK BUT IS NOT TRACKED BY GIT' +
        (gitIgnored ? ' (and it is git-ignored \u2014 this is the W211 root cause returning)' : '') +
        ' \u2014 every clean checkout will lack it, so any git-based or CI deploy ships a manifest without a build id',
    };
  }

  return {
    state: 'PASS',
    detail: rel + ' = ' + value + ' (' + String(bytes) + 'B, tracked in git, not ignored)',
  };
}

module.exports = { computeBuildIdProvenance, BUILD_ID_RE, DEFAULT_REL };
