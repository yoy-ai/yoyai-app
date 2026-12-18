/**
 * path-suggest.js — [P3-15 2026-10-27 fleet audit] make a path miss recoverable.
 *
 * 14h audit: 23× "missing-file" across 5 agents — the second-biggest class after
 * timeouts. P2-21 already fixed this for read_file (GraceRoy read
 * sites/example.com.json; the real file was www.example.com.json),
 * but list_directory and edit_file still returned a bare ENOENT, so the agent's
 * only move was to guess a second spelling.
 *
 * Two shapes of miss, two answers:
 *   parent exists  → near-match candidates in that directory ("did you mean")
 *   parent missing → the nearest existing ancestor plus what it actually holds,
 *                    because the agent is usually one level off, not lost
 *
 * Never throws, never returns a partial sentence: "" means "nothing useful to add".
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

// Minimum stem length for prefix/substring matching (see _nearMatches).
const MIN = 3;

// ───────────────────────────────────────────────────────────────────────────
// [P3-64 2026-10-29] "today daily log" is a virtual name, not a path.
//
// Fleet evidence (3 agents / 3 days / 8 rows, still recurring at 2026-10-28
// 21:38Z): Brian `read_file('today daily log')` then 6s later
// `read_file('2026-10-28 daily log')`, HugoDay and GraceRoy the same phrase.
// The real file always existed — `~/YOY/<Agent>/profile/memories/daily/
// 2026-10-28.md` — but the miss answered with "<cwd> contains: LICENSE,
// README.md, artifacts, biome.json, …", 40 unrelated names that never include
// a daily log, so the agent had nothing to correct itself with and re-asked
// with the date spelled out. Naming the real directory ends the loop in one turn.
const DAILY_ALIAS = /daily[\s_.-]*log/i;

// Real spelling of the OS temp root (/var -> /private/var on macOS). It is
// shared by every process on the box, so nothing directly under it is an
// agent home. [P3-64 2026-11-20] The sibling walk stops at this boundary:
// without it, a no-profile miss walked up to the temp root and claimed other
// processes' scratch dirs (other suites' fixtures) as "agent profiles".
const TMP_ROOT = fs.realpathSync(os.tmpdir());

/** True when dir IS the shared temp root — the walk must not enumerate it. */
function _isTmpRoot(dir) {
  try {
    return fs.realpathSync(dir) === TMP_ROOT;
  } catch (_) {
    return dir === TMP_ROOT; /* missing/unreadable: compare the raw spelling */
  }
}

function _isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch (_) {
    /* best-effort: unreadable or missing is the same answer here */
    return false;
  }
}

function _isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch (_) {
    /* best-effort: unreadable or missing is the same answer here */
    return false;
  }
}

function _readDirNames(p) {
  try {
    return fs.readdirSync(p);
  } catch (_) {
    /* best-effort: an unreadable directory simply has no suggestions */
    return [];
  }
}

/**
 * The fleet keeps per-agent memory at `<agentHome>/profile/memories/daily`.
 * Resolution order:
 *   1. the instance's own data root (YOY_DATA_DIR / YOY_DATA_ROOT — set by
 *      main.js from the per-agent build config, e.g. ~/YOY/Brian). This is the
 *      only source that is RIGHT when several agents share a box (this MacBook
 *      has 8 profiles under ~/YOY, including benchmarks and old copies).
 *   2. otherwise walk up from the missing path's directory looking for
 *      `profile/memories/daily` — the agent's cwd is usually a sibling
 *      (…/source, …/deploy-main), never the agent home itself.
 * @param {string} startDir directory the missing path was resolved against
 * @returns {string[]} existing daily-log directories
 */
function _agentDailyDirs(startDir) {
  const envRoot = process.env.YOY_DATA_DIR || process.env.YOY_DATA_ROOT;
  if (envRoot) {
    const own = path.join(String(envRoot).replace(/^~(?=\/)/, os.homedir()), "profile", "memories", "daily");
    if (_isDir(own)) return [own];
  }
  const found = [];
  let dir = startDir;
  for (let i = 0; i < 4; i++) {
    // The shared temp root holds other processes' scratch dirs, not sibling
    // agent homes — stop before claiming them (see TMP_ROOT above).
    if (_isTmpRoot(dir)) break;
    const direct = path.join(dir, "profile", "memories", "daily");
    if (_isDir(direct)) found.push(direct);
    if (!found.length) {
      const kids = _readDirNames(dir)
        .filter((n) => !n.startsWith("."))
        .slice(0, 24);
      for (const k of kids) {
        const p = path.join(dir, k, "profile", "memories", "daily");
        if (_isDir(p)) found.push(p);
      }
    }
    if (found.length) break;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return found;
}

/** Newest dated log (YYYY-MM-DD.md) in a daily dir, or "" — used to pick the
 *  live agent when a box holds several profiles. */
function _newestDated(dir) {
  const dated = _readDirNames(dir)
    .filter((n) => /^\d{4}-\d{2}-\d{2}\.md$/.test(n))
    .sort();
  return dated.length ? dated[dated.length - 1] : "";
}

function _todayLocal() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * @param {string} abs absolute path that is missing
 * @returns {string} "" when the name is not a daily-log alias or no real
 *   daily-log directory exists (then the caller's generic advice still applies)
 */
function _dailyLogAliasHint(abs) {
  const base = path.basename(abs);
  if (!DAILY_ALIAS.test(base)) return "";
  const candidates = _agentDailyDirs(path.dirname(abs));
  if (!candidates.length) return "";
  // Several profiles on one box (a laptop running Brian + David + benchmarks):
  // the live agent is the one still writing — pick the newest dated log.
  const ranked = candidates
    .map((d) => ({ d, newest: _newestDated(d) }))
    .sort((a, b) => (b.newest || "").localeCompare(a.newest || "") || a.d.localeCompare(b.d));
  const dir = ranked[0].d;
  const today = _todayLocal();
  const todayPath = path.join(dir, today + ".md");
  const newestName = ranked[0].newest;
  const newest = newestName ? path.join(dir, newestName) : null;
  const where =
    ranked.length > 1 ? ` (${ranked.length} agent profiles on this box — this is the most recently written one)` : "";
  const head = `[\`${base}\` is not a file — daily memory logs are one file per day at ${dir}/YYYY-MM-DD.md${where}.`;
  // A date the agent spelled out beats "today": Brian asked for
  // '2026-10-28 daily log' straight after 'today daily log' failed.
  const asked = /(\d{4}-\d{2}-\d{2})/.exec(base);
  if (asked) {
    const askedPath = path.join(dir, asked[1] + ".md");
    if (_isFile(askedPath)) return `${head} The log for ${asked[1]} is ${askedPath} — read that.]`;
  }
  if (_isFile(todayPath)) {
    return `${head} Today (${today}) is ${todayPath} — read that.]`;
  }
  if (newest) {
    return `${head} Today (${today}) is not written yet; the newest is ${newest}. Read that, or create ${todayPath} with save_file.]`;
  }
  return `${head} Today (${today}) is not written yet and the folder holds no dated log yet — create ${todayPath} with save_file.]`;
}

/**
 * [P3-93 2026-10-30 fleet audit] Resolve the daily-log virtual name, don't describe it.
 *
 * P3-64 added the paragraph above to the ENOENT message and the call did not
 * stop — the 14h window of 2026-10-30 still holds the same byte-identical miss
 * WITH the advice already attached (Brian 08:39:33Z + 10:16:34Z, HugoDay
 * 12:21:03Z / 13:54:46Z / 15:34:50Z). Naming the file in the error still costs
 * the agent a whole extra round-trip, and a model on a fresh turn re-invents the
 * same phrase anyway. The runtime is the only party that knows this layout, so
 * it should answer the question instead of pointing at it.
 *
 * Deliberate limits:
 *   - disk truth first: an existing file of that name is never re-interpreted
 *   - a spelled-out date that has no file stays a miss (never serve another
 *     day's content as if it were the asked day) — but the miss names the real
 *     directory and the logs that DO exist, instead of dumping the cwd
 *   - "today" with no file yet serves the newest log but says so in the note
 * @param {string} target path the caller tried to read
 * @param {{dataDir?:string}} [opts] the instance's own data root (authoritative
 *   on a box that holds several agent profiles — this MacBook has 8)
 * @returns {{path:string|null,note:string}|null} `path:null` = the alias was
 *   recognised but has nothing to serve (caller keeps failing, with this note);
 *   `null` = not an alias at all / no daily directory to speak of
 */
function resolveDailyLogAlias(target, opts = {}) {
  if (!target || typeof target !== "string") return null;
  const abs = path.resolve(target);
  const base = path.basename(abs);
  if (!DAILY_ALIAS.test(base)) return null;
  // A real file with that name is the answer; never alias over disk truth.
  try {
    if (fs.existsSync(abs)) return null;
  } catch (_) {
    /* optional: an unreadable path is treated as missing, same as the caller */
  }
  const ownDaily = opts.dataDir ? path.join(String(opts.dataDir), "profile", "memories", "daily") : "";
  // [P3-93] When the instance tells us its own data root, that root is the ONLY
  // place this alias may look. The sibling scan below is a last resort for
  // callers that cannot say who they are (plain functions, tests), and on a box
  // with several agent profiles it will happily return ANOTHER agent's log — the
  // exact multi-profile hazard P3-64 documented. Caught by the minis: with a
  // dataDir set but no daily dir, the scan served GraceRoy's log on mini1.
  let candidates;
  if (ownDaily) candidates = _isDir(ownDaily) ? [ownDaily] : [];
  else candidates = _agentDailyDirs(path.dirname(abs));
  if (!candidates.length) return null;
  const ranked = candidates
    .map((d) => ({ d, newest: _newestDated(d) }))
    .sort((a, b) => (b.newest || "").localeCompare(a.newest || "") || a.d.localeCompare(b.d));
  const dir = ranked[0].d;
  const label = `\`${base}\` is a virtual name, not a path`;
  const asked = /(\d{4}-\d{2}-\d{2})/.exec(base);
  // A date the agent spelled out beats "today" — but only if that day exists.
  if (asked) {
    const askedPath = path.join(dir, asked[1] + ".md");
    if (_isFile(askedPath)) {
      return {
        path: askedPath,
        note: `${label} — daily memory is one file per day, so read_file resolved it to the log for ${asked[1]}: ${askedPath}`,
      };
    }
    // Never substitute another day's log for a day the agent asked for by name —
    // but do not answer with 40 cwd filenames either: name the real directory
    // and the logs that actually exist there.
    const avail = _readDirNames(dir)
      .filter((n) => /^\d{4}-\d{2}-\d{2}\.md$/.test(n))
      .sort()
      .slice(-5);
    return {
      path: null,
      note:
        `${label} — daily memory is one file per day, and there is no log for ${asked[1]}. ` +
        (avail.length
          ? `Logs that DO exist in ${dir}: ${avail.join(", ")}. Read one of those`
          : `No dated logs exist in ${dir} yet`) +
        `, or create ${askedPath} with save_file.`,
    };
  }
  const today = _todayLocal();
  const todayPath = path.join(dir, today + ".md");
  if (_isFile(todayPath)) {
    return {
      path: todayPath,
      note: `${label} — daily memory is one file per day, so read_file resolved it to today's log (${today}): ${todayPath}`,
    };
  }
  const newestName = ranked[0].newest;
  if (!newestName) return null;
  const newestPath = path.join(dir, newestName);
  return {
    path: newestPath,
    note:
      `${label} — ⚠️ today's log (${todayPath}) does not exist yet, so this is the NEWEST log on disk: ${newestPath}. ` +
      `Its content is ${newestName.replace(/\.md$/, "")}, NOT today's — if you meant to write today's entry, create ${todayPath} with save_file.`,
  };
}

function _stem(name) {
  const s = String(name || "");
  // [P3-23] A leading dot is not an extension separator: ".env" keeps the stem
  // ".env" (it used to reduce to "", which made every dotfile unmatchable and
  // every comparison against it a false positive).
  if (/^\.[^.]*$/.test(s)) return s.toLowerCase();
  return s.replace(/\.[^.]+$/, "").toLowerCase();
}

function _nearMatches(dir, base) {
  const stem = _stem(base);
  if (!stem) return [];
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (_) {
    return [];
  }
  // [P3-23 2026-10-27] `.DS_Store` has an empty stem (`_stem` strips ".DS_Store"
  // down to ""), and "".startsWith(anything) is false while
  // anything.startsWith("") is TRUE — so every miss in a directory that holds a
  // dotfile was scored 2 and suggested the dotfiles FIRST (they sort ahead of
  // the real match), hiding the file the agent actually meant. Hidden names are
  // never what a normal guess meant, so drop them unless the miss is itself hidden.
  const wantHidden = String(base).startsWith(".");
  return names
    .filter((f) => f !== base && f.toLowerCase() !== String(base).toLowerCase())
    .filter((f) => wantHidden || !f.startsWith("."))
    .map((f) => {
      const fstem = _stem(f);
      let score = 0;
      // A stem shorter than MIN cannot carry a prefix/substring relation: one
      // shared letter is coincidence, not a near-match.
      if (!fstem || fstem.length < MIN || stem.length < MIN) {
        if (fstem && fstem === stem) score = 3; // same short stem, different extension
        return { f, score };
      }
      if (fstem === stem)
        score = 3; // same stem, different extension
      else if (fstem.startsWith(stem) || stem.startsWith(fstem))
        score = 2; // prefix family
      else if (fstem.includes(stem) || stem.includes(fstem))
        score = 1; // substring
      else if (_commonPrefix(fstem, stem) >= 12) score = 1; // same family, one field differs
      return { f, score };
    })
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score || a.f.localeCompare(b.f))
    .map((c) => c.f);
}

/**
 * [P3-23] "Screenshot 2026-10-27 at 2.38.35 PM" vs "… at 2.39.16 PM": neither is a
 * prefix of the other, yet they are obviously the same family — only the clock
 * differs. A long shared head is the signature of a re-generated artifact
 * (screenshot, export, dump), which is exactly the file the agent wants.
 */
function _commonPrefix(a, b) {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  return i;
}

function _nearestExistingAncestor(target) {
  let dir = path.dirname(target);
  for (let i = 0; i < 8; i++) {
    try {
      if (fs.existsSync(dir)) return dir;
    } catch (_) {
      /* best-effort: a missing/unreadable ancestor is expected — keep walking */
    }
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

/**
 * @param {string} target absolute path that is missing
 * @param {{max?:number,listLimit?:number}} [opts]
 * @returns {string} "" or " [ …actionable text… ]"
 */
function suggestForMissingPath(target, opts = {}) {
  if (!target || typeof target !== "string") return "";
  // A path with no alphanumerics at all is not a filename an agent got wrong —
  // it is junk, and dumping the cwd for it is pure noise.
  if (!/[A-Za-z0-9]/.test(target)) return "";
  const max = opts.max || 3;
  const listLimit = opts.listLimit || 12;
  const abs = path.resolve(target);
  try {
    if (fs.existsSync(abs)) return "";
  } catch (_) {
    // optional: an unreadable path behaves exactly like a missing one
    return "";
  }

  const dir = path.dirname(abs);
  const base = path.basename(abs);

  // [P3-64] A virtual name ("today daily log") is never fixed by listing the
  // cwd — answer with the real daily-log directory instead.
  const alias = _dailyLogAliasHint(abs);
  if (alias) return " " + alias;

  // Case 1: the directory is there — the name is wrong.
  try {
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
      const cands = _nearMatches(dir, base).slice(0, max);
      if (cands.length) {
        return ` [No such file — did you mean: ${cands.join(", ")}? List the directory first: ${dir}]`;
      }
      // Nothing close: name the real siblings so the next guess is informed.
      let names = [];
      const keepHidden = base.startsWith(".");
      try {
        names = fs
          .readdirSync(dir)
          .filter((n) => keepHidden || !n.startsWith("."))
          .slice(0, listLimit);
      } catch (_) {
        /* best-effort: unreadable directory → no sibling list */
        names = [];
      }
      if (!names.length) {
        // [P3-23] The directory exists and holds nothing but hidden files: the
        // file was never created here. Saying "use one of those names" about an
        // empty list is what kept GraceRoy re-guessing screenshot paths (5×/2h).
        return (
          ` [No such file. ${dir} exists but is empty (hidden files ignored) — ` +
          "the file is not there. Create it at this path, or write it somewhere real first.]"
        );
      }
      return (
        ` [No such file. ${dir} contains: ${names.join(", ")}` +
        `${names.length >= listLimit ? ", …" : ""}. Use one of those names or create the file.]`
      );
    }
  } catch (_) {
    /* expected: stat/readdir raced with a delete → fall through to ancestor advice */
  }

  // Case 2: the directory itself is missing — the agent is one level off.
  const ancestor = _nearestExistingAncestor(abs);
  if (ancestor) {
    let entries = [];
    try {
      entries = fs
        .readdirSync(ancestor, { withFileTypes: true })
        .filter((e) => !e.name.startsWith("."))
        .slice(0, listLimit)
        .map((e) => e.name + (e.isDirectory() ? "/" : ""));
    } catch (_) {
      /* best-effort: unreadable ancestor → advice without a listing */
      entries = [];
    }
    return (
      ` [Directory ${dir} does not exist. Nearest existing parent is ${ancestor}` +
      `${entries.length ? " which contains: " + entries.join(", ") : ""}` +
      `${entries.length >= listLimit ? ", …" : ""}. Build the path from one of those instead of guessing.]`
    );
  }
  return "";
}

module.exports = { suggestForMissingPath, resolveDailyLogAlias, _nearMatches };
