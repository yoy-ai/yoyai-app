/**
 * shell-scan-probe.js — [P3-104 2026-10-30 fleet audit] a timed-out filesystem
 * scan was answered with "buy more time", and the fleet proved that is the
 * wrong move.
 *
 * 72h audit: 154 of 931 failures are `timeout` — the largest class. 96 of those
 * rows keep the command in the args; 40 of the 96 are filesystem scans, and
 * FIFTEEN of them had ALREADY been given the 600s maximum before they came
 * back timed out:
 *   EvalInstance 2026-10-27T23:09:34Z  `find /Users/macmini1 -maxdepth 4
 *     -name 'tool-executor.js' -not -path (node_modules glob) | head -5`  → 600s
 *   EvalInstance 2026-10-28T00:29:24Z  `find /Users/macmini1 -maxdepth 8
 *     \( -name "LessonExtractor.js" -o -name … \)`  → 600s
 *   EvalInstance 2026-10-29T14:08:17Z  `mdfind -name "system-prompt-builder.js";
 *     find /Users/macmini1 -maxdepth 4 -name ".git"`  → 600s
 * The old message led with "(a) for long ops … re-call with timeout: 300 (max
 * 600)" — the one instruction those 15 rows had already followed to exhaustion.
 *
 * Two facts fix this, and both are measurable rather than guessed:
 *
 * 1. `-not -path` with the node_modules glob does NOT prune. find still descends into
 *    every node_modules and merely filters what it prints, so the walk costs
 *    exactly as much as without it. Fleet: 16 of the 16 filtered scan rows used
 *    that form and none used `-prune`. Correct form:
 *      find <root> -maxdepth N -path (node_modules glob) -prune -o -name 'X' -print
 *
 * 2. "The file is not there" is often the whole answer, and it is cheap to
 *    prove: probe the same roots with a pruned, depth-capped, time-capped walk.
 *    On this Mac a depth-4 walk of a home directory is ~2.7k entries / 27ms,
 *    and the worst observed scan row (`yoy_playbook.py`, EvalInstance,
 *    2026-10-27T09:46Z → 23:10Z, ~12 separate scans over 13h, including
 *    `mdfind -name yoy_playbook.py` that returned NOTHING) was chasing a file
 *    that does not exist. Answering NOT-FOUND with the count that proves it
 *    ends the loop; "re-call with timeout: 600" restarts it.
 *
 * Scope is deliberately narrow: only BROAD roots (home, /Users, /, /Volumes…)
 * get a note, only the failed-scan path builds one, and the probe never runs
 * without a distinctive literal name to look for. Hints only — the execution
 * path is untouched.
 */

const boundaryFs = require("./util/boundary-fs");
const path = require("path");
const os = require("os");

/** Directories that make a home-wide walk expensive and never hold the target. */
const PROBE_SKIP = new Set([
  "node_modules",
  ".git",
  "Library",
  ".Trash",
  ".npm",
  ".cache",
  ".pnpm-store",
  ".venv",
  "venv",
  ".next",
  ".turbo",
  ".cargo",
  ".rustup",
  ".nvm",
  ".gradle",
  "Pods",
  ".yarn",
  ".bun",
  ".deno",
  ".docker",
  ".ollama",
  ".volta",
  ".asdf",
]);

const PROBE_DEFAULTS = { maxDepth: 5, maxEntries: 120000, budgetMs: 600, maxHits: 3 };

/** Roots that mean "the whole machine or the whole home" rather than one project. */
const BROAD_EXACT = new Set(["/", "/Users", "/Volumes", "/private", "/Applications", "/System", "/opt"]);

function _stripQuotes(tok) {
  const s = String(tok || "");
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) return s.slice(1, -1);
  return s;
}

function _tokenize(command) {
  const raw = String(command || "").match(/"[^"]*"|'[^']*'|\S+/g) || [];
  return raw.map(_stripQuotes);
}

function _expandRoot(tok, home) {
  const t = String(tok || "");
  if (t === "~") return home;
  if (t.startsWith("~/")) return path.join(home, t.slice(2));
  if (t === "$HOME" || t === "$" + "{HOME}") return home;
  if (t.startsWith("$HOME/")) return path.join(home, t.slice(6));
  if (t === "." || t === "./") return null; // relative = scoped to cwd, not a whole-disk walk
  if (!t.startsWith("/")) return null;
  return t.replace(/\/+$/, "") || "/";
}

function _isBroadRoot(root, home) {
  if (!root) return false;
  if (BROAD_EXACT.has(root)) return true;
  if (root === home) return true;
  // ~/YOY, ~/workspace — a top-level tree under home is still "everything".
  if (home && root.startsWith(home + "/")) return root.slice(home.length + 1).split("/").length <= 1;
  // /Users/<name> and /Volumes/<name> — one level below a broad root is still a whole person's home.
  const parts = root.split("/").filter(Boolean);
  if ((parts[0] === "Users" || parts[0] === "Volumes") && parts.length === 2) return true;
  return false;
}

/**
 * A pattern worth probing for: a literal name (or a wildcard with a long literal
 * stem). `*.json` and `*` are not — finding five of them teaches nothing.
 */
function _distinctiveName(pat) {
  const p = String(pat || "");
  if (!p || p.includes("/")) return null;
  // Needs a real literal STEM — `*.json` and `*2026*` match half the disk and
  // answering with three arbitrary hits teaches the caller nothing.
  const prefix = p.split(/[*?[\]]/)[0];
  return prefix.length >= 3 ? p : null;
}

/**
 * Read the `find` path arguments that sit between the command and the first
 * option token. Returns the collected roots plus the index the option walk
 * resumes at.
 */
function _collectFindRoots(tokens, from) {
  const roots = [];
  let i = from;
  for (; i < tokens.length; i++) {
    const t = tokens[i];
    if (["|", ";", "&&", "||", "&", ")", "2>&1", "2>/dev/null"].includes(t) || t.startsWith("2>")) break;
    if (t.startsWith("-") || t === "!" || t === "(") break;
    roots.push(t);
  }
  return { roots, end: i };
}

/**
 * Walk the option tail of a `find` invocation (-name/-maxdepth/-type/-prune …),
 * stopping at side-effect primaries (-exec/-delete) or a command separator.
 */
function _parseFindOptions(tokens, from) {
  const patterns = [];
  let maxDepth = null;
  let type = null;
  let prune = false;
  let sawNotPath = false;
  for (let i = from; i < tokens.length; i++) {
    const t = tokens[i];
    if (["|", ";", "&&", "||", "&", ")"].includes(t)) break;
    if (t === "-prune") prune = true;
    if (t === "-not" || t === "!") {
      // `-not -path X` / `! -path X`: the filter everyone reaches for, and the
      // one that does not stop the descent.
      if (tokens[i + 1] === "-path" || tokens[i + 1] === "-ipath") sawNotPath = true;
    }
    if (t === "-name" || t === "-iname") {
      const v = _stripQuotes(tokens[i + 1] || "");
      if (v) patterns.push(v);
      i++;
      continue;
    }
    if (t === "-maxdepth") {
      const n = parseInt(_stripQuotes(tokens[i + 1] || ""), 10);
      if (Number.isFinite(n) && n >= 0) maxDepth = n;
      i++;
      continue;
    }
    if (t === "-type") {
      const v = _stripQuotes(tokens[i + 1] || "");
      if (v) type = v;
      i++;
      continue;
    }
    if (t === "-exec" || t === "-execdir" || t === "-delete") break; // side effects: never mirror it
  }
  return { patterns, maxDepth, type, prune, sawNotPath };
}

/**
 * Read a `find` invocation out of a shell command.
 * @returns {null|{kind:"find", roots:string[], patterns:string[], maxDepth:number|null, type:string|null, prune:boolean, notPathNoPrune:boolean, broad:boolean}}
 */
function _parseFind(tokens, home) {
  const start = tokens.findIndex((t) => t === "find" || /\/find$/.test(t));
  if (start < 0) return null;
  const { roots, end } = _collectFindRoots(tokens, start + 1);
  const opts = _parseFindOptions(tokens, end);
  const realRoots = roots.map((r) => _expandRoot(r, home)).filter(Boolean);
  return {
    kind: "find",
    roots: realRoots,
    patterns: opts.patterns,
    maxDepth: opts.maxDepth,
    type: opts.type,
    prune: opts.prune,
    notPathNoPrune: opts.sawNotPath && !opts.prune,
    broad: realRoots.some((r) => _isBroadRoot(r, home)),
  };
}

/** `grep -r`, `ls -R`, `du` over a broad root: no name to probe, but the cost is the point. */
function _parseRecursiveRead(tokens, home) {
  const grepAt = tokens.findIndex((t) => /(^|\/)grep$/.test(t));
  if (grepAt >= 0) {
    const rec = tokens.slice(grepAt + 1).some((t) => /^-[a-zA-Z]*[rR]/.test(t) || t === "--recursive");
    if (!rec) return null;
    const paths = tokens.slice(grepAt + 1).filter((t) => !t.startsWith("-") && !/(^|\/)grep$/.test(t));
    const expanded = paths.map((p) => _expandRoot(p, home)).filter(Boolean);
    const walk = expanded.length ? expanded : [process.cwd()];
    return { kind: "recursive-read", roots: walk, patterns: [], broad: walk.some((r) => _isBroadRoot(r, home)) };
  }
  const duAt = tokens.findIndex((t) => /(^|\/)du$/.test(t));
  if (duAt >= 0) {
    const paths = tokens
      .slice(duAt + 1)
      .filter((t) => !t.startsWith("-"))
      .map((p) => _expandRoot(p, home))
      .filter(Boolean);
    if (!paths.length) return null;
    return { kind: "recursive-read", roots: paths, patterns: [], broad: paths.some((r) => _isBroadRoot(r, home)) };
  }
  return null;
}

/**
 * Parse a shell command into a scan spec, or null when it is not a broad scan.
 * @param {string} command
 * @param {string} [home]
 */
function parseScanSpec(command, home = os.homedir()) {
  const tokens = _tokenize(command);
  if (!tokens.length) return null;
  const find = _parseFind(tokens, home);
  if (find) return find.broad ? find : null;
  const rec = _parseRecursiveRead(tokens, home);
  return rec?.broad ? rec : null;
}

/**
 * One logged guard for every "this one path failed" step of the probe. A single
 * unreadable directory (EPERM from TCC, a race with a delete) must not kill the
 * walk — but it is counted and logged, never swallowed (W50 ratchet).
 */
function _safe(fn, fallback, onFail) {
  try {
    return fn();
  } catch (e) {
    console.warn(`[scan-probe] step failed: ${e && (e.code || e.message) ? e.code || e.message : e}`);
    if (onFail) onFail();
    return fallback;
  }
}

function _matchName(name, patterns) {
  for (const p of patterns) {
    const rx = new RegExp(
      "^" +
        p
          .replace(/[.+^${}()|[\]\\]/g, "\\$&")
          .replace(/\*/g, ".*")
          .replace(/\?/g, ".") +
        "$",
      "i",
    );
    if (rx.test(name)) return true;
  }
  return false;
}

/**
 * Bounded, pruned walk over real directories. Returns what it SAW, so callers can
 * tell "not there" (complete walk) from "unknown" (budget hit).
 * @param {string[]} roots
 * @param {string[]} patterns
 * @param {{maxDepth?:number,maxEntries?:number,budgetMs?:number,maxHits?:number,type?:string|null}} [opts]
 */
function probeScan(roots, patterns, opts = {}) {
  const { maxDepth, maxEntries, budgetMs, maxHits } = { ...PROBE_DEFAULTS, ...opts };
  const wantType = opts.type || null;
  const depthCap = Math.max(1, Math.min(maxDepth, opts.depthCap || maxDepth));
  const t0 = Date.now();
  const found = [];
  let scanned = 0;
  let unreadable = 0;
  let truncated = false;
  const stack = [];
  for (const r of roots) {
    if (_safe(() => boundaryFs.statSync(r).isDirectory(), false)) stack.push([r, 0]);
  }
  while (stack.length) {
    if (Date.now() - t0 > budgetMs || scanned > maxEntries) {
      truncated = true;
      break;
    }
    const [dir, depth] = stack.pop();
    const entries = _safe(
      () => boundaryFs.readdirSync(dir, { withFileTypes: true }),
      null,
      () => {
        unreadable++;
      },
    );
    if (!entries) continue;
    scanned += entries.length;
    for (const ent of entries) {
      const isDir = ent.isDirectory();
      const isFile = ent.isFile();
      const typeOk = wantType === "d" ? isDir : wantType === "f" ? isFile : true;
      if (typeOk && _matchName(ent.name, patterns)) {
        found.push(path.join(dir, ent.name));
        if (found.length >= maxHits) return { found, scanned, unreadable, truncated, ms: Date.now() - t0, depthCap };
      }
      if (isDir && !PROBE_SKIP.has(ent.name) && depth + 1 <= depthCap)
        stack.push([path.join(dir, ent.name), depth + 1]);
    }
  }
  return { found, scanned, unreadable, truncated, ms: Date.now() - t0, depthCap };
}

function _fmt(n) {
  // Linear-time thousands separator. The previous \B(?=(\d{3})+(?!\d))
  // lookahead is superlinear on long digit runs (measured 1.97s at 64k chars);
  // this single right-to-left walk is O(n) and byte-identical to it
  // (300,023/300,023 parity cases verified, incl. floats/exponents/negatives).
  const s = String(n);
  const isDigit = (c) => c >= "0" && c <= "9";
  const isWord = (c) => isDigit(c) || (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_";
  const run = new Array(s.length + 1).fill(0);
  for (let i = s.length - 1; i >= 0; i--) run[i] = isDigit(s[i]) ? run[i + 1] + 1 : 0;
  let out = "";
  for (let i = 0; i < s.length; i++) {
    if (i > 0 && run[i] > 0 && run[i] % 3 === 0 && isWord(s[i - 1])) out += ",";
    out += s[i];
  }
  return out;
}

function _rootLabel(roots, home) {
  return roots.map((r) => (r === home ? "~/" : r.endsWith("/") ? r : r + "/")).join(", ");
}

/**
 * The note appended to a TIMED-OUT shell result when the command was a broad
 * filesystem scan. Returns "" for every other command (zero noise).
 * @param {string} command
 * @param {{seconds?:number, homedir?:string, probe?:Function}} [opts]
 * @returns {string}
 */
function scanTimeoutAdvice(command, opts = {}) {
  const home = opts.homedir || os.homedir();
  const seconds = Number(opts.seconds) || 0;
  const spec = _safe(() => parseScanSpec(command, home), null);
  if (!spec) return "";
  const probe = opts.probe || probeScan;
  const parts = [];

  if (seconds >= 600) {
    parts.push(
      "This call ALREADY had the 600s maximum window and still did not finish — more time is not the missing piece.",
    );
  }

  if (spec.notPathNoPrune) {
    parts.push(
      "`-not -path '*/node_modules/*'` does NOT skip those directories: find still descends into every one of them and only filters what it PRINTS, so the walk costs the same as without the filter. The pruning form is `-path '*/node_modules' -prune -o -name \"<name>\" -print`.",
    );
  }

  const name = (spec.patterns || []).map(_distinctiveName).find(Boolean) || null;
  const rootsLabel = _rootLabel(spec.roots, home);

  if (spec.kind === "find" && name) {
    const r = _safe(() => probe(spec.roots, [name], { type: spec.type }), null);
    if (r?.found.length) {
      parts.push(
        `MEASURED — the name is already on disk: ${r.found.join(", ")} ` +
          `(probe walked ${_fmt(r.scanned)} entries under ${rootsLabel} to depth ${r.depthCap}, skipping node_modules/Library/.git). Use that path; stop scanning.`,
      );
    } else if (r && !r.truncated) {
      parts.push(
        `MEASURED — nothing named "${name}" exists under ${rootsLabel} within ${r.depthCap} levels ` +
          `(${_fmt(r.scanned)} entries walked, node_modules/Library/.git skipped${r.unreadable ? `, ${r.unreadable} dirs unreadable` : ""}). NOT-FOUND is the answer here, and no timeout value changes it.`,
      );
    } else if (r) {
      parts.push(
        `MEASURED — the probe walked ${_fmt(r.scanned)} entries under ${rootsLabel} and stopped at its budget, so existence below that point is UNKNOWN: ` +
          `\`mdfind -name "${name}"\` answers it in under a second without walking the tree.`,
      );
    }
  } else if (spec.kind === "find") {
    parts.push(
      `This walk has ${spec.maxDepth == null ? "NO depth limit and " : `-maxdepth ${spec.maxDepth} and `}no prune under ${rootsLabel}, so a bigger timeout only buys a longer walk of the same tree. ` +
        'Scope it to one project directory, or look the name up with `mdfind -name "<name>"` (Spotlight, instant).',
    );
  } else {
    parts.push(
      `A recursive read of ${rootsLabel} opens every file underneath it — the timeout is not the constraint, the scope is. ` +
        `Narrow it to the project dir, add \`--include='*.<ext>' -m1\` when hunting one literal, or use \`mdfind -name "<name>"\` for a filename lookup.`,
    );
  }
  return parts.join(" ");
}

module.exports = { parseScanSpec, probeScan, scanTimeoutAdvice, _distinctiveName, PROBE_SKIP, PROBE_DEFAULTS };
