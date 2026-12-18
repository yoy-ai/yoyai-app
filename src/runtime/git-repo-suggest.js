/**
 * git-repo-suggest.js — [P3-82 2026-10-29 fleet audit] "not a git repository" now
 * says WHERE the repos actually are.
 *
 * Fleet evidence (three-box failure-log, 14h window): 8 rows of
 * `fatal: not a git repository (or any of the parent directories): .git` from
 * three different agents — HugoDay `2026-10-28T21:57:15Z`/`21:57:35Z`,
 * Fay `2026-10-29T00:24:32Z`/`03:23:08Z`, DavidParker `03:47:49Z`/`03:48:07Z`
 * (two rows 18s apart). The shell-hints table (P3-11) already catches the
 * signature, but its advice is circular: "run `git rev-parse --show-toplevel`
 * first and pass the repo root". David ran exactly that and got the same
 * `fatal`, because the real gap is not the spelling of the path — it is that
 * the agent does not know which directories on THIS box are repos. The agent
 * home (`~/YOY/<Agent>`), `workspace/`, `workspace/projects/<project>/` are
 * plain folders; the repos sit in `~/YOY/deploy-main` and `~/YOY/source`.
 *
 * So: on that signature only, measure the disk and name the real repos, read
 * the branch straight out of `.git/HEAD` (no spawn — this runs while the turn
 * is already blocked), and never guess. When nothing is measurable (remote
 * shell, ssh/wsl/docker, deleted tree) return "" so the static hint — or
 * silence — stays exactly as it was.
 *
 * Never throws. "" means "nothing measured to add".
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { _escapeRe } = require("./loop-engine/shell-preflight/heredoc-hints");

const TRIGGER = /not a git repository|not a valid (?:git )?repository/i;

// The failure is on the local box only when the shell ran locally. `ssh`,
// `wsl`, `docker exec` and friends run the git command on ANOTHER machine —
// a local scan would confidently name repos that the failing call never saw.
const REMOTE = /\b(?:ssh|scp|rsync|wsl|docker|podman|kubectl|vagrant)\b/;

const MAX_CANDIDATES = 4;
const MAX_ANCESTORS = 4;
const MAX_DIRS = 400;
const MAX_REPOS = 3;
// Collect a few more than we print so the ranking can pick the one the command
// actually names (David asked for `source`; proximity alone offered him
// yoyai-website/internal-docs/cosyvoice-lib and never the repo he wanted).
const MAX_FOUND = 30;
const SKIP_NAMES = new Set(["node_modules", ".git", ".hg", ".svn", "Library"]);

function _isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch (_) {
    // best-effort probe: unreadable and missing are the same answer here
    return false;
  }
}

function _expand(p, cwd) {
  let s = String(p || "").trim();
  if (!s) return "";
  if (s === "~") s = os.homedir();
  else if (s.startsWith("~/")) s = path.join(os.homedir(), s.slice(2));
  if (!path.isAbsolute(s)) s = path.resolve(cwd || process.cwd(), s);
  return path.normalize(s);
}

/** `/abs/dir/.git` when `dir` is a repo root (dir form, or worktree file form). */
function _gitEntryAt(dir) {
  const g = path.join(dir, ".git");
  try {
    const st = fs.lstatSync(g);
    if (st.isDirectory() || st.isFile()) return g;
  } catch (_) {
    // best-effort probe: no .git entry means "not a repo root", which is an answer
    return null;
  }
  return null;
}

/** Nearest ancestor that is a repo root, or null. */
function _repoRootOf(dir) {
  let cur = path.resolve(dir);
  for (let i = 0; i < 12; i++) {
    if (_gitEntryAt(cur)) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

/** Branch name from .git/HEAD, following the `gitdir:` file used by worktrees. */
function _branchOf(root) {
  try {
    let gitDir = path.join(root, ".git");
    const st = fs.lstatSync(gitDir);
    if (st.isFile()) {
      const raw = fs.readFileSync(gitDir, "utf8").trim();
      const m = /^gitdir:\s*(.+)$/.exec(raw);
      if (!m) return "";
      gitDir = path.resolve(root, m[1].trim());
    }
    const head = fs.readFileSync(path.join(gitDir, "HEAD"), "utf8").trim();
    const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
    if (ref) return ref[1];
    if (/^[0-9a-f]{7,40}$/i.test(head)) return `detached at ${head.slice(0, 8)}`;
  } catch (_) {
    // best-effort probe: the branch is simply unknown, never guessed
    return "";
  }
  return "";
}

/** Directories the command actually worked in: its `cd`/`git -C` targets, then cwd. */
function _candidateDirs(command, cwd) {
  const out = [];
  const seen = new Set();
  const push = (p) => {
    if (!p || seen.has(p) || !_isDir(p)) return;
    seen.add(p);
    out.push(p);
  };
  const src = String(command || "");
  const re = /\b(?:cd|pushd)\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))|\bgit\s+-C\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const raw = m[1] || m[2] || m[3] || m[4] || m[5] || m[6] || "";
    if (!raw || /^\$|^-$/.test(raw)) continue;
    push(_expand(raw, cwd));
    if (out.length >= MAX_CANDIDATES) break;
  }
  push(path.resolve(cwd || process.cwd()));
  return out.slice(0, MAX_CANDIDATES);
}

/** Repos that exist in `dir` or up to MAX_ANCESTORS of its parents, closest first. */
function _nearbyRepos(dir) {
  const found = [];
  const seen = new Set();
  let visited = 0;
  const levels = [];
  let cur = path.resolve(dir);
  for (let i = 0; i <= MAX_ANCESTORS; i++) {
    levels.push(cur);
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  for (let level = 0; level < levels.length; level++) {
    let entries = [];
    try {
      entries = fs.readdirSync(levels[level], { withFileTypes: true });
    } catch (_) {
      // best-effort probe: an unreadable level contributes nothing measured
      continue;
    }
    // No per-level cap: a flat cap let the closest levels flood the list
    // (David's projects/ + workspace/ alone hold 12 repos) and hide
    // `~/YOY/source` — the repo his command actually named — three levels up.
    // The budget is MAX_DIRS/MAX_FOUND instead, and _rankRepos picks the
    // repo whose name appears in the command.
    for (const e of entries) {
      if (!e.isDirectory() || SKIP_NAMES.has(e.name)) continue;
      if (visited++ >= MAX_DIRS) return found; // bounded: never crawl a whole home dir
      const child = path.join(levels[level], e.name);
      if (seen.has(child)) continue;
      seen.add(child);
      if (_gitEntryAt(child)) {
        found.push({ root: child, level });
        if (found.length >= MAX_FOUND) return found;
      }
    }
  }
  return found;
}

function _short(p) {
  const home = os.homedir();
  return home && p.startsWith(`${home}${path.sep}`) ? `~/${path.relative(home, p)}` : p;
}

/** A repo whose own name appears in the command is the one the agent meant. */
function _rankRepos(repos, command) {
  const cmd = String(command || "");
  return repos
    .map((r) => {
      const base = path.basename(r.root);
      const named =
        base.length >= 3 && new RegExp(`(^|[^\\w.-])${_escapeRe(base)}([^\\w.-]|$)`).test(cmd) ? 1 : 0;
      return { root: r.root, level: r.level, base, named };
    })
    .sort((a, b) => b.named - a.named || a.level - b.level || a.base.localeCompare(b.base))
    .slice(0, MAX_REPOS);
}

/**
 * @param {string} command  the shell command that failed
 * @param {string} output   stderr (and stdout) that carried the git message
 * @param {string} [cwd]    the directory the shell ran in
 * @returns {string} one actionable line, or "" when nothing was measured
 */
function gitRepoHint(command, output, cwd) {
  const text = String(output || "");
  if (!TRIGGER.test(text)) return "";
  if (REMOTE.test(String(command || ""))) return ""; // repos live on the other box

  let candidates;
  try {
    candidates = _candidateDirs(command, cwd);
  } catch (_) {
    // best-effort probe: no readable tree means no measured hint
    return "";
  }
  if (!candidates.length) return "";
  const where = candidates[0];

  // Case 1: the path IS a repo — the failing git call ran somewhere else.
  let insideRepo = null;
  try {
    insideRepo = _repoRootOf(where);
  } catch (_) {
    // best-effort probe: treat as "not inside a repo" and keep measuring
    insideRepo = null;
  }
  if (insideRepo) {
    const branch = _branchOf(insideRepo);
    return (
      `MEASURED: \`${where}\` IS inside a git work tree (root \`${_short(insideRepo)}\`${branch ? `, branch ${branch}` : ""}) — ` +
      "so the git command that failed ran somewhere else: check for a later `cd` onto a non-repo folder, a `git -C <path>` " +
      "argument, or a subshell. Do not re-run the same chain unchanged."
    );
  }

  let repos = [];
  try {
    repos = _nearbyRepos(where);
    // Prefer the first candidate that found something (the agent's own `cd`).
    if (!repos.length) {
      for (const c of candidates.slice(1)) {
        repos = _nearbyRepos(c);
        if (repos.length) break;
      }
    }
    repos = _rankRepos(repos, command);
  } catch (_) {
    // best-effort probe: the scan failing must not cost the caller its error
    repos = [];
  }

  if (!repos.length) {
    return (
      `MEASURED: \`${where}\` is not inside a git work tree (no \`.git\` in it or its ${MAX_ANCESTORS} nearest parents) and no repo ` +
      "exists in those directories either — `git rev-parse --show-toplevel` fails there for the same reason, so re-running it is a lost turn. " +
      "Decide first whether that folder is meant to be a repo, then either work inside an existing repo root or drop the git step."
    );
  }

  const list = repos
    .map((r) => {
      const b = _branchOf(r.root);
      return `\`${_short(r.root)}\`${b ? ` (${b})` : ""}`;
    })
    .join(", ");
  return (
    `MEASURED: \`${where}\` is not inside a git work tree (no \`.git\` in it or its parents), and \`git rev-parse --show-toplevel\` ` +
    `fails there for exactly that reason. The git repos that DO exist on this box: ${list}. ` +
    "Run the git command from a repo root (`git -C <repo> status`, or `cd <repo> && git …`) instead of from the agent home or " +
    "`workspace/` — those folders are not repos."
  );
}

module.exports = { gitRepoHint, _repoRootOf, _branchOf, _nearbyRepos, _rankRepos };
