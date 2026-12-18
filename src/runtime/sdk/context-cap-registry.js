"use strict";

/**
 * Shared learned context-cap registry — B2 fix (2026-09-25).
 *
 * ROOT CAUSE it fixes: model registries over-report context windows
 * (e.g. glm-5.3 advertised as 1,000,000) while the real served ceiling is
 * lower. ACO trusted the registry, utilization stayed ~0.25, trimming never
 * fired, and the provider hard-rejected with context_length_exceeded — a dead
 * end with NO failover ("conversation too long" + no response).
 *
 * When a provider ACTUALLY rejects a request as too long we learn the real cap
 * (slightly under the token count we just sent) and never let a larger number
 * win again: relay._getContextWindowForModel() takes the MINIMUM of
 * registry / API-probe / learned.
 *
 * Kept as a tiny module (not on the relay instance) so the runtime SDK
 * (agent.js) and the chatroom relay both read/write the SAME store.
 *
 * PERSISTENCE (2026-09-25b): caps are written to `<dataDir>/system/context-caps.json`
 * so a learned ceiling survives restart. Without this, every restart re-pays the
 * first overflow (a dead-end "conversation too long" turn) before ACO can learn.
 *
 * CROSS-PROCESS RMW (W1110-A30, C774 family): "both read/write the SAME store"
 * is only true if the read-modify-write window is serialised ACROSS processes —
 * agent.js and the relay are separate OS processes. The old code violated that
 * twice: (a) `_save()` used the FIXED scratch name `<file>.tmp`, so two writers
 * collided on it and the loser's rename threw ENOENT inside a swallowing catch;
 * (b) `learnCap()` wrote the process-local map wholesale with no authoritative
 * re-read, so the last writer erased every peer's learned ceiling — the exact
 * overflow turn the module exists to stop re-paying. Now the commit runs inside
 * `withRmwLockSync` (fresh read under the lock, MIN-wins) and persists through
 * the shared `writeJsonAtomicSync` (unique scratch + bounded EPERM retry).
 */

const fs = require("fs");
const path = require("path");
const { withRmwLockSync } = require("../util/rmw-lock");
const { writeJsonAtomicSync } = require("../util/atomic-write");

const _caps = new Map(); // keyed by "provider/model"
let _loaded = false;
let _dirty = false;

// Lane B silent-catch surfacing (2026-11-09): load/save failures were fully silent.
// A corrupt file silently discarded every learned cap; a failed save silently
// kept them memory-only. Both still fail open — counted + warned once instead.
const laneBCapIssues = { corruptLoad: 0, saveFailed: 0 };
const _laneBWarned = {};
function _laneBWarnOnce(kind, msg) {
  if (_laneBWarned[kind]) return;
  _laneBWarned[kind] = true;
  console.warn(`[context-cap-registry] ${msg}`);
}

// SINGLE OWNER for "a persist of context-caps.json failed": counted once,
// warned once per warn-kind. Both writers (_save and _reset) persist the SAME
// file, and _reset had hand-copied _save's catch body *without* the counter and
// warn — so a failed reset was the one persist failure in this module that left
// no trace whatsoever (Bible §5: fail-open must still be visible).
// Callers stay fail-open: this never throws.
function _notePersistFailure(warnKind, msg, err) {
  laneBCapIssues.saveFailed += 1;
  _laneBWarnOnce(warnKind, `${msg} (${String((err && err.message) || err)})`);
}

function key(provider, model) {
  return `${provider || ""}/${model || ""}`;
}

// ── Disk location (mirrors src/tools/flow-metrics.js) ──────────────────────
function _file() {
  try {
    const dir =
      process.env.YOY_DATA_DIR ||
      (() => {
        try {
          return require("electron").app.getPath("userData");
        } catch (_) {
          return null;
        }
      })();
    if (!dir) return null;
    return path.join(dir, "system", "context-caps.json");
  } catch (_) {
    return null;
  }
}

/**
 * Read the on-disk table into `map`, MIN-wins per key.
 *
 * MIN (not "last write wins") is the module contract: a peer process that
 * still carries an older, LARGER ceiling in memory must never raise a cap this
 * process already learned from a real provider rejection.
 */
function _mergeDiskInto(map) {
  const f = _file();
  if (!f) return;
  try {
    if (!fs.existsSync(f)) return;
    const raw = JSON.parse(fs.readFileSync(f, "utf8"));
    if (!raw || typeof raw !== "object") return;
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v !== "number" || !(v > 0)) continue;
      const prev = map.get(k);
      map.set(k, typeof prev === "number" && prev > 0 ? Math.min(prev, v) : v);
    }
  } catch (err) {
    // Lane B: still start fresh (fail-open), but the loss is now visible.
    laneBCapIssues.corruptLoad += 1;
    _laneBWarnOnce("corruptLoad", `context-caps.json unreadable — learned caps start fresh (${String((err && err.message) || err)})`);
  }
}

function _load() {
  if (_loaded) return;
  _loaded = true;
  _mergeDiskInto(_caps);
}

function _save() {
  if (!_dirty) return;
  const f = _file();
  if (!f) return;
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    // Shared C773 writer: unique `<pid>.<ts>.<rand>` scratch + bounded
    // EPERM/EACCES/EBUSY retry. The fixed-name scratch was the collision.
    writeJsonAtomicSync(f, allCaps(), 2);
    _dirty = false;
  } catch (err) {
    // Lane B: never throw (hot path), but unpersisted caps are now visible.
    _notePersistFailure("saveFailed", "context-caps.json write failed — learned caps not persisted", err);
  }
}

/**
 * Record a learned ceiling. `usedTokens` is the (estimated) size of the request
 * the provider just rejected. We cap at 90% of it so the next request fits.
 * Returns the effective cap now stored.
 */
function learnCap(provider, model, usedTokens) {
  if (!provider || !model || !usedTokens || usedTokens <= 0) return null;
  _load();
  const k = key(provider, model);
  const capped = Math.max(8000, Math.floor(usedTokens * 0.9));

  // The commit runs INSIDE the cross-process lock and re-reads the disk table
  // first — the in-memory map may predate a peer's write (C774 lost update).
  const commit = () => {
    _mergeDiskInto(_caps); // authoritative read under the lock
    const prev = _caps.get(k);
    const next =
      typeof prev === "number" && prev > 0 ? Math.min(prev, capped) : capped;
    _caps.set(k, next);
    _dirty = true;
    _save();
    return next;
  };

  const f = _file();
  if (!f) return commit();
  try {
    return withRmwLockSync(f, commit);
  } catch (_) {
    // Permissive fallback (C771/C772/C774 posture): lock trouble must never
    // refuse a learned cap — worst case we degrade to the old unsynchronised
    // behaviour, never worse.
    return commit();
  }
}

function getCap(provider, model) {
  _load();
  const v = _caps.get(key(provider, model));
  return typeof v === "number" && v > 0 ? v : null;
}

function allCaps() {
  _load();
  return Object.fromEntries(_caps);
}

function _reset() {
  _caps.clear();
  _loaded = true; // prevent a reload from disk undoing a test reset
  _dirty = true;
  // Reset must CLEAR the persisted table, so bypass the merge-on-write path.
  const f = _file();
  if (!f) return;
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    writeJsonAtomicSync(f, {}, 2);
    _dirty = false;
  } catch (err) {
    // Was a hand-copied twin of _save's catch with the counter/warn stripped
    // out — a reset that failed to persist left ZERO trace. Same owner now, with
    // its own warn-key so a later _save failure still reports. Best-effort
    // posture unchanged: never throws.
    _notePersistFailure("resetFailed", "context-caps.json reset failed — stale caps may reload from disk", err);
  }
}

function __laneBResetForTests() {
  laneBCapIssues.corruptLoad = 0;
  laneBCapIssues.saveFailed = 0;
  _laneBWarned.corruptLoad = false;
  _laneBWarned.saveFailed = false;
  _laneBWarned.resetFailed = false;
}

module.exports = {learnCap, getCap, _reset, key, _file, __laneBCounters: laneBCapIssues, __laneBResetForTests};
