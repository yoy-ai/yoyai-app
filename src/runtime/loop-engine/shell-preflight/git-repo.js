/**
 * P3-168 — `fatal: not a git repository (or any of the parent directories): .git`.
 *
 * Evidence (1,200 mirrored failure rows, 6 agents, 2026-10-27..11-01):
 * 26 rows from 3 agents carry this line — david 13, HugoDay 7, Fay 6 — and NOT
 * ONE of them got a hint that names the fact git just proved. The rows split
 * three ways and every way cost at least one turn:
 *
 *   • 10 rows (`cd X && git …`, ≥2 `&&`) got the P3-79 chain line — "Fix THAT
 *     step (a missing file, a directory that is not a git repo, a refused
 *     connection)". A three-way menu is not a diagnosis, so david retried the
 *     SAME tree with three different paths (…/projects/source,
 *     …/missions/m-chatlink-rnd-20261024, …/projects) between 10-27 and 10-29,
 *     and all three failed identically — because git had already walked every
 *     ancestor of that tree and found no `.git` anywhere.
 *   • 4 rows got the `;` claim ("`;` multi-statement lines are unreliable in
 *     this shell wrapper") — provably false: git's own stderr arrived intact,
 *     so the transport worked and the multi-statement line delivered its output.
 *   • 5 rows got NO hint at all (`git_status` tool rows are handled on the tool
 *     side; the shell rows here are `&&` chains with a redirect that hid the
 *     chain, e.g. david 2026-10-28T23:03:50Z).
 *
 * The one fact no hint spelled out: **git searched the directory it ran in AND
 * every parent up to `/`**. So the answer is never "try another path" — a
 * sibling or a parent deep inside the same tree fails byte-identically, and a
 * parent ABOVE the tree was already ruled out. The work tree is either BELOW
 * the directory (one `find` away) or not on this machine.
 *
 * Second shape: `fatal: not a git repository: '<path>'` (a path, no `(or any of
 * the parent directories)` clause) is NOT the cwd form — git was handed a
 * repository path explicitly (GIT_DIR / GIT_WORK_TREE env, `--git-dir`,
 * `--work-tree`). There is nothing to search: the named path is wrong.
 *
 * Contract (additive, one-way — same rule as P3-79/P3-124/P3-143/P3-150/P3-167):
 *  1. fires only on git's OWN `fatal: not a git repository` line;
 *  2. says which of the two shapes it is, and for the cwd form whether the
 *     `cd` can even be trusted (an `&&` proves the directory exists; a `;`,
 *     `||` or a bare default cwd does not);
 *  3. gives ONE measurement that ends the guessing, plus the fleet convention;
 *  4. withdraws the `;` / `&&` shape claims in the facade — the command ran.
 */

const { _runsRemoteBox } = require("./ssh");

/** git's own line, both spellings. The capture stops at a quote or whitespace so
 * a log line that continues after it (`… : .git ---GITROOT--- …`) cannot turn the
 * cwd form into a fake named path. */
const GIT_NOT_REPO =
  /fatal: not a git repository(?: \(or any of the parent directories\))?: (?:'([^'\n]*)'|"([^"\n]*)"|([^\s'"\n]+))/;

/** Same-length view with quoted spans blanked, so `echo "=== git ==="` is not a git call. */
function _blankQuoted(s) {
  return String(s).replace(/(['"])(?:\\.|(?!\1)[\s\S])*?\1/g, (m) => " ".repeat(m.length));
}

/** The `cd <dir>` (or nothing) that put git where it ran, plus the separator. */
function _gitCwdBefore(src) {
  const raw = typeof src === "string" ? src : "";
  const bare = _blankQuoted(raw);
  const gitAt = bare.search(/\bgit\b/);
  if (gitAt < 0) return { dir: null, sep: null };
  const re = /\bcd\s+(?:'([^']*)'|"([^"]*)"|([^\s;&|]+))/g;
  let last = null;
  for (const m of raw.matchAll(re)) {
    if (m.index >= gitAt) break;
    // `xcd`/`cdx` inside a word is not a command; the quote-blanked view decides.
    if (!/^cd\s/.test(bare.slice(m.index))) continue;
    last = m;
  }
  if (!last) return { dir: null, sep: null };
  const dir = last[1] || last[2] || last[3] || null;
  const rest = bare.slice(last.index + last[0].length, gitAt);
  // The FIRST top-level separator after the `cd` decides whether it completed:
  // `cd A && git …` proves A exists, `cd A; git …` and `cd A || cd B; git …`
  // prove nothing (a failed `cd` leaves the previous cwd in place).
  const candidates = [
    ["&&", rest.indexOf("&&")],
    ["||", rest.indexOf("||")],
    [";", rest.indexOf(";")],
  ].filter(([, at]) => at >= 0);
  if (!candidates.length) return { dir, sep: null };
  candidates.sort((a, b) => a[1] - b[1]);
  return { dir, sep: candidates[0][0] };
}

function _gitRepoHint(cmd, failureText) {
  const out = typeof failureText === "string" ? failureText : "";
  const src = typeof cmd === "string" ? cmd : "";
  if (!src) return null; // no command text → cannot say WHERE git ran; stay silent
  const m = GIT_NOT_REPO.exec(out);
  if (!m) return null;

  const named = String(m[1] || m[2] || m[3] || "").trim();
  const remote = _runsRemoteBox(src);
  // Keep the fleet-convention lead only where it is true: the YOY checkouts are
  // `$HOME/YOY/source` on every agent box, but a remote/WSL command's `$HOME`
  // is a different machine's.
  const convention = remote ? "" : " On a YOY agent box the shared checkout is `$HOME/YOY/source`.";

  if (named && named !== ".git") {
    return {
      kind: "git-not-a-repo-named-path",
      text:
        `git was TOLD which repository to use (\`${named}\`) and that path is not one — this is not about the directory you were standing in. ` +
        "The setting arrives from the environment (`GIT_DIR`, `GIT_WORK_TREE`) or from a flag (`--git-dir`, `--work-tree`, or `core.worktree` in a config file). " +
        `Nothing on disk changed and re-sending the call reproduces it exactly: run \`env -u GIT_DIR -u GIT_WORK_TREE git -C <repo> status\` to prove the checkout is fine with the environment out of the way, then fix the flag/config instead of the path argument.`,
    };
  }

  const { dir, sep } = _gitCwdBefore(src);
  const where = dir ? `\`${dir}\`` : "the shell's default cwd (no `cd` preceded the git call)";
  const entered =
    sep === "&&"
      ? `\`cd ${dir || "…"}\` is joined by \`&&\`, so it returned 0 and that directory EXISTS — it is simply not versioned.`
      : dir
        ? `\`cd ${dir}\` is joined by \`${sep || "no separator"}\`, so the \`cd\` may never have completed and git ran in whatever cwd the shell already had — confirm the directory first (\`ls -d ${dir}\`).`
        : "no `cd` preceded the git call, so it ran in the agent's own working directory.";

  return {
    kind: "git-not-a-repo-cwd",
    text:
      `git RAN and its own stderr line is the whole answer: it searched ${where} AND every parent directory up to \`/\` — none of them holds a \`.git\`. ${entered} ` +
      "Do NOT re-send with another path from the same tree: a sibling or a deeper directory fails identically, and every ancestor was already ruled out by this very run. " +
      `Locate the work tree in ONE measurement — \`find ${dir || "$PWD"} -maxdepth 4 -name .git -print 2>/dev/null | head -5\` — and pass the directory that owns the \`.git\` it prints.` +
      convention +
      " If that find prints nothing, this tree is not versioned at all: read and write the files directly instead of asking git about them.",
  };
}

module.exports = { _gitRepoHint, _gitCwdBefore, _blankQuoted, GIT_NOT_REPO };
