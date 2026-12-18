/**
 * shell-preflight/git-ignored.js — [P3-185 2026-11-02 fleet audit]
 * `The following paths are ignored by one of your .gitignore files:` after
 * `git add`.
 *
 * Fleet evidence (1,240-row mirrored sample, 6 agents, 2026-10-27..11-02):
 * 14 rows carry git's line, and NOT ONE of them got a hint that names it —
 * every single one got the P3-79 three-way menu ("Fix THAT step (a missing
 * file, a directory that is not a git repo, a refused connection)"), which is a
 * menu, not a diagnosis. The rows cost turns the same way each time:
 *
 *   • DavidParker 2026-10-27, three attempts in 36 min — `git add deploy/chat-web/…`
 *     (11:32:28Z), then `deploy/chat-web/chat.js` (12:03:09Z), then
 *     `deploy/chat-web/buildid.txt index.html …` (12:08:47Z). Same `deploy`
 *     pathspec, three different file selections: the tree was never the problem.
 *   • HugoDay 2026-10-31T14:48:57Z + 2026-11-01T08:18:26Z and
 *     2026-11-01T16:58:23Z/17:46:55Z — `docs/audits/silent-catch-baseline.json`
 *     and `backups/c53x-main-pre.js` appended to an otherwise clean `git add`.
 *   • Fay 2026-11-01T05:17:23Z + 18:08:04Z — `backups/w41b-design-v2.css.bak`
 *     and two `data/kb-rules.bak-*` files appended to a `git add -A`.
 *
 * What the one-line answer has to say, and what was measured on this host
 * (git 2.5x, scratch repo, three paths, one `git add`):
 *
 *   ADD_EXIT=1
 *   staged: docs/b.json  src.js      ← a path git already TRACKS is staged even
 *                                       when its directory is ignored, and so is
 *                                       every ordinary path
 *   not staged: deploy/other.js      ← an UNTRACKED path under an ignored dir
 *   `git commit` run on its own → COMMIT_OK
 *
 * So the warning is not "the add failed": it is git refusing those pathspecs
 * while exiting 1, which is exactly what stops a `&&` chain — the `git commit`
 * and `git push` after it never ran, on top of files that are already in the
 * index. Re-sending the same `add` reproduces the same line; `git add -f`
 * (git's own hint) would instead drag build output and backups into the repo.
 *
 * Contract (additive, one-way — same rule as P3-79/P3-150/P3-168/P3-173):
 *  1. fires only on git's own `The following paths are ignored …` header, and
 *     only when the failing command really runs `git add` (quoted text blanked);
 *  2. names the refused path(s) git printed, and says which of the two kinds of
 *     path they can be — tracked (still staged) or untracked (skipped);
 *  3. gives ONE measurement (`git diff --cached --name-only`) plus the single
 *     step that is actually left (`git commit`), instead of a re-send;
 *  4. refuses git's own `-f` suggestion with the reason;
 *  5. withdraws the `;`/`&&` shape claims and the P3-79 catch-all — the command
 *     DID run and git's stderr already named the failing step;
 *  6. pure: no fs, no network, never throws.
 */

const { _stripQuoted } = require("./cmd-utils");

/** git's own header (git ≥2.24 wording; the singular variant is kept too). */
const GIT_IGNORED_HEADER = /The following paths? (?:is|are) ignored by one of your \.gitignore files:\s*\n/;

/** Paths git prints after the header, one per line, until its `hint:` block or
 * the wrapper's `[cmd]` echo. A line that carries a `word: ` prefix is another
 * command's stderr that landed in the same buffer (David's row also carried
 * `tail: /tmp/w253-dry.txt: No such file or directory`), not a pathspec. */
function _ignoredPaths(out) {
  const m = GIT_IGNORED_HEADER.exec(out);
  if (!m) return [];
  const after = out.slice(m.index + m[0].length).split("\n");
  const paths = [];
  for (const raw of after) {
    const line = raw.trim();
    if (!line) continue;
    if (/^hint:/.test(line) || /^\[cmd\]/.test(line) || /^💡/.test(line)) break;
    // `tail: …`, `head: …`, `fatal: …` — a prefixed diagnostic, not a path.
    if (/^[A-Za-z0-9_.-]+:\s/.test(line)) continue;
    if (/^\[/.test(line)) break;
    paths.push(line);
    if (paths.length >= 6) break;
  }
  return paths;
}

/**
 * The `git add` shape, defined ONCE: `_runsGitAdd` tests it and `_afterAdd`
 * locates it. Previously two identical literals sat three lines apart, so a
 * tightening of the pattern could silently apply to detection but not to the
 * span that names the skipped steps.
 *
 * SECURITY NOTE (T2-BC, security/detect-unsafe-regex): star height is 2, so the
 * rule fires, but the pattern is measurably LINEAR — 8kB→32kB growth was
 * x1.70 (`git `*n+"x") and x2.00 (`git -C `*n+"x"), 32kB ≈ 0.04–0.07ms.
 * Each optional repetition must consume a literal `-C ` before `\S+`, and
 * `\S`/`\s` are disjoint, so no input splits one run two ways. Re-measure if
 * the shape changes.
 */
// eslint-disable-next-line security/detect-unsafe-regex
const _GIT_ADD_RE = /\bgit\s+(?:-[Cc]\s+\S+\s+)?add\b/;

/** Does the failing line actually run `git add` (not `git commit -m "…git add…"`)? */
function _runsGitAdd(cmd) {
  return _GIT_ADD_RE.test(_stripQuoted(cmd));
}

/** Everything after the `git add …` segment, so the skipped steps can be named. */
function _afterAdd(cmd) {
  const bare = _stripQuoted(cmd);
  const at = bare.search(_GIT_ADD_RE);
  return at < 0 ? "" : bare.slice(at);
}

/**
 * @param {string} cmd raw shell command
 * @param {string} failureText captured stderr/wrapper text
 * @returns {{kind:string, text:string}|null}
 */
function _gitIgnoredAddHint(cmd, failureText) {
  const out = typeof failureText === "string" ? failureText : "";
  const src = typeof cmd === "string" ? cmd : "";
  if (!src || !out) return null;
  if (!GIT_IGNORED_HEADER.test(out)) return null;
  if (!_runsGitAdd(src)) return null;

  const paths = _ignoredPaths(out);
  const named = paths.length
    ? paths.map((p) => `\`${p}\``).join(", ")
    : "the path(s) git printed above";
  const tail = _afterAdd(src);
  const styledAdd = /\bgit\s+add\s+(-A|--all)\b/.test(_stripQuoted(src));
  const commitAfter = /\bgit\s+commit\b/.test(tail);
  const pushAfter = /\bgit\s+push\b/.test(tail);

  const skipped = commitAfter
    ? pushAfter
      ? "the `git commit` and `git push` after this add never ran"
      : "the `git commit` after this add never ran"
    : pushAfter
      ? "the `git push` after this add never ran"
      : null;

  const kind =
    "Git exits 1 for this refusal but it is not an all-or-nothing add: every path it did NOT refuse was staged anyway — and `.gitignore` never applies to a file git already tracks, so " +
    "a tracked path under an ignored directory (a baseline/audit file, for instance) is IN the index right now, while an untracked backup or build artefact under that same directory was skipped. " +
    (skipped
      ? `That exit 1 also stopped your \`&&\` chain: ${skipped}.`
      : "That exit 1 belongs to the refusal alone — no later step was skipped by it.");

  const measure =
    "Measure before touching anything: `git diff --cached --name-only` shows exactly what the index holds after this add.";

  const act = commitAfter
    ? "Then run ONLY the step that was skipped — `git commit …` (the real files are already staged) — instead of re-sending the whole `git add`: the identical add reprints this identical line and changes nothing."
    : "Then drop the refused pathspec(s) from the add and commit the sources you actually changed; re-sending the identical add reprints this identical line.";

  const noForce =
    "Do NOT follow git's `Use -f` suggestion here: forcing " +
    `${named} pulls build output, snapshots and backups into the tree` +
    (styledAdd ? " — and `git add -A` already picked up everything that is not ignored, so `-f` adds nothing you wanted." : ".") +
    " If one of those files genuinely belongs in the repo, that is a `.gitignore` decision, not a flag.";

  return {
    kind: "git-add-ignored-paths",
    text: `git REFUSED the pathspec(s) ${named} and said so on its own stderr. ${kind} ${measure} ${act} ${noForce}`,
  };
}

module.exports = { _gitIgnoredAddHint, _ignoredPaths, GIT_IGNORED_HEADER };
