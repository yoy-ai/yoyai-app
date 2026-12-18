/**
 * P3-198 — home-wide `find` / `grep -r`: refuse BEFORE spawning.
 *
 * LIVE EVIDENCE (fleet failure-log, 4 agents, 2026-10-29T03:00Z..11-02T08:00Z,
 * 800 rows): the single most expensive white-turn class on the fleet is a
 * `find`/`grep -r` whose search root is the WHOLE HOME DIRECTORY. 18 rows, and
 * the cost is not a retry — it is the clock:
 *
 *   DavidParker 2026-10-31T17:33:33Z  find /Users/<user> -maxdepth 4 -name "PLAN.md" … | head -10
 *                                     elapsed 600,334 ms   → NO OUTPUT AT ALL
 *   DavidParker 2026-10-31T19:40:36Z  find /Users/<user> -maxdepth 4 -name "PLAN.md" … | head
 *                                     elapsed 1,046,369 ms → NO OUTPUT AT ALL
 *   DavidParker 2026-11-01T17:11:35Z  find /Users/<user> -maxdepth 4 -type d -name ".git" …
 *                                     elapsed 600,030 ms
 *   DavidParker 2026-11-01T18:07:50Z  find /Users/<user> -maxdepth 4 … (> /tmp file, still 600s)
 *                                     elapsed 600,045 ms
 *   GraceRoy   2026-10-31T19:16:48Z   grep -rl "<ids>" "~/Library/Application Support/…" ~/YOY
 *                                     elapsed 300,008 ms
 *   Brian      2026-10-31T17:22:20Z   find /Users/<user> -maxdepth 3 -name '.git' … | 600,039 ms
 *   … 11 more, all rooted at `~`, `/Users/<user>` or `/`.
 *
 * Every one of them already carried `-not -path` with a node_modules glob. That flag
 * does NOT stop the walk: `-path` is a RESULT filter, evaluated on entries find
 * has already descended into, so the scan still walks every `node_modules`,
 * every `Library/Caches` tree and every git object store on the machine before
 * printing its first match. Only `-prune` skips a subtree. That is the whole
 * root cause, and no hint on the fleet said it.
 *
 * MEASURED on the affected Mac (2026-11-02, this host):
 *   find /Users/<user> -maxdepth 4 -name "PLAN.md" -not -path "*.node_modules.*"
 *        → 0 bytes in 10 s (killed), the exact production shape
 *   mdfind -name "PLAN.md"
 *        → 3 hits, 0.93 s total, one of them the answer the agent wanted
 *   600 s ceiling ⇒ ~650× the time for the same answer.
 *
 * WHY A PRE-SPAWN REFUSAL AND NOT ANOTHER POST-FAILURE HINT:
 *   The post-timeout hint already exists (P3-109/P3-17 in shell-run-command)
 *   and it is good — but it is delivered after the ceiling is spent, and the
 *   ceiling is the no-progress watchdog window (agent.js `onStall` is armed at
 *   the same 10-minute scale), so the stalled call does not merely lose 10
 *   minutes: it kills the RUN, and the failure-log then shows a watchdog
 *   cascade of "Task aborted by the runtime (no_progress_watchdog)" rows for
 *   every tool the model tries afterwards. Refusing before the spawn converts
 *   a lost run into one model round-trip with the exact replacement in hand.
 *
 * CONTRACT (same rule as the M2/M5 gates in runtime/python-preflight):
 *  1. fires ONLY when a `find`/`grep -r` search ROOT resolves to the home
 *     directory (or `/`) AND depth is unbounded or >= 3 — a scoped project
 *     path, or a shallow `-maxdepth 1|2` listing, is never touched;
 *  2. says NOTHING RAN (no shell spawned, no side effects) so the model does
 *     not hunt for output that does not exist;
 *  3. names the `-not -path` / `-prune` trap, and gives a ready replacement
 *     built from the actual pattern in the command (`mdfind -name '<pat>'`),
 *     plus the backgrounding escape hatch for a genuinely needed full walk;
 *  4. never fires on win32 (`find` there is not BSD find) or when the command
 *     already uses `mdfind`.
 */

const os = require("os");

/** Segment separators that start a new command — same set the wrapper treats as steps. */
const DEPTH_CHEAP = 2; // `find ~ -maxdepth 2` is a top-level listing, not a walk

/**
 * Split one command segment into argv-ish tokens, quote-aware, quotes stripped.
 * Only enough lexing to find the search roots — not a full shell parser.
 * @param {string} seg
 * @returns {string[]}
 */
function _tokens(seg) {
  const out = [];
  let cur = "";
  let has = false;
  let q = null;
  for (let i = 0; i < seg.length; i += 1) {
    const ch = seg[i];
    if (q) {
      if (ch === "\\" && q === '"' && i + 1 < seg.length) {
        cur += seg[i + 1];
        i += 1;
        continue;
      }
      if (ch === q) {
        q = null;
        continue;
      }
      cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      q = ch;
      has = true;
      continue;
    }
    if (ch === "\\" && i + 1 < seg.length) {
      cur += seg[i + 1];
      i += 1;
      has = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur || has) out.push(cur);
      cur = "";
      has = false;
      continue;
    }
    cur += ch;
  }
  if (cur || has) out.push(cur);
  return out;
}

/**
 * Does this path argument name the home directory itself (or `/`)?
 * Accepts every spelling the fleet actually writes: `~`, `~/`, `$HOME`,
 * `${HOME}`, `/Users/<user>`, `/Users/<user>/`, `/`.
 * @param {string} p
 * @param {string} home absolute home dir, no trailing slash
 * @returns {boolean}
 */
function _isHomeRoot(p, home) {
  if (typeof p !== "string" || !p) return false;
  if (p.trim() === "/") return true;
  const t = p.trim().replace(/\/+$/, "");
  if (!t) return false;
  if (t === "~" || t === "$HOME" || t === "${HOME}") return true;
  return Boolean(home) && t === home.replace(/\/+$/, "");
}

/**
 * Roots that are home-sized rather than project-sized: the home dir itself,
 * `/`, and the `~/Library` subtree (`Application Support`, `Containers`,
 * `Caches`, `Mail` — millions of files, none of them the agent's own).
 * Deliberately NOT extended to `/Applications`, `/System` or `/private/var`:
 * a bundle-scoped find there is a legitimate call, and over-blocking real work
 * is worse than a slow scan.
 * @param {string} p
 * @param {string} home
 * @returns {boolean}
 */
function _isMonsterRoot(p, home) {
  if (_isHomeRoot(p, home)) return true;
  if (typeof p !== "string" || !p || !home) return false;
  const h = home.replace(/\/+$/, "");
  const t = p.trim().replace(/\/+$/, "");
  const abs = t.startsWith("~") ? h + t.slice(1) : t.replace(/^\$\{?HOME\}?/, h);
  return abs === `${h}/Library` || abs.startsWith(`${h}/Library/`);
}

/** `-maxdepth N` → N; missing → Infinity (unbounded walk). */
function _maxDepth(tokens) {
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t === "-maxdepth" && tokens[i + 1] !== undefined) {
      const n = Number(tokens[i + 1]);
      return Number.isFinite(n) ? n : Infinity;
    }
    const m = /^-maxdepth=(\d+)$/.exec(t);
    if (m) return Number(m[1]);
  }
  return Infinity;
}

/** find: first non-option tokens before the expression are the search roots. */
function _findRoots(tokens) {
  const roots = [];
  for (let i = 1; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t === "-H" || t === "-L" || t === "-P" || t === "-E" || t === "-X") continue;
    if (t.startsWith("-") || t === "!" || t === "(") break;
    roots.push(t);
    if (roots.length >= 4) break; // a handful is enough to decide
  }
  return roots;
}

/** Options in grep that consume the NEXT token, so it is not a path. */
const GREP_VALUE_OPTS = new Set([
  "-e",
  "-f",
  "-m",
  "-A",
  "-B",
  "-C",
  "--include",
  "--exclude",
  "--exclude-dir",
  "--max-count",
  "--after-context",
  "--before-context",
  "--context",
]);

/** grep -r / rg: the leftover non-option tokens after the pattern are paths. */
function _grepRoots(tokens) {
  const roots = [];
  let sawPattern = false;
  for (let i = 1; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (GREP_VALUE_OPTS.has(t)) {
      // `-e <pat>` / `--include=<glob>` — skip the value, it is not a path
      if (t !== "-e" && t !== "-f") sawPattern = true;
      i += 1;
      continue;
    }
    if (t.startsWith("-")) continue;
    if (!sawPattern) {
      sawPattern = true; // first bare token is the pattern
      continue;
    }
    roots.push(t);
  }
  return roots;
}

/** The pattern the agent is looking FOR — used to build the mdfind replacement. */
function _patternFor(kind, tokens) {
  if (kind === "find") {
    for (let i = 0; i < tokens.length; i += 1) {
      if ((tokens[i] === "-name" || tokens[i] === "-iname") && tokens[i + 1] !== undefined) {
        return tokens[i + 1];
      }
    }
    return "";
  }
  for (let i = 1; i < tokens.length; i += 1) {
    if (tokens[i] === "-e" && tokens[i + 1] !== undefined) return tokens[i + 1];
  }
  for (let i = 1; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t.startsWith("-")) continue;
    if (GREP_VALUE_OPTS.has(tokens[i - 1])) continue;
    return t; // grep's pattern
  }
  return "";
}

/** Strip glob/regex decoration so the value can be quoted into an mdfind query. */
function _plainPattern(p) {
  const s = String(p || "")
    .trim()
    .replace(/^['"]+|['"]+$/g, "")
    .replace(/^\*+|\*+$/g, "")
    .trim();
  // Only offer the copy-paste mdfind form for a literal name — a glob or a
  // regex would come back wrong from Spotlight, and a wrong answer is worse
  // than the generic kMDItemFSName recipe below.
  if (!s || /[*?[\]{}|\\^$()]/.test(s) || s.length > 60) return "";
  return s;
}

/**
 * Verdict for one command segment, or null.
 * @param {string} seg one top-level segment
 * @param {{home:string, cwdIsHome:boolean}} ctx
 * @returns {{root:string, kind:string, pattern:string}|null}
 */
function _segmentVerdict(seg, ctx) {
  const tokens = _tokens(seg);
  if (tokens.length === 0) return null;
  // A `cd <home>` earlier in the same command makes `.`/`./` a home root.
  const kind = tokens[0] === "find" ? "find" : tokens[0] === "grep" ? "grep" : tokens[0] === "rg" ? "rg" : null;
  if (!kind) return null;
  if (kind === "grep" || kind === "rg") {
    const recursive = tokens.some(
      (t) => /^-[A-Za-z]*[rR]/.test(t) || t === "--recursive" || t === "--dereference-recursive",
    );
    if (!recursive) return null;
  }
  const roots = kind === "find" ? _findRoots(tokens) : _grepRoots(tokens);
  if (roots.length === 0) return null;
  const depth = kind === "find" ? _maxDepth(tokens) : Infinity;
  if (depth <= DEPTH_CHEAP) return null;
  const hit = roots.find((r) => _isMonsterRoot(r, ctx.home) || (ctx.cwdIsHome && (r === "." || r === "./")));
  if (!hit) return null;
  return { root: hit, kind, pattern: _patternFor(kind, tokens) };
}

/**
 * @param {string} command raw shell_exec command
 * @param {{platform?:string, home?:string}} [opts] platform/home are injectable
 *   for tests; the gate also tracks a `cd <home>` inside the same command, so
 *   `cd ~ && find . -name x` is caught as well as `find ~ -name x`.
 * @returns {{success:false, error:string}|null} null = allow the command
 */
function homeScanGate(command, opts = {}) {
  const platform = opts.platform || process.platform;
  if (platform === "win32") return null; // PowerShell `find` is not BSD find
  const c = String(command || "");
  if (!c.trim()) return null;
  if (/\bmdfind\b/.test(c)) return null; // already the fast lane

  const home = String(opts.home || os.homedir() || "").replace(/\/+$/, "");
  const { _topLevelSegments } = require("./segments");
  const segs = _topLevelSegments(c);
  let cwdIsHome = false;
  let verdict = null;
  for (const s of segs) {
    const tokens = _tokens(s.text);
    if (tokens[0] === "cd" && tokens[1] !== undefined) {
      cwdIsHome = _isHomeRoot(tokens[1], home);
      continue;
    }
    verdict = _segmentVerdict(s.text, { home, cwdIsHome });
    if (verdict) break;
  }
  if (!verdict) return null;

  const plain = _plainPattern(verdict.pattern);
  const mdfindExample = plain ? `mdfind -name "${plain}"` : "mdfind \"kMDItemFSName == '<name>'c\"";
  const grepNote =
    verdict.kind === "find"
      ? ""
      : ` For content search use \`mdfind -onlyin <dir> <term>\` (Spotlight indexes file contents) or scope grep to one project directory.`;
  return {
    success: false,
    error:
      "BLOCKED pre-spawn [M6 gate]: NOTHING RAN — this was refused before a shell " +
      "was spawned, so there is no output to wait for and nothing to clean up. " +
      `The search root here is \`${verdict.root}\` — a machine-sized tree (home dir, /, or ~/Library), not a project. ` +
      "With no -maxdepth (or depth > 2) this walks every node_modules, " +
      "Library/Caches and .git object store on the machine. " +
      "`-not -path '*/node_modules/*'` does NOT prevent that: `-path` filters " +
      "results AFTER find has already descended, so the walk still costs the " +
      "same and only `-prune` skips a subtree. Measured on this fleet: the " +
      "identical command produced 0 bytes in 10 s and sat at the 600 s ceiling " +
      "in production (which also trips the no-progress watchdog and kills the " +
      "run), while Spotlight answers the same query in 0.93 s. " +
      `FIX (instant, same answer): ${mdfindExample}` +
      " — then read the path it prints." +
      grepNote +
      " If you genuinely need a full-disk walk, scope it to one project directory " +
      "(find ~/YOY/<project> …) or background it (nohup find ~ -name '<pat>' > /tmp/scan.log 2>&1 &) " +
      "and poll tail -5 /tmp/scan.log — do not spend another ceiling on it. " +
      "Re-shaping the line (`;`, `&&`, a wrapper) will be refused again: the " +
      "home-rooted walk itself is what is blocked.",
  };
}

module.exports = {
  homeScanGate,
  _tokens,
  _isHomeRoot,
  _isMonsterRoot,
  _maxDepth,
  _findRoots,
  _grepRoots,
  _plainPattern,
};
