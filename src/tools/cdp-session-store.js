/**
 * [R2 2026-10-17 SELF-HEALING SESSION STORE] Grace Roy R1–R5 handoff.
 *
 * Boss pain: 795 lessons mention chrome-login. CDP attach/relaunch cycles lose
 * tabs and there is NO memory of which origins were logged in — after a Chrome
 * crash or profile switch the agent re-hits login walls it had already beaten.
 *
 * This module is a presentation-layer memory ONLY (engine control flow untouched):
 *   - records per-origin login-state markers (from detectLoginWall results)
 *   - records attach outcomes (ok / error / mode)
 *   - serves self-heal hints: "this origin was logged-in via real profile" →
 *     skip straight to W30 escalation; "last attach failed with tabs open" →
 *     open a NEW tab instead of reusing stale target ids.
 *
 * Storage: <data>/cdp-session-store.json — atomic write (tmp → fsync → rename),
 * .bak rotation, survives restarts. No secrets stored (no cookies/tokens —
 * only origin + boolean markers).
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const logger = require("../runtime/logger.js");
const { writeJsonAtomicSync } = require("../runtime/util/atomic-write.js");

let _storePath = null;
const MAX_ORIGINS = 200; // cap — LRU-trim oldest lastSeen

// [debt 2026-11-13] ONE owner of failure accounting — replaces 4 hand-rolled
// "counter + warn-once flag" blocks and the duplicate persist/atomicWrite pair.
// n = occurrences, warned = its one line was already emitted.
const _failures = {
  pathFallback: { n: 0, warned: false }, // data-dir path resolution → os.tmpdir()
  corruptLoad: { n: 0, warned: false }, // store unreadable or parsed non-object
  missingLoad: { n: 0, warned: false }, // ENOENT = absence, never warned
  persist: { n: 0, warned: false }, // atomic write failed
  rotation: { n: 0, warned: false }, // .bak rotation failed
};

const _msg = (e) => (e && e.message ? e.message : e);

// Count a failure; return true only the FIRST time (caller emits one line then).
function _noteFailure(kind) {
  const f = _failures[kind];
  f.n += 1;
  if (f.warned) return false;
  f.warned = true;
  return true;
}

function storePath() {
  if (_storePath) return _storePath;
  try {
    const { getPath } = require("../runtime/paths");
    const base = getPath("data");
    if (base) _storePath = path.join(base, "cdp-session-store.json");
  } catch (err) {
    // fall through — tmpdir fallback (counted so data-dir regressions stay visible)
    if (_noteFailure("pathFallback"))
      console.warn(
        `[cdp-session-store] data-dir path resolution failed — falling back to os.tmpdir() (${_msg(err)}); further failures counted silently.`,
      );
  }
  if (!_storePath) _storePath = path.join(os.tmpdir(), "yoy-cdp-session-store.json");
  return _storePath;
}

// Test hook: point the store at a temp dir.
function _setStorePathForTests(p) {
  _storePath = p;
}

// Corrupt/unreadable store is ONE class reached from two sites (parsed non-object;
// read/parse threw) — one message owner so the two can never drift apart.
function _corruptStore(detail) {
  if (_noteFailure("corruptLoad"))
    console.warn(
      `[cdp-session-store] store read/parse failed — file corrupt/unreadable, starting fresh store (${detail}); further failures counted silently.`,
    );
}

function _load() {
  try {
    const j = JSON.parse(fs.readFileSync(storePath(), "utf8"));
    if (j && typeof j === "object") return j;
    _corruptStore("not a JSON object");
  } catch (err) {
    // [LaneB #1485] ENOENT is expected on first run: absence != failure — counted, never warned
    if (err && err.code === "ENOENT") _noteFailure("missingLoad");
    else _corruptStore(_msg(err));
  }
  return { version: 1, origins: {}, lastSession: null }; // fail-open: fresh store
}

function _atomicWrite(obj) {
  const p = storePath();
  try {
    // rotate previous good copy to .bak before replacing (best-effort, but counted)
    try {
      if (fs.existsSync(p)) fs.copyFileSync(p, p + ".bak");
    } catch (e) {
      if (_noteFailure("rotation")) logger.warn(`[cdp-session-store] .bak rotation failed: ${_msg(e)}`);
    }
    // FIXED `${p}.tmp` collided across concurrent saves; the owner mints the name now.
    writeJsonAtomicSync(p, obj, 2, { fsync: true, mkdir: false });
  } catch (err) {
    // First failure is loud (both lines pinned); later ones counted only.
    if (_noteFailure("persist")) {
      console.warn(
        `[cdp-session-store] atomic write failed — session/login markers NOT persisted (${_msg(err)}); further failures counted silently.`,
      );
      logger.warn(`[cdp-session-store] persist failed (path=${p}): ${_msg(err)}`);
    }
  }
}

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch (_) {
    return null; // not a URL — contract, not a failure
  }
}

/** Record an attach/launch outcome. meta: { profileMode, tabs } */
function recordAttach(result, meta = {}) {
  const store = _load();
  store.lastSession = {
    at: new Date().toISOString(),
    ok: !!(result && result.ok),
    alreadyRunning: !!(result && result.alreadyRunning),
    error: result && result.error ? String(result.error).slice(0, 200) : null,
    profileMode: meta.profileMode || null,
    tabs: typeof meta.tabs === "number" ? meta.tabs : null,
  };
  _atomicWrite(store);
  return store.lastSession;
}

/** Record a login-state marker for an origin. extra: { via } */
function recordOrigin(url, loginOk, extra = {}) {
  const org = originOf(url);
  if (!org) return;
  const store = _load();
  const prev = store.origins[org] || {};
  store.origins[org] = {
    origin: org,
    loginOk: !!loginOk,
    lastSeen: new Date().toISOString(),
    timesSeen: (prev.timesSeen || 0) + 1,
    lastLoginOk: typeof prev.loginOk === "boolean" ? prev.loginOk : null,
    via: extra.via || prev.via || null,
    // [IdentityCard W2 2026-10-23] additive: account identity rides the same
    // atomic LRU store (null-safe, ignored by older readers)
    account: extra.account || prev.account || null,
  };
  // LRU-trim oldest lastSeen when over cap
  const keys = Object.keys(store.origins);
  if (keys.length > MAX_ORIGINS) {
    keys
      .sort((a, b) => (store.origins[a].lastSeen || "").localeCompare(store.origins[b].lastSeen || ""))
      .slice(0, keys.length - MAX_ORIGINS)
      .forEach((k) => delete store.origins[k]);
  }
  _atomicWrite(store);
  // [usr 2026-12-22] remember WHERE we already worked in the browser so the
  // next session does not start blind (bounded ledger; never stores secrets).
  try {
    const acct = store.origins[org] && store.origins[org].account;
    require("../runtime/sdk/browser-activity").record({
      site: org,
      account: acct || "",
      what: loginOk ? "logged in" : "visited",
      outcome: loginOk ? "logged-in" : "login-wall",
    });
  } catch (e) {
    // fail-open: activity memory must never break navigation
    if (typeof process !== "undefined" && process.env && process.env.YOY_DEBUG_USR) {
      console.debug("[cdp-session-store] browser-activity skipped:", (e && e.message) || e);
    }
  }
}

/** Login history for one origin (null if unknown). */
function getOriginHistory(url) {
  const org = originOf(url);
  if (!org) return null;
  const store = _load();
  return store.origins[org] || null;
}

/** Last attach session (null if never). */
function lastState() {
  return _load().lastSession || null;
}

/**
 * Self-heal hints for the current situation:
 *  - hadTabsOpen: last attach had tabs → prefer NEW tab over stale target reuse
 *  - previouslyLoggedInHere(url): origin was loginOk → eligible for W30 fast-path
 *  - lastAttachFailed: last attach errored → expect stale targets, verify first
 */
function selfHealHints(url) {
  const last = lastState();
  const org = getOriginHistory(url);
  return {
    lastAttachFailed: !!(last && last.ok === false),
    hadTabsOpen: !!(last && typeof last.tabs === "number" && last.tabs > 0),
    previouslyLoggedInHere: !!(org && org.loginOk),
    previouslyLoggedInVia: org && org.loginOk ? org.via : null,
  };
}

module.exports = {
  recordAttach,
  recordOrigin,
  getOriginHistory,
  lastState,
  selfHealHints,
  originOf,
  _setStorePathForTests,
  _load,
  // Canonical seam — exact shape pinned by laneb-cdp-session-silent-catch.test.js.
  __laneBCounters: () => {
    const c = {
      pathFallback: _failures.pathFallback.n,
      corruptLoad: _failures.corruptLoad.n,
      atomicWrite: _failures.persist.n,
    };
    // [LaneB #1485 merge] alias keys for the recovery pin — non-enumerable so
    // Object.keys() above stays exactly the canonical 3.
    Object.defineProperties(c, {
      storeLoadMissing: { get: () => _failures.missingLoad.n, enumerable: false },
      storeLoadCorrupt: { get: () => _failures.corruptLoad.n, enumerable: false },
      atomicWriteFailed: { get: () => _failures.persist.n, enumerable: false },
      bakRotateFailed: { get: () => _failures.rotation.n, enumerable: false },
    });
    return c;
  },
  // [LaneB #1485 merge] additive test seam — resets counters + warn-once flags
  __laneBResetForTests: () => {
    for (const f of Object.values(_failures)) {
      f.n = 0;
      f.warned = false;
    }
  },
  __laneBStats, // [Lane B b37] pin-test visibility seam
};

// [Lane B b37] visibility seam for pin tests
function __laneBStats() {
  return { persistFailCount: _failures.persist.n, rotationFailCount: _failures.rotation.n };
}
