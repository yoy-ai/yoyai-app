/**
 * YOY Checkpoint Manager — Crash Recovery for Refinement Loops
 *
 * Saves iteration state to disk so that if YOY crashes or restarts
 * mid-refinement, the loop can resume from the last checkpoint.
 *
 * Storage format: JSON files in dataDir/loop-checkpoints/
 * Cleanup: checkpoints older than 24h are auto-deleted.
 */



const fs = require("fs");
const path = require("path");
const { getPath } = require("../paths");
const crypto = require("crypto");

const MAX_CHECKPOINT_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_CHECKPOINTS = 20;

// Sanitise a checkpoint id before it becomes a filename. Ids can arrive from
// caller state (state.id) and must never be able to escape the checkpoint dir
// ("../foo" used to write/unlink outside dataDir/loop-checkpoints).
function _safeId(id) {
  return String(id || "").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 120);
}

// Single owner for the checkpoint id PREFIX (`cp_<digest12>_`). save() and
// loadLatest() each built it; if they drift, saves stop being loadable. md5 is
// deliberate: ids are already on disk, so a digest swap is a migration, not a tweak.
function _idPrefix(userMessage) {
  const hash = crypto.createHash("md5").update(userMessage || "").digest("hex");
  return `cp_${hash.slice(0, 12)}_`;
}

// Single owner for "this dir's JSON files, newest mtime first". loadLatest() and
// _cleanupOldCheckpoints() had pasted the same chain and already drifted (one by
// id prefix, one by .json), so ordering had to be fixed twice or not at all.
function _listJsonByMtime(dir, prefix) {
  return fs.readdirSync(dir)
    .filter((f) => f.endsWith(".json") && (!prefix || f.startsWith(prefix)))
    .map((f) => {
      const fp = path.join(dir, f);
      return { file: f, path: fp, mtime: fs.statSync(fp).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
}

// Single bounded owner for "not fatal, but must leave a trace". Three sites
// inlined `catch(_){if(global.YOY_DEBUG)console.warn(...)}` — in production that
// is a bare swallow, so a broken dataDir looked identical to "no checkpoint".
// Warn once per site unconditionally, then count: first failure visible, storm = 1 line.
const _swallowed = { count: 0, sites: new Set() };
function _noteSwallowed(site, err) {
  _swallowed.count++;
  if (_swallowed.sites.has(site)) return;
  _swallowed.sites.add(site);
  const msg = String((err && (err.message || err)) || "unknown");
  console.warn(`[checkpoint] swallowed at ${site}: ${msg.slice(0, 120)}`);
}
function _swallowedErrors() {
  return { count: _swallowed.count, sites: [..._swallowed.sites] };
}

function _getCheckpointDir(dataDir) {
  if (!dataDir) return null;
  const dir = getPath("loopCheckpoints", dataDir);
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    return dir;
  } catch (err) {
    _noteSwallowed("_getCheckpointDir", err);
    return null;
  }
}

function _generateId(userMessage) {
  return `${_idPrefix(userMessage)}${Date.now()}`;
}

/**
 * Save a checkpoint.
 * @param {string} dataDir - Data directory
 * @param {Object} state - Iteration state to save
 * @returns {string|null} Checkpoint ID or null on failure
 */
function save(dataDir, state) {
  const dir = _getCheckpointDir(dataDir);
  if (!dir) return null;

  const id = _safeId(state.id || _generateId(state.userMessage));
  if (!id) return null;
  const checkpoint = {
    id,
    timestamp: Date.now(),
    ...state,
  };

  try {
    const fp = path.join(dir, `${id}.json`);
    require("../util/atomic-write").writeJsonAtomicSync(fp, checkpoint);
    _cleanupOldCheckpoints(dir);
    return id;
  } catch (err) {
    _noteSwallowed("save", err);
    return null;
  }
}

/**
 * Load the most recent checkpoint for a given user message.
 */
function loadLatest(dataDir, userMessage) {
  const dir = _getCheckpointDir(dataDir);
  if (!dir) return null;

  try {
    const prefix = _idPrefix(userMessage);

    const files = _listJsonByMtime(dir, prefix);

    if (files.length === 0) return null;

    const data = JSON.parse(fs.readFileSync(files[0].path, "utf8"));
    // Check freshness
    if (Date.now() - data.timestamp > MAX_CHECKPOINT_AGE_MS) {
      _safeDelete(files[0].path);
      return null;
    }
    return data;
  } catch (err) {
    _noteSwallowed("loadLatest", err);
    return null;
  }
}

/**
 * Delete a checkpoint (after successful completion or user dismiss).
 */
function clear(dataDir, checkpointId) {
  const dir = _getCheckpointDir(dataDir);
  if (!dir) return;
  try {
    const safeId = _safeId(checkpointId);
    if (!safeId) return;
    const fp = path.join(dir, `${safeId}.json`);
    _safeDelete(fp);
  } catch (err) {
    _noteSwallowed("clear", err);
  }
}

/**
 * List all active checkpoints (for UI "Resume" prompt).
 */
function listActive(dataDir) {
  const dir = _getCheckpointDir(dataDir);
  if (!dir) return [];

  try {
    const files = fs.readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => {
        try {
          const fp = path.join(dir, f);
          const data = JSON.parse(fs.readFileSync(fp, "utf8"));
          return { ...data, file: f };
        } catch (err) {
          _noteSwallowed("listActive", err);
          return null;
        }
      })
      .filter((cp) => cp !== null && cp.completed !== true)
      .filter((cp) => Date.now() - cp.timestamp < MAX_CHECKPOINT_AGE_MS)
      .sort((a, b) => b.timestamp - a.timestamp);

    return files.slice(0, MAX_CHECKPOINTS);
  } catch (err) {
    _noteSwallowed("listActive", err);
    return [];
  }
}

// ── Internal helpers ─────────────────────────────────────────────

function _cleanupOldCheckpoints(dir) {
  try {
    const files = _listJsonByMtime(dir);

    // Delete expired
    const now = Date.now();
    for (const f of files) {
      if (now - f.mtime > MAX_CHECKPOINT_AGE_MS) {
        _safeDelete(f.path);
      }
    }

    // Enforce max count
    const remaining = files.filter((f) => now - f.mtime <= MAX_CHECKPOINT_AGE_MS);
    if (remaining.length > MAX_CHECKPOINTS) {
      for (let i = MAX_CHECKPOINTS; i < remaining.length; i++) {
        _safeDelete(remaining[i].path);
      }
    }
  } catch (err) {
    _noteSwallowed("_cleanupOldCheckpoints", err);
  }
}

function _safeDelete(fp) {
  try {
    fs.unlinkSync(fp);
  } catch (err) {
    _noteSwallowed("_safeDelete", err);
  }
}

module.exports = {
  save,
  loadLatest,
  clear,
  listActive,
  // bounded swallow trace — read by tests, never by production callers
  swallowedErrors: _swallowedErrors,
};
