/**
 * P3-188 — `git_commit` dies at a hard 15 s cap while `git` keeps running, and
 * the agent is told only `spawnSync /bin/sh ETIMEDOUT`.
 *
 * Fleet evidence (1,200 rows across six machines, 2026-10-27T14:30Z .. 2026-11-02T02:40Z):
 *
 *   Brian 2026-11-02T01:28:31Z  git_commit { dirPath: ~/YOY/repos/windows,
 *                                              message: "fix(guards): [W312] G1 …" }
 *                               → "git_commit failed: spawnSync /bin/sh ETIMEDOUT"
 *                                 (no hint row, no state, no next step)
 *   Brian 2026-11-01T00:32:46Z  the same repo family, non-timeout failure, whose
 *                               stderr shows WHY 15 s is not enough —
 *                               "🔍 YOY pre-commit checks… [STARTED] Backing up
 *                               original state… [COMPLETED] Backed up original
 *                               state in git stash (d29818d90)… lint-staged"
 *
 * MEASURED on this host (Darwin 25.6.0) against the real arm in
 * `executor-tail-family.js`, in a throwaway repo with a lint-staged-shaped
 * pre-commit hook (`git stash push -m "lint-staged backup"; sleep 20; git stash pop`),
 * one staged file + one dirty file, calling `_caseGitTestsFamily("git_commit", …)`:
 *
 *   t=0s     HEAD 4625da9 · M a.txt (staged) · " M b.txt" (dirty)
 *   t≈16s    the tool returns `git_commit failed: spawnSync /bin/sh ETIMEDOUT`
 *            and at that instant the repo reads:  HEAD 4625da9 (UNMOVED),
 *            `git status --porcelain` = EMPTY, `git stash list` = 1 entry
 *            ⇒ the work the agent just "lost" is inside the hook's backup stash,
 *              and a plain `git status` says the tree is clean.
 *   t≈20s    the hook is STILL ALIVE and pops its own stash, restoring both files.
 *
 * So the two facts the bare message hides are:
 *   1. the SIGTERM reaches `/bin/sh`, not `git` — the pre-commit hook keeps
 *      running detached and rewrites the index/stash seconds after the error;
 *   2. at the moment of the error the working tree can be empty on purpose.
 * A blind retry therefore races a live hook (stash pop vs. a second commit →
 * conflicted index), and "my changes are gone" is the model's likely reading of
 * a clean `git status`.
 *
 * This module measures the repo instead of guessing: HEAD before vs. after,
 * what is staged, whether a stash is holding the work, and a leftover
 * `index.lock`. It never mutates anything — it only reports.
 *
 * The 15 s cap lives inside the verbatim arm (`timeout: 15000`, r44 G1) and
 * `git_commit` accepts no timeout argument, so the honest fix offered to the
 * caller is the route that DOES accept one: shell_exec with `timeout: 300`.
 */

const { execSync } = require("child_process");

/** The cap the verbatim arm passes to `git commit` (see GIT_COMMIT_ARM_CAP_* test). */
const GIT_COMMIT_CAP_MS = 15000;

/** Node reports a killed execSync this way; nothing else in the git arms says it. */
const GIT_COMMIT_TIMEOUT_RE = /ETIMEDOUT|SIGTERM|SIGKILL|timed out|killed/i;

function isGitCommitTimeoutError(err) {
  return GIT_COMMIT_TIMEOUT_RE.test(String(err == null ? "" : err));
}

/** Run one git probe with its own small budget; any failure returns null. */
function _git(dir, argv, timeout = 8000) {
  try {
    return execSync("git " + argv, {
      cwd: dir,
      encoding: "utf8",
      timeout,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (_e) {
    return null;
  }
}

/** HEAD sha (or null for a repo with no commit yet). */
function gitHead(dir) {
  const out = _git(dir, "rev-parse --verify HEAD", 5000);
  return out ? out.trim() : null;
}

/**
 * Read-only snapshot of the repo right after the timeout. Every field is
 * measured; a probe that fails is reported as null, never as a guessed zero.
 */
function probeGitCommitState(dir) {
  const state = {
    head: gitHead(dir),
    staged: null,
    unstaged: null,
    untracked: null,
    stash: null,
    newestStash: null,
    indexLock: null,
  };
  const status = _git(dir, "status --porcelain=v1");
  if (status !== null) {
    const lines = status.split("\n").filter(Boolean);
    state.staged = lines.filter((l) => l[0] !== " " && l[0] !== "?").length;
    state.unstaged = lines.filter((l) => l[0] === " " && l[1] !== "?").length;
    state.untracked = lines.filter((l) => l[0] === "?").length;
  }
  const stash = _git(dir, "stash list --format=%gd%x09%gs", 5000);
  if (stash !== null) {
    const entries = stash.split("\n").filter(Boolean);
    state.stash = entries.length;
    if (entries.length) {
      const [ref, ...rest] = entries[0].split("\t");
      state.newestStash = { ref: ref || "stash@{0}", subject: rest.join("\t") || "" };
    }
  }
  try {
    state.indexLock = require("fs").existsSync(require("path").join(dir, ".git", "index.lock"));
  } catch (e) {
    // [W1110-A70] existsSync nearly never throws — when it does (dir is not a
    // string, broken symlink, fs error) the lock diagnostic silently downgraded
    // to indexLock=null with zero trail, and the "a git process is still
    // holding the repo" clue vanished from the exact message the agent reads
    // mid-timeout. Bounded warn only; never throws, null semantics unchanged.
    state.indexLock = null;
    console.warn(
      "[git-commit-state] index-lock probe failed:",
      String(dir).slice(0, 200),
      String((e && e.message) || e).slice(0, 120)
    );
  }
  return state;
}

const _short = (sha) => (typeof sha === "string" && sha ? sha.slice(0, 7) : null);

/**
 * Turn "the commit died and I cannot tell what happened" into measured facts.
 * Pure text assembly — caller supplies the state it measured (or we measure).
 *
 * @param {object} opts
 * @param {string} opts.dir        resolved repo dir
 * @param {string|null} opts.headBefore  HEAD captured BEFORE the commit started
 * @param {number} opts.elapsedMs  wall clock the tool actually spent
 * @param {string} opts.originalError the bare error the arm produced
 * @param {object} [opts.state]    pre-measured probe (tests inject this)
 */
function describeGitCommitTimeout(opts = {}) {
  const dir = opts.dir || "";
  const state = opts.state || probeGitCommitState(dir);
  const secs = Math.max(1, Math.round(Number(opts.elapsedMs) || 0) / 1000);
  const before = _short(opts.headBefore);
  const after = _short(state.head);

  let headLine;
  let landed = null;
  if (opts.headBefore === undefined) {
    headLine = `HEAD is ${after || "(no commit yet)"}; the previous HEAD could not be read before the attempt, so whether the commit landed is UNKNOWN — verify with \`git log -1\` before anything else.`;
  } else if (!opts.headBefore && after) {
    landed = true;
    headLine = `HEAD did not exist before the attempt and is now ${after} ⇒ the commit DID land (this was the repo's first commit), despite the timeout.`;
  } else if (before && after && before === after) {
    landed = false;
    headLine = `HEAD was ${before} before the attempt and is still ${before} ⇒ the commit did NOT land.`;
  } else if (before && after) {
    landed = true;
    headLine = `HEAD moved ${before} → ${after} ⇒ the commit DID land despite the timeout — do NOT commit again, that would create a duplicate.`;
  } else {
    headLine = `HEAD could not be read after the timeout (repo locked or index damaged) — treat the commit state as UNKNOWN.`;
  }

  // What is in the tree right now, and whether a hook stash is holding the work.
  const parts = [];
  if (state.staged === null) {
    parts.push("the working tree could not be read");
  } else {
    parts.push(`${state.staged} staged / ${state.unstaged} unstaged / ${state.untracked} untracked`);
  }
  const treeClean = state.staged === 0 && state.unstaged === 0 && state.untracked === 0;
  const stashLine =
    state.stash === null
      ? ""
      : state.stash === 0
        ? " `git stash list` is empty."
        : ` \`git stash list\` has ${state.stash} entr${state.stash === 1 ? "y" : "ies"}` +
          (state.newestStash ? `, newest \`${state.newestStash.ref}\` "${state.newestStash.subject}".` : ".");

  const cleanWarn =
    landed === false && treeClean && state.stash
      ? " ⚠️ The tree reads CLEAN right now because the hook parked it — that is a BACKUP, not lost work."
      : "";

  const lockLine = state.indexLock
    ? " ⚠️ `.git/index.lock` exists: a git process is still holding the repo (the hook that outlived the kill). Do not delete it yet and do not start another commit — it will fail with `Unable to create index.lock`."
    : "";

  return (
    `git_commit abandoned the commit after ${secs}s — the hard ${Math.round(GIT_COMMIT_CAP_MS / 1000)}s cap inside git_commit fired mid-hook. ` +
    `MEASURED STATE (${dir || "repo"}): ${headLine}` +
    ` Working tree: ${parts.join("; ")}.` +
    stashLine +
    cleanWarn +
    lockLine +
    ` The kill hit \`/bin/sh\`, NOT git: the pre-commit hook keeps running detached and rewrites the index and stash when it finishes (measured here: a lint-staged-style hook popped its backup stash ~4s AFTER this error returned, restoring the files). ` +
    `So wait a few seconds and re-read \`git status\` / \`git log -1\` before deciding anything; do not \`git stash pop\` while the hook is still alive, and do not re-send git_commit unchanged — it would hit the same ${Math.round(GIT_COMMIT_CAP_MS / 1000)}s with a second hook racing the first. ` +
    `git_commit has no timeout argument; to commit a repo whose pre-commit hook (lint-staged/biome) needs longer, use shell_exec { command: "git commit -m '<message>'", timeout: 300 } instead. ` +
    `Original error: ${opts.originalError || "spawnSync /bin/sh ETIMEDOUT"}`
  );
}

module.exports = {
  GIT_COMMIT_CAP_MS,
  GIT_COMMIT_TIMEOUT_RE,
  isGitCommitTimeoutError,
  gitHead,
  probeGitCommitState,
  describeGitCommitTimeout,
};
