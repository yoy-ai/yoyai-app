#!/usr/bin/env node
/**
 * dirty-tree-guard.js — W201 / mission C10
 * -------------------------------------------------------------------
 * Problem this kills
 *   W200 proved that Cloudflare Pages' "Source" label on project yoy-chat is
 *   NOT provenance: four deployments all claimed commit 0bc2010 and served
 *   THREE different index.html files, two different sw.js files. One of them
 *   was even different from 0bc2010's own tree.
 *
 *   The mechanism that manufactures those fake labels is `deploy.js`:
 *     - preflight marked a dirty tree 'WARN' and carried on (P4)
 *     - the upload was invoked with `--commit-dirty=true`, which tells
 *       wrangler "yes, deploy my uncommitted bytes" and then writes local
 *       HEAD into the `Source` field.
 *   So: dirty bytes + HEAD label = a deployment record that cannot be trusted,
 *   produced on purpose, every single time.
 *
 *   This gate asks ONE question, before any byte leaves the machine:
 *   "are the bytes I am about to upload actually the bytes of some commit?"
 *   If not, it refuses (exit 1) unless the operator says --allow-dirty-label,
 *   in which case the run proceeds but records labelProven:false.
 *
 * Why `git status --porcelain` alone is NOT enough
 *   `.gitignore:80` contains the bare rule `deploy/`. The whole deployment
 *   directory is ignored; the 12 files now tracked under deploy/chat-web were
 *   force-added years ago. Consequence: a NEW asset dropped into
 *   deploy/chat-web/ is uploaded by wrangler and NEVER appears in
 *   `git status` — invisible dirt. W199 saw the symptom ("the entire
 *   chat-web artifact set was never in git") without the cause.
 *   Therefore this gate measures TWO independent things:
 *     A. tracked modifications   `git status --porcelain -- <artifactRoot>`
 *     B. served-but-untracked    on-disk files - `git ls-files <artifactRoot>`
 *   and a third, symmetric one:
 *     C. tracked-but-missing     `git ls-files` - on-disk files
 *        (a file in HEAD that wrangler will not upload => deployed set
 *         still != HEAD tree => the label is false in the other direction)
 *
 * Volatile-but-served
 *   deploy/chat-web/buildid.txt is generated per build, is gitignored, has
 *   never been in any commit, and took 3 different values across 4 W200
 *   deployments. It cannot be provenance-checked, so it is exempted
 *   EXPLICITLY BY NAME and reported in every run. An explicit allowlist
 *   cannot silently swallow a second file: anything not named here is dirt.
 *
 * Invariants (carried over from W196-W200)
 *   - "cannot measure" is NOT a pass: git unavailable, status failing, or a
 *     control failing => UNMEASURABLE, exit 2, never 0.
 *   - controls run every time, both directions: a dirty snippet must classify
 *     dirty, a clean snippet must classify clean. A gate that cannot go red
 *     is not a gate.
 *   - every measured number stays on the result object (W199 shipped a report
 *     that printed `bytes undefined` because a reducer dropped the field).
 *
 * Usage
 *   node scripts/chat-link-rig/dirty-tree-guard.js                  # human report
 *   node scripts/chat-link-rig/dirty-tree-guard.js --json           # machine
 *   node scripts/chat-link-rig/dirty-tree-guard.js --allow-dirty-label
 *   node scripts/chat-link-rig/dirty-tree-guard.js --artifact-root=deploy/chat-web
 *   node scripts/chat-link-rig/dirty-tree-guard.js --porcelain-file=evidence/p.txt
 *
 * Exit codes
 *   0  CLEAN            artifact bytes == some commit's bytes
 *   0  DIRTY_WAIVED_*   operator waived it explicitly; labelProven:false
 *   1  DIRTY_BLOCKED    artifact differs from every commit; do not deploy
 *   2  UNMEASURABLE     could not measure, or a control failed
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const DEFAULT_ARTIFACT_ROOT = 'deploy/chat-web';

/**
 * Served by wrangler but intentionally never committed.
 * Explicit by name — see header. Do not turn this into a wildcard.
 */
const VOLATILE_SERVED = [
  {
    path: 'buildid.txt',
    why: 'generated per build; W200 measured 3 distinct values across 4 deployments; never in any commit',
  },
];

/** Directories inside the artifact that are wrangler scratch, never uploaded. */
const SKIP_DIRS = new Set(['.wrangler', 'node_modules', '.git']);
const SKIP_FILES = new Set(['.DS_Store']);

// ── pure core ───────────────────────────────────────────────────────────────

/** Normalise an artifact root to a repo-relative posix path with no trailing slash. */
function normalizeRoot(root) {
  const p = String(root == null ? DEFAULT_ARTIFACT_ROOT : root).replace(/\\/g, '/');
  return p.replace(/^\.\//, '').replace(/\/+$/, '');
}

/**
 * W202 — ONE skip predicate for both halves of the comparison.
 *
 * The disk walk has always skipped SKIP_DIRS (.wrangler/node_modules/.git) and
 * SKIP_FILES (.DS_Store). `git ls-files` had no such filter, so the moment any of
 * those paths IS committed the tracked set has entries the disk set deliberately
 * never collects - and the gate reports them as "in HEAD but missing on disk".
 * Measured in a real fixture: 19 local wrangler dev-state files under
 * deploy/chat-web/.wrangler made a byte-identical artifact read DIRTY_BLOCKED
 * with missingFromDisk=19. A false red is not harmless: it is how a gate gets
 * switched off. Both sides now answer to the same rule.
 */
function isSkippedRepoPath(p) {
  const parts = String(p == null ? '' : p).replace(/\\/g, '/').split('/').filter(Boolean);
  if (parts.some((seg) => SKIP_DIRS.has(seg))) return true;
  return SKIP_FILES.has(parts[parts.length - 1]);
}

/**
 * W202 — turn an artifact root of ANY shape into the repo-relative pathspec that
 * git actually accepts.
 *
 * Why this exists (found by a real run, not by a unit test): deploy.js knows the
 * artifact as an ABSOLUTE path (path.join(ROOT,'deploy','chat-web')). normalizeRoot
 * only strips './' and trailing slashes, so that absolute path went to
 * `git status -- <abs>` verbatim. On macOS /tmp IS /private/tmp, git canonicalises
 * the cwd, the pathspec no longer matches, git replies "is outside repository" and
 * the gate reports UNMEASURABLE. Failing closed was right; being unaimable is not -
 * a gate you cannot point at your own artifact is a gate people learn to bypass.
 *
 * Returns: repo-relative path | '.' (the repo itself) | null (genuinely outside).
 * null is NOT an error to swallow - the caller must report UNMEASURABLE.
 */
function toRepoRelative(artifactRoot, repoRoot) {
  const raw = String(artifactRoot == null ? DEFAULT_ARTIFACT_ROOT : artifactRoot);
  if (!path.isAbsolute(raw)) return normalizeRoot(raw);

  const base = path.resolve(String(repoRoot == null ? process.cwd() : repoRoot));
  const rel = (from, to) => path.relative(from, to).replace(/\\/g, '/');

  let r = rel(base, path.resolve(raw));
  if (r.startsWith('..') || path.isAbsolute(r)) {
    // symlinked roots (/tmp vs /private/tmp): retry both sides resolved.
    try {
      r = rel(fs.realpathSync(base), fs.realpathSync(raw));
    } catch (e) {
      /* path may not exist yet - keep the first answer */
    }
  }
  if (!r || r === '') return '.';
  if (r.startsWith('..') || path.isAbsolute(r)) return null;
  return normalizeRoot(r);
}

/**
 * Parse `git status --porcelain` (v1) into entries.
 * Format: XY<space>PATH ; renames are "R  old -> new" (we keep the NEW path,
 * because the new path is what sits on disk and gets uploaded).
 */
function parsePorcelain(text) {
  const out = [];
  const lines = String(text == null ? '' : text).split('\n');
  for (const raw of lines) {
    if (!raw || !raw.trim()) continue;
    if (raw.length < 4) continue;
    const x = raw[0];
    const y = raw[1];
    let rest = raw.slice(3);
    // rename / copy lines carry "old -> new"
    const arrow = rest.lastIndexOf(' -> ');
    if (arrow >= 0) rest = rest.slice(arrow + 4);
    // git quotes paths containing spaces/unicode with surrounding double quotes
    if (rest.length > 1 && rest[0] === '"' && rest[rest.length - 1] === '"') {
      rest = rest.slice(1, -1);
    }
    out.push({
      x: x,
      y: y,
      path: rest.replace(/\\/g, '/'),
      untracked: x === '?' && y === '?',
      ignored: x === '!' && y === '!',
      staged: x !== ' ' && x !== '?' && x !== '!',
      worktree: y === 'M' || y === 'D' || y === 'T',
    });
  }
  return out;
}

/** True when `p` is the root itself or lives under it. */
function isUnder(p, root) {
  if (!root) return true;
  return p === root || p.startsWith(root + '/');
}

/** Repo-relative path of a file inside the artifact root. */
function relToRoot(p, root) {
  if (!root) return p;
  if (p === root) return '';
  return p.startsWith(root + '/') ? p.slice(root.length + 1) : p;
}

/**
 * Decide whether one dirty path is scored or volatile.
 * Volatile match is on the path relative to the artifact root, exact only.
 */
function volatileReason(relPath, volatile) {
  for (const v of volatile) {
    const vp = typeof v === 'string' ? v : v && v.path;
    if (!vp) continue;
    if (relPath === vp) return typeof v === 'string' ? 'listed volatile' : v.why || 'listed volatile';
  }
  return null;
}

/**
 * The whole decision, with no I/O.
 *
 * @param {object} input
 * @param {string} [input.artifactRoot]
 * @param {string} input.porcelainText        raw `git status --porcelain` output
 * @param {string[]} [input.trackedFiles]     `git ls-files <artifactRoot>` output lines
 * @param {string[]} [input.diskFiles]        on-disk files, repo-relative
 * @param {string|null} [input.head]
 * @param {boolean} [input.statusOk=true]     false when git status itself failed
 * @param {boolean} [input.lsFilesOk=true]
 * @param {boolean} [input.diskOk=true]
 * @param {boolean} [input.allowDirtyLabel=false]
 * @param {Array} [input.volatile]
 * @returns {object} verdict + every measured number
 */
function evaluateCleanliness(input) {
  const o = input || {};
  const root = normalizeRoot(o.artifactRoot);
  const volatile = Array.isArray(o.volatile) ? o.volatile : VOLATILE_SERVED;

  const result = {
    gate: 'dirty-tree-guard',
    artifactRoot: root,
    head: o.head == null ? null : o.head,
    allowDirtyLabel: !!o.allowDirtyLabel,
    statusOk: o.statusOk !== false,
    lsFilesOk: o.lsFilesOk !== false,
    diskOk: o.diskOk !== false,
    trackedDirty: [],
    trackedDirtyDetail: [],
    presentButUntracked: [],
    missingFromDisk: [],
    volatileServed: [],
    outOfScopeDirty: [],
    untrackedSeenByStatus: [],
    skippedTracked: [],
    counts: {
      porcelainEntries: 0,
      inScopeEntries: 0,
      trackedDirty: 0,
      presentButUntracked: 0,
      missingFromDisk: 0,
      volatileServed: 0,
      outOfScopeDirty: 0,
      untrackedSeenByStatus: 0,
      skippedTracked: 0,
      scored: 0,
    },
    labelProven: false,
    waived: false,
    blocked: false,
    verdict: 'UNMEASURABLE',
    exit: 2,
    reasons: [],
  };

  // ---- measurement availability -------------------------------------------
  const unmeasurable = [];
  if (!result.statusOk) unmeasurable.push('git status failed');
  if (!result.lsFilesOk) unmeasurable.push('git ls-files failed');
  if (!result.diskOk) unmeasurable.push('artifact directory unreadable');
  // W202 — a root outside the repo cannot be measured at all. Silence here would
  // score 0 files and report CLEAN, i.e. "proven" on a directory git has never
  // seen. That is the one failure mode this gate exists to prevent.
  if (o.outsideRepo) unmeasurable.push('artifact root is outside the repo');

  // ---- A. tracked modifications -------------------------------------------
  const entries = parsePorcelain(o.porcelainText);
  result.counts.porcelainEntries = entries.length;
  for (const e of entries) {
    if (!isUnder(e.path, root)) {
      result.outOfScopeDirty.push({ path: e.path, code: e.x + e.y });
      continue;
    }
    result.counts.inScopeEntries += 1;
    const rel = relToRoot(e.path, root);
    const why = volatileReason(rel, volatile);
    if (why) {
      result.volatileServed.push({ path: e.path, rel: rel, code: e.x + e.y, why: why, source: 'status' });
      continue;
    }
    // W201 fix (found by the first REAL fixture run, not by any unit test):
    // `git status --porcelain -uall` also lists UNTRACKED files (`??`). Those
    // are not "tracked-dirty" — they belong to measurement B (disk - ls-files).
    // Counting them here scored one rogue asset twice (tracked-dirty 1 +
    // served-but-untracked 1 for the same path) and mislabelled it.
    if (e.untracked || e.ignored) {
      result.untrackedSeenByStatus.push({ path: e.path, rel: rel, code: e.x + e.y });
      continue;
    }
    result.trackedDirty.push(e.path);
    result.trackedDirtyDetail.push({
      path: e.path,
      rel: rel,
      index: e.x,
      worktree: e.y,
      untracked: e.untracked,
    });
  }

  // ---- B/C. disk set vs committed set -------------------------------------
  const trackedAll = Array.isArray(o.trackedFiles) ? o.trackedFiles.map((f) => String(f).replace(/\\/g, '/')) : [];
  const tracked = [];
  for (const f of trackedAll) {
    if (isSkippedRepoPath(f)) {
      result.skippedTracked.push(f); // W202: recorded, never silently dropped
      continue;
    }
    tracked.push(f);
  }
  const disk = Array.isArray(o.diskFiles) ? o.diskFiles.map((f) => String(f).replace(/\\/g, '/')) : [];

  if (result.diskOk && result.lsFilesOk) {
    const trackedSet = new Set(tracked);
    const diskSet = new Set(disk);

    for (const f of disk) {
      if (!isUnder(f, root)) continue;
      if (trackedSet.has(f)) continue; // tracked: covered by measurement A
      const rel = relToRoot(f, root);
      const why = volatileReason(rel, volatile);
      if (why) {
        // a volatile file may show up here too (gitignored => untracked)
        if (!result.volatileServed.some((v) => v.path === f)) {
          result.volatileServed.push({ path: f, rel: rel, code: '!!', why: why, source: 'disk' });
        }
        continue;
      }
      result.presentButUntracked.push(f);
    }

    for (const f of tracked) {
      if (!isUnder(f, root)) continue;
      if (diskSet.has(f)) continue;
      result.missingFromDisk.push(f);
    }
  }

  result.counts.trackedDirty = result.trackedDirty.length;
  result.counts.presentButUntracked = result.presentButUntracked.length;
  result.counts.missingFromDisk = result.missingFromDisk.length;
  result.counts.volatileServed = result.volatileServed.length;
  result.counts.outOfScopeDirty = result.outOfScopeDirty.length;
  result.counts.untrackedSeenByStatus = result.untrackedSeenByStatus.length;
  result.counts.skippedTracked = result.skippedTracked.length;
  result.counts.scored =
    result.counts.trackedDirty + result.counts.presentButUntracked + result.counts.missingFromDisk;

  // ---- verdict ------------------------------------------------------------
  if (unmeasurable.length) {
    result.verdict = 'UNMEASURABLE';
    result.exit = 2;
    result.reasons = unmeasurable.concat(
      result.counts.scored ? ['dirt observed but the measurement was incomplete'] : []
    );
    return result;
  }

  if (result.counts.scored === 0) {
    result.verdict = 'CLEAN';
    result.exit = 0;
    result.labelProven = true;
    return result;
  }

  // dirt exists
  if (result.counts.trackedDirty) {
    result.reasons.push(
      result.counts.trackedDirty + ' uploaded file(s) differ from HEAD (uncommitted or modified)'
    );
  }
  if (result.counts.presentButUntracked) {
    result.reasons.push(
      result.counts.presentButUntracked +
        ' file(s) would be uploaded but are in no commit (deploy/ is gitignored, so git status cannot see them)'
    );
  }
  if (result.counts.missingFromDisk) {
    result.reasons.push(
      result.counts.missingFromDisk + ' file(s) are in HEAD but missing on disk, so the uploaded set != HEAD tree'
    );
  }

  if (o.allowDirtyLabel) {
    result.verdict = 'DIRTY_WAIVED_LABEL_UNPROVEN';
    result.exit = 0;
    result.waived = true;
    result.labelProven = false;
    result.reasons.push('waived by --allow-dirty-label: this deployment CANNOT claim a commit in Source');
    return result;
  }

  result.verdict = 'DIRTY_BLOCKED';
  result.exit = 1;
  result.blocked = true;
  result.labelProven = false;
  return result;
}

/**
 * Controls: run every invocation, both directions.
 * A gate that cannot produce DIRTY on dirty input, or CLEAN on clean input,
 * is measuring nothing.
 */
function controls() {
  const cases = [];

  const dirtySnip = ' M deploy/chat-web/sw.js\n M deploy/chat-web/index.html\n';
  const d = evaluateCleanliness({
    artifactRoot: DEFAULT_ARTIFACT_ROOT,
    porcelainText: dirtySnip,
    trackedFiles: ['deploy/chat-web/sw.js', 'deploy/chat-web/index.html'],
    diskFiles: ['deploy/chat-web/sw.js', 'deploy/chat-web/index.html'],
    head: 'POSITIVE',
  });
  cases.push({
    name: 'positive: modified artifact must never read CLEAN',
    ok: d.verdict === 'DIRTY_BLOCKED' && d.exit === 1 && d.counts.trackedDirty === 2,
    got: { verdict: d.verdict, exit: d.exit, trackedDirty: d.counts.trackedDirty },
    want: { verdict: 'DIRTY_BLOCKED', exit: 1, trackedDirty: 2 },
  });

  const cleanSnip = ' M src/app/other-file.js\n?? evidence/x.json\n';
  const c = evaluateCleanliness({
    artifactRoot: DEFAULT_ARTIFACT_ROOT,
    porcelainText: cleanSnip,
    trackedFiles: ['deploy/chat-web/sw.js'],
    diskFiles: ['deploy/chat-web/sw.js'],
    head: 'NEGATIVE',
  });
  cases.push({
    name: 'negative: dirt outside the artifact must read CLEAN',
    ok: c.verdict === 'CLEAN' && c.exit === 0 && c.counts.outOfScopeDirty === 2,
    got: { verdict: c.verdict, exit: c.exit, outOfScopeDirty: c.counts.outOfScopeDirty },
    want: { verdict: 'CLEAN', exit: 0, outOfScopeDirty: 2 },
  });

  const broken = evaluateCleanliness({
    artifactRoot: DEFAULT_ARTIFACT_ROOT,
    porcelainText: '',
    trackedFiles: [],
    diskFiles: [],
    statusOk: false,
  });
  cases.push({
    name: 'control: failed measurement must be UNMEASURABLE, never CLEAN',
    ok: broken.verdict === 'UNMEASURABLE' && broken.exit === 2,
    got: { verdict: broken.verdict, exit: broken.exit },
    want: { verdict: 'UNMEASURABLE', exit: 2 },
  });

  return { ok: cases.every((x) => x.ok), cases: cases };
}

// ── measurement half ────────────────────────────────────────────────────────

function git(args, root) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  return {
    ok: r.status === 0,
    status: r.status,
    stdout: r.stdout || '',
    stderr: (r.stderr || '').trim(),
  };
}

function walkArtifact(absRoot, repoRoot, acc) {
  let entries;
  try {
    entries = fs.readdirSync(absRoot, { withFileTypes: true });
  } catch (e) {
    return acc;
  }
  for (const ent of entries) {
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) continue;
      walkArtifact(path.join(absRoot, ent.name), repoRoot, acc);
    } else if (ent.isFile()) {
      if (SKIP_FILES.has(ent.name)) continue;
      acc.push(path.relative(repoRoot, path.join(absRoot, ent.name)).replace(/\\/g, '/'));
    }
  }
  return acc;
}

/**
 * Real measurement against a working tree.
 * Returns the evaluateCleanliness() object plus raw inputs for evidence.
 */
function measure(opts) {
  const o = opts || {};
  const repoRoot = o.repoRoot || process.cwd();
  // W202 — never hand git a shape it cannot match. See toRepoRelative().
  const root = toRepoRelative(o.artifactRoot, repoRoot);
  if (root === null) {
    const outside = evaluateCleanliness({
      artifactRoot: String(o.artifactRoot),
      porcelainText: '',
      trackedFiles: [],
      diskFiles: [],
      head: null,
      statusOk: true,
      lsFilesOk: true,
      diskOk: true,
      outsideRepo: true,
      allowDirtyLabel: !!o.allowDirtyLabel,
      volatile: o.volatile,
    });
    outside.raw = { outsideRepo: true, requestedRoot: String(o.artifactRoot) };
    return outside;
  }

  const head = git(['rev-parse', '--short', 'HEAD'], repoRoot);
  const st = git(['status', '--porcelain', '-uall', '--', root], repoRoot);
  const lsf = git(['ls-files', '--', root], repoRoot);

  let diskFiles = [];
  let diskOk = true;
  try {
    const abs = path.join(repoRoot, root);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
      diskOk = false;
    } else {
      diskFiles = walkArtifact(abs, repoRoot, []);
    }
  } catch (e) {
    diskOk = false;
  }

  const res = evaluateCleanliness({
    artifactRoot: root,
    porcelainText: st.stdout,
    trackedFiles: lsf.stdout.split('\n').filter(Boolean),
    diskFiles: diskFiles,
    head: head.ok ? head.stdout.trim() : null,
    statusOk: st.ok,
    lsFilesOk: lsf.ok,
    diskOk: diskOk,
    allowDirtyLabel: !!o.allowDirtyLabel,
    volatile: o.volatile,
  });

  res.raw = {
    headStatus: head.status,
    statusStatus: st.status,
    lsFilesStatus: lsf.status,
    statusStderr: st.stderr,
    lsFilesStderr: lsf.stderr,
  };
  return res;
}

// ── reporting ───────────────────────────────────────────────────────────────

function formatHuman(res, ctl) {
  const L = [];
  L.push('');
  L.push('\u2500\u2500 DIRTY-TREE GUARD (W201 / C10) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500');
  L.push('  artifact : ' + res.artifactRoot + '   HEAD: ' + (res.head || 'unknown'));
  L.push(
    '  tracked-dirty: ' +
      res.counts.trackedDirty +
      '   served-but-untracked: ' +
      res.counts.presentButUntracked +
      '   tracked-but-missing: ' +
      res.counts.missingFromDisk +
      '   volatile: ' +
      res.counts.volatileServed +
      '   out-of-scope-dirty: ' +
      res.counts.outOfScopeDirty
  );
  for (const d of res.trackedDirtyDetail.slice(0, 20)) {
    L.push('    M ' + d.path + '  (index=' + d.index + ' worktree=' + d.worktree + ')');
  }
  for (const p of res.presentButUntracked.slice(0, 20)) L.push('    ?? ' + p + '  (uploaded, in no commit)');
  for (const p of res.missingFromDisk.slice(0, 20)) L.push('    -- ' + p + '  (in HEAD, absent on disk)');
  for (const v of res.volatileServed) L.push('    ~  ' + v.path + '  volatile: ' + v.why);
  L.push('');
  L.push('  controls: ' + (ctl.ok ? 'PASS' : 'FAIL') + ' (' + ctl.cases.length + ' cases)');
  for (const x of ctl.cases) L.push('    ' + (x.ok ? 'PASS' : 'FAIL') + '  ' + x.name);
  L.push('');
  L.push('  VERDICT: ' + res.verdict + ' (exit ' + res.exit + ')  labelProven=' + (res.labelProven ? 'yes' : 'NO'));
  for (const r of res.reasons) L.push('    - ' + r);
  if (res.blocked) {
    L.push('');
    L.push('  Nothing was uploaded. A deployment of these bytes cannot name a commit.');
    L.push('  Fix: commit the artifact (deploy/ is gitignored -> git add -f), or waive explicitly:');
    L.push('       --allow-dirty-label   (records labelProven:false; Source stays meaningless)');
  }
  L.push('');
  return L.join('\n');
}

function main() {
  const args = process.argv.slice(2);
  const has = (f) => args.indexOf(f) >= 0;
  const val = (k) => {
    const pre = '--' + k + '=';
    for (const a of args) if (a.startsWith(pre)) return a.slice(pre.length);
    return null;
  };

  const root = val('artifact-root');
  const porcelainFile = val('porcelain-file');
  const allowDirtyLabel = has('--allow-dirty-label');
  const json = has('--json');

  const ctl = controls();
  let res;

  if (porcelainFile) {
    // offline replay: evidence-only, no git needed; ls-files/disk must be supplied too
    let text = '';
    try {
      text = fs.readFileSync(porcelainFile, 'utf8');
    } catch (e) {
      text = '';
    }
    res = evaluateCleanliness({
      artifactRoot: root,
      porcelainText: text,
      trackedFiles: [],
      diskFiles: [],
      lsFilesOk: true,
      diskOk: true,
      allowDirtyLabel: allowDirtyLabel,
    });
    res.replay = porcelainFile;
  } else {
    res = measure({ artifactRoot: root, allowDirtyLabel: allowDirtyLabel, repoRoot: process.cwd() });
  }

  res.controls = ctl;

  if (!ctl.ok) {
    res.verdict = 'UNMEASURABLE';
    res.exit = 2;
    res.blocked = true;
    res.labelProven = false;
    res.reasons.push('a control failed: the gate cannot be trusted this run');
  }

  if (json) {
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
  } else {
    process.stdout.write(formatHuman(res, ctl) + '\n');
  }
  process.exit(res.exit);
}

if (require.main === module) main();

module.exports = {
  DEFAULT_ARTIFACT_ROOT,
  VOLATILE_SERVED,
  SKIP_DIRS,
  normalizeRoot,
  toRepoRelative,
  isSkippedRepoPath,
  parsePorcelain,
  isUnder,
  relToRoot,
  volatileReason,
  evaluateCleanliness,
  controls,
  measure,
  formatHuman,
};
