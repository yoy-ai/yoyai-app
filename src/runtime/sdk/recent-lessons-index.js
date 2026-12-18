"use strict";
/**
 * recent-lessons-index.js - [w1208 2026-12-07] single owner of the lesson scan behind the
 * RECENT LESSONS prompt block.
 *
 * WHY THIS EXISTS (measured on the fleet, 2026-12-06/07):
 *   _buildRecentLessonsBlock() stat'ed AND read EVERY lesson file on EVERY turn, synchronously,
 *   on Electron's main thread - 6,378 files on Ivan and Jason, 3,534 on QAFlash and May. In a quiet
 *   machine that is ~0.6 s per turn (13K syscalls). On the first turn after a boot it is 28-35 s
 *   of frozen window on Ivan (token-stats stage clock `preLLM - recallDone`: 30.9 s / 27.8 s /
 *   32.2 s on three boots; `[freeze] lag 32598ms` in main.log), because four freshly started
 *   instances are loading multi-GB models and every one of those small sync calls waits behind
 *   them. The same stall came back after a long idle (14.9 s at 19:12 after 2h15m quiet).
 *
 * [w1209 2026-12-09] THE TURN PATH NEVER BUILDS THE INDEX (measured on the fleet, 2026-12-09):
 *   after the hub repair the lesson dirs on Ivan hold 14,826 files (were 6,378). The boot warm
 *   awaits every single file, so while four instances were starting it needed 1-2 minutes - and
 *   the first turn still found the index cold. ensureSync then ran the whole scan inline: 14,826
 *   stat + 14,826 reads on the main thread. 7.7 s in a quiet node process; 64.9 s and 78.9 s of
 *   frozen window on Ivan (`[freeze] lag 64866ms` at 06:10, `78920ms` at 06:59; token-stats BUILD
 *   64,944 / 78,218 ms). So the work the turn path does is now bounded, whatever the dir holds:
 *   - a cold index with more than SYNC_COLD_READ_CAP files is served as empty on that turn and
 *     built by the warm, never inline. A small one is still read at once, so a one-shot caller
 *     (a script, a test, a fresh install with a handful of lessons) keeps its block;
 *   - known entries are trusted on the turn path; the re-verify after the TTL is the warm's job
 *     too (14,826 statSync every 30 min was a 1 s hitch warm, far longer under load);
 *   - more than SYNC_NEW_READ_CAP unseen files on one turn (hub merge, restore) go to the warm.
 *     A normal turn sees 0-3 new lessons and reads those at once, exactly as before;
 *   - the warm stats / reads WARM_CHUNK (200) files per event-loop round trip instead of one
 *     (29,652 awaited calls -> 150 on Ivan).
 *
 * [2026-12-18 PORT to the Mac lineage - window #1109 / #1147 / #1150] Same module as the Windows tree, on plain
 *   `fs`: this tree has no fs-owner, so the four owner-routed calls are the plain ones. The only other lines are
 *   four one-line comments on the catch bodies below that hand an error to the caller's hook: this tree's
 *   swallowed-catch ratchet (scripts/audit-silent-catch.cjs, the CI catch-ratchet) cannot see through a hook call
 *   and scores them SILENT without the marker.
 *
 * CONTRACT
 *   - ensureSync(dirs, hooks): the only call the turn path makes. It readdirs the lesson dirs
 *     (two calls) and reads lesson files only inside the two bounds above; everything else is
 *     handed to warm(). An in-place edit is therefore seen at the latest on the turn after that
 *     warm completed.
 *   - warm(dirs, hooks): the scan done asynchronously in chunks, yielding to the event loop
 *     every WARM_CHUNK files. Armed at boot so the first turn finds the index already built;
 *     started by the turn path whenever it had to defer.
 *   - A failed dir or file is reported through the caller's hooks on EVERY attempt (never cached
 *     as "fine"), so the existing failure counters keep counting.
 *   - Entry order follows the directory listing, exactly like the old inline loop, so selection
 *     and tie-breaking are identical to the pre-index block.
 */
const fs = require("fs");
const path = require("path");
// [w1209b] 200 files per event-loop round trip (was 40). A round trip costs ~2 ms on a free event loop
// (QAFlash: 11,982 files in 1.3 s) but ~45 ms on a busy one - right after a boot Ivan and Jason needed
// 28-35 s for 14,826 files, so their first turn still found the index cold. The synchronous part of a
// round trip is ~0.1 ms per file (200 files = ~20 ms; P7 pins the gap below 250 ms), only the number of
// round trips changed: 742 -> 150 on Ivan.
const WARM_CHUNK = 200;
const SYNC_REVERIFY_TTL_MS = 30 * 60 * 1000;
// [w1209] More unseen files than this on one turn is a burst (hub merge, restore), not a new lesson.
const SYNC_NEW_READ_CAP = 20;
// [w1209] A cold index is read inline only while it is this small: 300 files = ~600 syscalls =
// 0.16 s in a quiet process (measured 0.52 ms per file on Ivan's dir), so even at the 10x
// slowdown of four instances starting at once it stays under 2 s. Ivan holds 14,826.
const SYNC_COLD_READ_CAP = 300;

const _stores = new Map(); // dirsKey -> store

const _dirsKey = (dirs) => dirs.join("\n");
const _hint = (raw) =>
  (raw.split("\n").find((l) => l.trim() && !l.startsWith("---") && !l.startsWith("tags:")) || "")
    .replace(/^#+\s*/, "")
    .slice(0, 100);
const _lessonPath = (dir, f) => path.join(dir, f);
const _isLesson = (hooks, f) => f.endsWith(".md") && !hooks.isJunk(f);

function _entry(dir, name, st, raw) {
  return {
    name,
    dir,
    path: path.join(dir, name),
    mtime: st.mtimeMs,
    size: st.size,
    lower: raw.toLowerCase(),
    hint: _hint(raw),
    long: raw.trim().length >= 200,
  };
}

function _store(dirs) {
  const key = _dirsKey(dirs);
  let s = _stores.get(key);
  if (!s) {
    s = {
      key,
      entries: [],
      verifiedAt: 0,
      ready: false,
      warming: null,
      reads: 0,
      newReads: 0,
      served: 0,
      deferred: { cold: 0, stale: 0, burst: 0 },
      deferLogged: {},
    };
    _stores.set(key, s);
  }
  return s;
}

/** Why this turn may not read its new files, or null when it may. */
function _deferReason(store, unseen) {
  if (!store.ready) return unseen > SYNC_COLD_READ_CAP ? "cold" : null;
  if (Date.now() - store.verifiedAt > SYNC_REVERIFY_TTL_MS) return "stale";
  if (unseen > SYNC_NEW_READ_CAP) return "burst";
  return null;
}

const _deferLines = {
  cold: (store, unseen, running) =>
    "[lessons-index] index cold on this turn with " +
    unseen +
    " lesson files (the turn path reads at most " +
    SYNC_COLD_READ_CAP +
    " inline): the RECENT LESSONS block is empty here, the files are indexed off the turn path (warm " +
    (running ? "already running" : "started") +
    ")",
  stale: (store) =>
    "[lessons-index] index older than the reverify TTL: serving " +
    store.entries.length +
    " trusted entries, the re-verify runs off the turn path",
  burst: (store, unseen) =>
    "[lessons-index] " +
    unseen +
    " unseen lesson files on one turn: serving " +
    store.entries.length +
    " known entries, the new ones are indexed off the turn path",
};

/**
 * Hands the store to the warm: one flight per store, shared with the boot warm. Never blocks and
 * never throws; the warm reports its own failures through the hooks. One trail line per reason
 * per warm cycle, so a cold first turn says exactly why its RECENT LESSONS block is empty.
 */
function _kickWarm(dirs, hooks, reason, unseen) {
  const store = _store(dirs);
  if (!store.deferLogged[reason]) {
    store.deferLogged[reason] = true;
    console.log(_deferLines[reason](store, unseen, !!store.warming));
  }
  if (store.warming) return;
  warm(dirs, hooks).catch((e) => hooks.onDirError("<lessons-index>", e));
}

/**
 * Synchronous ensure - called from the turn path. Returns the entry list in listing order.
 * Lists the dirs, reads lesson files only inside the two caps, and defers everything else.
 * @param {string[]} dirs
 * @param {{ isJunk: (name: string) => boolean,
 *           onDirError: (dir: string, err: Error) => void,
 *           onFileError: (file: {name:string, dir:string, path:string}, err: Error) => void }} hooks
 */
function ensureSync(dirs, hooks) {
  const store = _store(dirs);
  const known = new Map(store.entries.map((e) => [e.path, e]));
  const slots = []; // listing order; hit = the entry the index holds, or null for a file it has never seen
  for (const dir of dirs) {
    let names;
    try {
      names = fs.readdirSync(dir);
    } catch (e) {
      // non-fatal: the caller's hook counts it and warns once - the block stays fail-open
      hooks.onDirError(dir, e);
      continue;
    }
    for (const f of names) {
      if (!_isLesson(hooks, f)) continue;
      const p = _lessonPath(dir, f);
      slots.push({ dir, f, p, hit: known.get(p) || null });
    }
  }
  const unseen = slots.filter((s) => !s.hit);
  const reason = _deferReason(store, unseen.length);
  if (reason) {
    store.deferred[reason]++;
    _kickWarm(dirs, hooks, reason, unseen.length);
  } else {
    if (!store.ready) {
      // A small lesson set was listed whole: reading it here is the whole build (one-shot callers).
      store.ready = true;
      store.verifiedAt = Date.now();
    }
    for (const s of unseen) {
      try {
        const st = fs.statSync(s.p);
        store.reads++;
        store.newReads++;
        s.hit = _entry(s.dir, s.f, st, fs.readFileSync(s.p, "utf8"));
      } catch (e) {
        // non-fatal: the caller's hook counts it and warns once - the file is simply not indexed this turn
        hooks.onFileError({ name: s.f, dir: s.dir, path: s.p }, e);
      }
    }
  }
  const entries = slots.map((s) => s.hit).filter(Boolean);
  store.entries = entries;
  store.served++;
  return entries;
}

const _yield = () => new Promise((r) => setImmediate(r));

/**
 * Runs `run` over the items, WARM_CHUNK at a time, with ONE event-loop round trip per slice.
 * `accept(item, value, err)` sees every item in list order; a rejected `run` is not fatal.
 */
async function _chunked(items, run, accept) {
  for (let i = 0; i < items.length; i += WARM_CHUNK) {
    const slice = items.slice(i, i + WARM_CHUNK);
    const out = await Promise.all(
      slice.map((item) =>
        run(item).then(
          (value) => ({ item, value }),
          (err) => ({ item, err }),
        ),
      ),
    );
    for (const r of out) accept(r.item, r.value, r.err);
    await _yield();
  }
}

/** Phase 1: list + stat every lesson file. Returns the listing order and fills `updates`. */
async function _statPass(dirs, hooks, updates, failedDirs) {
  const fsp = fs.promises;
  const order = [];
  for (const dir of dirs) {
    let names;
    try {
      names = await fsp.readdir(dir);
    } catch (e) {
      // non-fatal: the caller's hook counts it and warns once - the dir keeps the entries it had
      failedDirs.add(dir);
      hooks.onDirError(dir, e);
      continue;
    }
    const files = names.filter((f) => _isLesson(hooks, f)).map((f) => ({ f, p: _lessonPath(dir, f) }));
    await _chunked(
      files,
      (x) => fsp.stat(x.p),
      (x, st, err) => {
        order.push(x.p);
        if (err) hooks.onFileError({ name: x.f, dir, path: x.p }, err);
        else updates.set(x.p, { dir, f: x.f, st });
      },
    );
  }
  return order;
}

/** Phase 2: read only files that are new or changed since the index last saw them. */
async function _readPass(updates, known, hooks) {
  const fsp = fs.promises;
  const todo = [];
  for (const [p, u] of updates) {
    const hit = known.get(p);
    if (hit && hit.mtime === u.st.mtimeMs && hit.size === u.st.size) continue;
    todo.push([p, u]);
  }
  await _chunked(
    todo,
    ([p]) => fsp.readFile(p, "utf8"),
    ([p, u], raw, err) => {
      if (err) hooks.onFileError({ name: u.f, dir: u.dir, path: p }, err);
      else known.set(p, _entry(u.dir, u.f, u.st, raw));
    },
  );
}

/**
 * Asynchronous warm - never blocks the event loop for more than WARM_CHUNK file operations.
 * Resolves with the store's entry count. Concurrent callers share one flight.
 */
async function warm(dirs, hooks) {
  const store = _store(dirs);
  if (store.warming) return store.warming;
  const previous = store.entries;
  const started = Date.now();
  store.warming = (async () => {
    try {
      const updates = new Map();
      const failedDirs = new Set();
      // Listing order from ONE read per dir; a file that vanishes mid-warm simply drops out.
      const order = await _statPass(dirs, hooks, updates, failedDirs);
      // Merge into whatever the turn path may have built while this warm was in flight.
      const known = new Map(store.entries.map((e) => [e.path, e]));
      await _readPass(updates, known, hooks);
      const fresh = order.filter((p) => known.has(p)).map((p) => known.get(p));
      // A dir whose listing failed keeps the entries it had: a transient EBUSY must not empty the index.
      store.entries = dirs.flatMap((dir) =>
        failedDirs.has(dir) ? previous.filter((e) => e.dir === dir) : fresh.filter((e) => e.dir === dir),
      );
      store.ready = true;
      store.verifiedAt = Date.now();
    } catch (e) {
      // non-fatal: the caller's hook counts it and warns once - the warm ends with what it had indexed
      hooks.onDirError("<lessons-index>", e);
    }
    store.deferLogged = {};
    console.log("[lessons-index] warm done: " + store.entries.length + " entries in " + (Date.now() - started) + " ms");
    return store.entries.length;
  })();
  try {
    return await store.warming;
  } finally {
    store.warming = null;
  }
}

/** Test/ops visibility. */
function stats(dirs) {
  const s = _store(dirs);
  return {
    entries: s.entries.length,
    ready: s.ready,
    verifiedAt: s.verifiedAt,
    reads: s.reads,
    newReads: s.newReads,
    served: s.served,
    warming: !!s.warming,
    deferred: { ...s.deferred },
  };
}

/** Tests only: age the store so the reverify branch can be exercised without waiting. */
function __setVerifiedAt(dirs, ts) {
  _store(dirs).verifiedAt = ts;
}

function resetAll() {
  _stores.clear();
}

module.exports = {
  ensureSync,
  warm,
  stats,
  resetAll,
  __setVerifiedAt,
  __ttl: { SYNC_REVERIFY_TTL_MS, WARM_CHUNK, SYNC_NEW_READ_CAP, SYNC_COLD_READ_CAP },
};
