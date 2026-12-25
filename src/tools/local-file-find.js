"use strict";
/**
 * local-file-find.js — resolve a user-mentioned local file to real absolute path(s).
 *
 * WHY: web_upload needs an absolute path. When the user says "upload the March
 * invoice" the model has no path and must NOT guess one. macOS Spotlight (mdfind)
 * answers a filename lookup in under a second without walking the tree.
 *
 * [2026-12-25 LOCALFILE-FALLBACK] Spotlight is not always available: indexing
 * switched off, a folder excluded from the index, a file created seconds ago
 * that has not been indexed yet, or any non-macOS host. Previously every one of
 * those dead-ended with success:false and the upload chain stopped. There is now
 * a BOUNDED filesystem walk (Desktop / Documents / Downloads, depth-limited,
 * entry- and time-capped) as a fallback. Spotlight still answers first when it
 * can — the walk only runs when Spotlight returned nothing.
 *
 * Contract:
 *   findLocalFiles(query, { in, limit }) -> { success, query, count, candidates[] }
 *   Every candidate is lstat-verified — a returned path ALWAYS exists on disk.
 *   `source` is "spotlight" when mdfind answered, "walk" when the fallback did.
 *   An empty query is still a hard error — never guess, never return everything.
 */

const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const MAX_RESULTS = 12;
const HARD_LIMIT = 50;
const MDFIND_TIMEOUT_MS = 4000;

// ── bounded-walk guard rails (a fallback must never become a full-disk scan) ──
const WALK_MAX_DEPTH = 4;
const WALK_MAX_ENTRIES = 6000;
const WALK_TIME_BUDGET_MS = 2500;
const WALK_SKIP_DIRS = new Set(["node_modules", ".git", ".Trash", "Library", "Applications", "Caches"]);

function _mdfind(args) {
  return new Promise((resolve) => {
    execFile("mdfind", args, { timeout: MDFIND_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve({ ok: false, error: err.message, lines: [] });
      resolve({
        ok: true,
        lines: String(stdout || "")
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean),
      });
    });
  });
}

function _score(candidatePath, query) {
  const q = String(query || "")
    .toLowerCase()
    .trim();
  const qBase = path.basename(q);
  const base = path.basename(candidatePath).toLowerCase();
  if (base === qBase) return 100;
  if (base.startsWith(qBase + ".")) return 85;
  if (base.startsWith(qBase)) return 70;
  if (base.includes(qBase)) return 55;
  return 30;
}

function _rank(candidates, query) {
  return candidates
    .map((c) => Object.assign({}, c, { score: _score(c.path, query) }))
    .sort((a, b) => b.score - a.score || b.mtimeMs - a.mtimeMs);
}

/** Folders the fallback walk covers when the caller gave no `in` scope. */
function _defaultRoots() {
  const home = os.homedir();
  return [path.join(home, "Desktop"), path.join(home, "Documents"), path.join(home, "Downloads")].filter((d) => {
    try {
      return fs.statSync(d).isDirectory();
    } catch (err) {
      return false;
    }
  });
}

/**
 * Bounded breadth-first walk for a filename fragment. Async so a slow disk
 * never blocks the event loop; every bound is enforced inside the loop.
 * Symlinks are never followed (Dirent.isFile()/isDirectory() are false for them).
 */
async function _walkSearch(query, opts) {
  const q = String(query || "")
    .toLowerCase()
    .trim();
  const started = Date.now();
  const roots = opts.scope ? [opts.scope] : _defaultRoots();

  let visited = 0;
  let vanished = 0;
  let warnedUnreadable = 0;
  let truncated = false;
  const matches = [];
  const queue = roots.map((dir) => ({ dir, depth: 0 }));

  while (queue.length) {
    if (visited >= WALK_MAX_ENTRIES || Date.now() - started > WALK_TIME_BUDGET_MS) {
      truncated = true;
      break;
    }
    const { dir, depth } = queue.shift();
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch (err) {
      // unreadable folder — skip it, but never silently: bounded warn (<=3 per search)
      if (warnedUnreadable < 3) {
        warnedUnreadable += 1;
        console.warn(`[local-file-find] skipped unreadable folder ${dir}: ${err && err.message}`);
      }
      continue;
    }
    for (const ent of entries) {
      if (visited >= WALK_MAX_ENTRIES || Date.now() - started > WALK_TIME_BUDGET_MS) {
        truncated = true;
        break;
      }
      visited += 1;
      const name = ent.name;
      if (!name || name.startsWith(".")) continue;
      const full = path.join(dir, name);
      if (ent.isDirectory()) {
        if (WALK_SKIP_DIRS.has(name) || depth >= WALK_MAX_DEPTH) continue;
        queue.push({ dir: full, depth: depth + 1 });
        continue;
      }
      if (!ent.isFile()) continue;
      if (!name.toLowerCase().includes(q)) continue;
      try {
        const st = await fs.promises.lstat(full);
        matches.push({
          path: full,
          name,
          sizeBytes: st.size,
          mtime: new Date(st.mtimeMs).toISOString(),
          mtimeMs: st.mtimeMs,
        });
      } catch (err) {
        // vanished mid-walk — skip, never return a phantom path
        vanished += 1;
        if (vanished <= 3) {
          console.warn(`[local-file-find] vanished mid-walk ${full}: ${err && err.message}`);
        }
      }
    }
  }

  return { matches, visited, truncated, vanished };
}

async function findLocalFiles(query, opts) {
  const options = opts || {};
  const raw = String(query || "").trim();
  if (!raw) return { success: false, error: "query is required (a file name or fragment)" };

  const limit = Math.min(Math.max(Number(options.limit) || MAX_RESULTS, 1), HARD_LIMIT);
  const scope = options.in && fs.existsSync(options.in) ? options.in : null;

  let candidates = [];
  let skipped = 0;
  let source = "spotlight";
  let fallbackReason;

  if (process.platform === "darwin") {
    const args = scope ? ["-onlyin", scope, "-name", raw] : ["-name", raw];
    const res = await _mdfind(args);
    if (res.ok) {
      const seen = new Set();
      for (const p of res.lines) {
        if (seen.has(p)) continue;
        seen.add(p);
        try {
          const st = fs.lstatSync(p);
          if (st.isDirectory()) continue;
          candidates.push({
            path: p,
            name: path.basename(p),
            sizeBytes: st.size,
            mtime: new Date(st.mtimeMs).toISOString(),
            mtimeMs: st.mtimeMs,
          });
        } catch (err) {
          // vanished between mdfind and lstat — skip, never return a phantom path
          skipped += 1;
        }
      }
      if (candidates.length === 0) fallbackReason = "Spotlight returned no match";
    } else {
      fallbackReason = "mdfind failed: " + res.error;
    }
  } else {
    fallbackReason = "Spotlight is macOS-only — this host is " + process.platform;
  }

  if (candidates.length === 0) {
    source = "walk";
    const walk = await _walkSearch(raw, { scope });
    candidates = walk.matches;
    skipped += walk.vanished || 0;
  }

  const ranked = _rank(candidates, raw).slice(0, limit);
  return {
    success: true,
    query: raw,
    count: ranked.length,
    skipped,
    source,
    candidates: ranked,
    note: ranked.length ? undefined : "no file matched — try a shorter fragment or drop the extension",
    fallbackReason: source === "walk" ? fallbackReason : undefined,
  };
}

module.exports = { findLocalFiles, MAX_RESULTS };
