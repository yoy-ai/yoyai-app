/**
 * shell-preflight/missing-path.js — missing-path neighbour walk hints.
 * [AME C477] Extracted VERBATIM from shell-preflight.js (single-change split).
 * Behaviour contract: byte-identical outputs, facade re-exports everything.
 */
const { _normPath } = require("./path-utils");

// ───────────────────────────────────────────────────────────────────────────
// [P3-98 2026-10-30] "path does not exist — verify with list_directory before
// reading/editing" was the ENTIRE answer to every missing-file shell row, and
// every retry was another guess at the same name. The disk is right here: read
// it and say where the file actually is.
//
// Fleet rows (2026-10-29, five agents, one class):
//   11:56:13Z `cd ~/YOY/source && grep -n ai-engine src/main/main.js`
//             → `grep: src/main/main.js: No such file or directory`
//   12:10:03Z `cd ~/YOY/source && grep -n _timers scheduler/index.js`
//             → real file is src/scheduler/index.js
//   22:30:46Z `cd ~/YOY/source/src/runtime && grep -n … runtime/ame/user-report.js`
//             → the `cd` moved the base; real path is src/runtime/ame/user-report.js
//   13:57:05Z `cd ~/YOY/HugoDay && tail -60 MISSION.md`
//             → real file is AME/MISSION.md
//   09:55:30Z `tail -60 …/missions/m-mvqrkkff/journal.json`
//             → real file is journal.jsonl (same dir, other extension)
//
// Two different mistakes wear one error: the BASE moved (a `cd` earlier in the
// chain), or the NAME is wrong. Both are decidable with stat()/readdir(), so the
// hint states only what the filesystem actually returned — and returns null when
// it finds nothing, leaving the honest generic line in place (P3-50/P3-75 rule:
// never out-shout a measurement with a guess).
// ───────────────────────────────────────────────────────────────────────────
const _MISS_PATH_TEXT = /:\s*([^\s:'\"`<>|\\]+)\s*:\s*(?:open:)?\s*[Nn]o such file or directory/g; // the old `(?:~|\/|\.{1,2}\/)?` prefix was provably redundant: `~`, `/` and `.`
// all match the following negated class, so it contributed no language.

const _MISS_PATH_QUOTED = /(?:can't open file|No such file or directory:)\s*'([^'\n]{1,300})'/g;

const _MISS_SKIP_DIR =
  /^(?:node_modules|\.git|dist|build|\.next|target|vendor|__pycache__|\.venv|venv|coverage|\.cache|\.turbo)$/;

const _MISS_MAX_REPORT = 3;

/** Every path the failure text claims is missing (max 4, de-duped). */
function _missPathsInText(out) {
  const text = String(out || "");
  const seen = new Set();
  const list = [];
  const push = (p) => {
    const v = String(p || "").trim();
    if (!v || v.length > 300 || seen.has(v)) return;
    if (!/[/.]/.test(v)) return; // `line`, `cd` … parse artefacts, not paths
    seen.add(v);
    list.push(v);
  };
  for (const re of [_MISS_PATH_TEXT, _MISS_PATH_QUOTED]) {
    re.lastIndex = 0;
    let m = re.exec(text);
    while (m && list.length < 4) {
      push(m[1]);
      m = re.exec(text);
    }
  }
  return list;
}

/** Absolute form of `p`, resolving `~` and relative paths against `cwd`. */
function _missExpand(p, cwd) {
  let s = String(p || "").trim();
  if (!s) return null;
  if (s === "~" || s.startsWith("~/")) s = require("os").homedir() + s.slice(1);
  if (s.startsWith("/")) return _normPath(s);
  if (!cwd) return null;
  return _normPath(`${String(cwd).replace(/\/+$/, "")}/${s.replace(/^\.\//, "")}`);
}

/**
 * The directories the command's relative paths resolved FROM, most specific
 * first: the `cd` target (what the paths actually used) then the shell cwd.
 */
function _missBaseDirs(cmd, opts) {
  const dirs = [];
  const add = (p) => {
    const n = _normPath(String(p || ""));
    if (n.startsWith("/") && !dirs.includes(n)) dirs.push(n);
  };
  const cwd =
    opts && typeof opts.cwd === "string" && opts.cwd.startsWith("/") ? _normPath(opts.cwd) : _normPath(process.cwd());
  const m = /\b(?:cd|pushd)\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/.exec(String(cmd || ""));
  const raw = m ? m[1] || m[2] || m[3] || "" : "";
  const cdDir = raw ? _missExpand(raw, cwd) : null;
  if (cdDir) add(cdDir);
  add(cwd);
  return dirs;
}

/** Same-named files beside the missing one (`journal.json` → `journal.jsonl`). */
function _missSiblings(abs, readdir) {
  const dir = abs.replace(/\/[^/]+$/, "");
  const base = abs.slice(dir.length + 1);
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return [];
  const stem = base.slice(0, dot).toLowerCase();
  const entries = readdir(dir);
  if (!Array.isArray(entries)) return [];
  const out = [];
  for (const e of entries) {
    if (e === base) continue;
    if (e.toLowerCase().startsWith(stem + ".")) out.push(`${dir}/${e}`);
    if (out.length >= _MISS_MAX_REPORT) break;
  }
  return out;
}

/**
 * What actually sits in the folder the missing path names. Same-stem files first
 * (`…-proposal-2909.md` for `…-2910.md`), then — only when the folder is small
 * enough to read at a glance — its real contents, so the agent sees what a
 * successful write would have produced instead of re-guessing the name.
 * @returns {{near: string[], listed: string[]}}
 */
function _missNeighbours(abs, readdir) {
  const dir = abs.replace(/\/[^/]+$/, "");
  const base = abs.slice(dir.length + 1);
  const entries = readdir(dir);
  if (!Array.isArray(entries) || !entries.length) return { near: [], listed: [] };
  const dot = base.lastIndexOf(".");
  // only a FILE-LIKE name gets a folder listing: `cd /Users/shrm…` also arrives
  // through this regex, and its "parent" is not what the agent meant to read.
  if (dot <= 0 || base.length - dot < 2) return { near: [], listed: [] };
  const stem = (dot > 0 ? base.slice(0, dot) : base).toLowerCase();
  const key = stem.slice(0, Math.min(stem.length, 12));
  const near = [];
  if (key.length >= 4) {
    for (const e of entries) {
      if (e === base) continue;
      if (e.toLowerCase().startsWith(key)) near.push(`${dir}/${e}`);
      if (near.length >= _MISS_MAX_REPORT) break;
    }
  }
  if (near.length) return { near, listed: [] };
  const visible = entries.filter((e) => !e.startsWith("."));
  return { near: [], listed: visible.length && visible.length <= 6 ? visible.slice(0, 6) : [] };
}

/**
 * Bounded breadth-first search under `base` for a path whose TAIL matches the
 * missing one (`.../scheduler/index.js` for `scheduler/index.js`). This is how a
 * repo-root-relative path is found after a `cd src`.
 *
 * Only the tail may match: a bare basename is how you land on an unrelated
 * `index.js` in a sibling folder — the 12:10:03Z row (`scheduler/index.js`) has
 * three such lookalikes and none of them is the file. No tail hit ⇒ no claim.
 */
function _missWalk(base, given, readdir, maxDepth) {
  const rel = String(given || "").replace(/^\.\//, "");
  const lower = rel.toLowerCase();
  if (!lower) return [];
  const hits = [];
  const queue = [{ dir: base, depth: 0 }];
  let budget = 400;
  while (queue.length && hits.length < _MISS_MAX_REPORT && budget-- > 0) {
    const cur = queue.shift();
    const entries = readdir(cur.dir);
    if (!Array.isArray(entries)) continue;
    for (const e of entries) {
      const abs = `${cur.dir}/${e}`;
      if (abs.toLowerCase().endsWith(`/${lower}`)) {
        hits.push(abs);
        if (hits.length >= _MISS_MAX_REPORT) break;
        continue;
      }
      if (cur.depth + 1 > maxDepth || _MISS_SKIP_DIR.test(e)) continue;
      queue.push({ dir: abs, depth: cur.depth + 1 });
    }
  }
  return hits;
}

/**
 * The two measurements every search step runs on: the caller's test seams when
 * they are functions, the real filesystem otherwise.
 */
function _missSeams(seam) {
  const fs = require("fs");
  return {
    exists:
      typeof seam._exists === "function"
        ? seam._exists
        : (p) => {
            try {
              fs.statSync(p);
              return true;
            } catch {
              // best-effort: a missing/unreadable path is the normal case here
              return false;
            }
          },
    readdir:
      typeof seam._readdir === "function"
        ? seam._readdir
        : (p) => {
            try {
              return fs.readdirSync(p);
            } catch {
              // best-effort: a file is not a directory — keep walking
              return null;
            }
          },
  };
}

/** Every absolute form `given` can take: as written, else under each base. */
function _missCandidates(given, bases) {
  if (given.startsWith("/")) return [_normPath(given)];
  return bases.map((b) => _missExpand(given, b)).filter(Boolean);
}

/**
 * The tail search (a moved `cd`, or a dropped segment) — attempted at most ONCE
 * per measurement, which is why the caller owns the `walked` flag. An absolute
 * path is a plain wrong name: searching the cwd for the same basename would
 * return unrelated files, so it stops at the sibling check.
 */
function _missTailSearch(given, cands, bases, seams, state) {
  if (state.walked) return null;
  state.walked = true;
  if (given.startsWith("/")) return null;
  for (const base of bases) {
    const hits = _missWalk(base, given, seams.readdir, 4);
    if (hits.length) return { near: hits, lookedUnder: cands[0] };
  }
  return null;
}

/** What the folder actually holds — weaker evidence, so it is tried last. */
function _missFolderSearch(cands, readdir) {
  for (const cand of cands) {
    const nb = _missNeighbours(cand, readdir);
    if (nb.near.length) return { near: nb.near, lookedUnder: cand };
    if (nb.listed.length) return { listed: nb.listed, lookedUnder: cand };
  }
  return null;
}

/**
 * Evidence for ONE missing path, strongest first: same folder same stem, the
 * same path tail under a base, then what the folder holds. `null` = nothing was
 * measured, so the caller keeps looking and makes no claim.
 */
function _missEvidenceFor(given, cands, bases, seams, state) {
  for (const cand of cands) {
    const sib = _missSiblings(cand, seams.readdir);
    if (sib.length) return { near: sib, lookedUnder: cand };
  }
  return _missTailSearch(given, cands, bases, seams, state) || _missFolderSearch(cands, seams.readdir);
}

/**
 * MEASURE where a path the shell reported missing actually lives.
 * @param {string} cmd raw command (the `cd` base comes from it, never guessed)
 * @param {string} out failure text
 * @param {object} [opts] `cwd` fallback; `_exists` / `_readdir` test seams
 * @returns {{given: string, foundAt?: string, near?: string[], lookedUnder: string}|null}
 */
function measuredMissingPath(cmd, out, opts) {
  const seam = opts && typeof opts === "object" ? opts : {};
  const seams = _missSeams(seam);
  const paths = _missPathsInText(out);
  if (!paths.length) return null;
  const bases = _missBaseDirs(cmd, seam);
  if (!bases.length) return null;
  // Only a `cd` that actually MOVED the base counts: `cd <cwd> && …` leaves every
  // relative path where it was, so blaming a `cd` there would be a false cause.
  const hasCd = bases.length > 1;
  const state = { walked: false };
  for (const given of paths) {
    const cands = _missCandidates(given, bases);
    if (!cands.length) continue;
    const hitIdx = cands.findIndex((p) => seams.exists(p));
    // The path exists exactly as written ⇒ nothing is wrong with the base; the
    // failure text must be about something else. Make no claim.
    if (hitIdx === 0) return null;
    if (hitIdx > 0) return { given, foundAt: cands[hitIdx], lookedUnder: cands[0], bases, hasCd };
    const evidence = _missEvidenceFor(given, cands, bases, seams, state);
    if (evidence) return { given, ...evidence, bases, hasCd };
  }
  return null;
}

/** Teaching text for a measured missing path — facts only, no guessing. */
function _missingPathHintText(hit) {
  const quote = (arr) =>
    (arr || [])
      .slice(0, _MISS_MAX_REPORT)
      .map((p) => `\`${p}\``)
      .join(", ");
  if (hit.foundAt) {
    return (
      `MEASURED: \`${hit.given}\` does not exist under \`${hit.lookedUnder}\`, but the same relative path DOES exist at \`${hit.foundAt}\` — ` +
      `a \`cd\` moved the base, so every relative path after it resolved from there. Use the absolute path ` +
      `(\`${hit.foundAt}\`), or pass the path relative to the \`cd\` target instead of the repo root.`
    );
  }
  const where =
    hit.bases && hit.bases.length > 1 ? `\`${hit.lookedUnder}\` or \`${hit.bases[1]}\`` : `\`${hit.lookedUnder}\``;
  if (hit.listed?.length) {
    const dir = hit.lookedUnder.replace(/\/[^/]+$/, "");
    return (
      `MEASURED: \`${hit.given}\` does not exist — \`${dir}\` currently holds only: ${quote(hit.listed)}. ` +
      `Nothing was written under that name yet: read/write one of those, or create the file first. Reading the same missing name again cannot succeed.`
    );
  }
  // A hit whose path ENDS with the given relative tail is not a lookalike: it is
  // the same file. Whether the cause is a moved `cd` base or a missing segment is
  // MEASURED, not assumed: only a hit that equals `<base>/<given>` proves the base
  // moved. (MISSION.md under HugoDay/AME/ is a missing segment, not a bad cd.)
  const tail = `/${String(hit.given).replace(/^\.\//, "").toLowerCase()}`;
  const exact = (hit.near || []).filter((p) => p.toLowerCase().endsWith(tail));
  if (exact.length === 1) {
    const norm = (p) => p.replace(/\/{2,}/g, "/").toLowerCase();
    const movedFrom = (hit.bases || []).find((b) => norm(`${b}/${hit.given}`) === norm(exact[0]));
    return movedFrom
      ? `MEASURED: \`${hit.given}\` is not under ${where}, but it DOES exist at \`${exact[0]}\` — ` +
          `the \`cd\` to \`${movedFrom}\` moved the base for every relative path after it. Pass \`${exact[0]}\` in full, ` +
          `or keep the path relative to the \`cd\` target.`
      : `MEASURED: \`${hit.given}\` does not exist under ${where}, but the same tail DOES exist at \`${exact[0]}\` — ` +
          `a path segment is missing (usually a \`src/\` or project-name prefix). Use \`${exact[0]}\` as written; ` +
          `do not re-derive the path from memory again.`;
  }
  return (
    `MEASURED: \`${hit.given}\` is not on disk (checked ${where}) — this is not a stale-memory problem, the name is wrong. ` +
    `Closest existing: ${quote(hit.near)}. Use one of those exact paths; retyping the same name fails identically.`
  );
}

module.exports = {
  _MISS_PATH_TEXT,
  _MISS_PATH_QUOTED,
  _MISS_MAX_REPORT,
  _missPathsInText,
  _missExpand,
  _missBaseDirs,
  _missSiblings,
  _missNeighbours,
  _missWalk,
  _MISS_SKIP_DIR,
  measuredMissingPath,
  _missingPathHintText,
};
