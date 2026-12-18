/**
 * recipe-readback.js — W5: learn-rung recipe read-back ("start higher next time").
 * ─────────────────────────────────────────────────────────────────────────────
 * W1 shipped the learn rung as a terminal feedback slot; W2 wired failure
 * patterns; this module completes the loop for SUCCESSES:
 *
 *   record()  — called by the orchestrator's learn handler / onSuccess hook
 *               after a VERIFIED success: which rung completed which request.
 *   suggest() — before the next run of the same task: which rung should we
 *               START at? (Skip proven-unnecessary lower rungs.)
 *
 * The store is a simple fingerprint -> {rung, wins, lastUsed} map:
 *   - fingerprint = action + normalised target (stable across runs)
 *   - a rung must win PROMOTE_AFTER wins before it becomes a start suggestion
 *     (one lucky success should not skip the cheaper rungs forever)
 *   - entries expire (default 14 days) — UI changes strand stale recipes
 *   - hard cap (default 200 fingerprints, LRU-evicted)
 *
 * Advisory only: suggestions seed `onlyRungs`/`skipRungs` — the ladder still
 * walks normally and a failed suggested start escalates as always.
 *
 * Pure module: persistence injected (load/save), no fs, no clock (injectable
 * now()) — fully unit-testable.
 *
 * License: YOY Proprietary
 */

"use strict";

const DEFAULTS = {
  PROMOTE_AFTER: 2, // wins required before suggest() returns the rung
  MAX_ENTRIES: 200,
  TTL_MS: 14 * 24 * 60 * 60 * 1000, // 14 days
};

// Bounded warn-once for advisory-store failures. A failing store is retried on
// every executor construction / first use, so an unbounded console.warn would
// flood the log. Module scope keeps the cap global; 8 codes is far above the
// number this module can ever emit.
const _REPORTED = new Set();
const _REPORT_CAP = 8;

/**
 * Only err.code / err.name may be published — never err.message, which can
 * embed absolute paths or user content.
 */
function _errKind(err) {
  return (err && (err.code || err.name)) || "Error";
}

/** Stable fingerprint for a request: action + normalised target/app. */
function fingerprintRequest(input) {
  const request = input && typeof input === "object" ? input : {};
  const action = String(request.action || "unknown").trim().toLowerCase();
  let target = "";
  if (typeof request.target === "string") target = request.target;
  else if (request.target && typeof request.target === "object") target = request.target.label || request.target.name || "";
  // D13-F001: consult `app` whenever the resolved target is still empty. The old
  // `else if` made this unreachable for object targets lacking label/name, so the
  // fingerprint collapsed to "action:" and distinct tasks shared one recipe.
  if (!target && typeof request.app === "string") target = request.app;
  target = String(target).trim().toLowerCase().replace(/\s+/g, " ").slice(0, 120);
  return `${action}:${target}`;
}

/**
 * @param {object} [deps]
 * @param {Function} [deps.load]   async () => entries object (default: empty)
 * @param {Function} [deps.save]   async (entries) => void (default: no-op)
 * @param {Function} [deps.now]    () => epoch ms (default: Date.now)
 * @param {object}   [deps.config] {PROMOTE_AFTER, MAX_ENTRIES, TTL_MS}
 */
function createRecipeReadback(deps = {}) {
  const load = typeof deps.load === "function" ? deps.load : async () => ({});
  const save = typeof deps.save === "function" ? deps.save : async () => {};
  const now = typeof deps.now === "function" ? deps.now : () => Date.now();
  const cfg = { ...DEFAULTS, ...(deps.config || {}) };

  let entries = null; // lazy-loaded store

  async function _ensureLoaded() {
    if (entries !== null) return;
    try {
      const loaded = await load();
      entries = loaded && typeof loaded === "object" && !Array.isArray(loaded) ? loaded : {};
    } catch (err) {
      // A corrupt/unreadable store is still treated as empty — never fatal — but
      // it must not be silent: losing every learned recipe is otherwise
      // indistinguishable from "nothing learned yet" (bottom-rung retries forever).
      if (!_REPORTED.has("recipe_store_load") && _REPORTED.size < _REPORT_CAP) {
        _REPORTED.add("recipe_store_load");
        console.warn(
          `[RecipeReadback] recipe_store_load failed (${_errKind(err)}) — learned recipes treated as empty`,
        );
      }
      entries = {};
    }
  }

  function _evictIfNeeded() {
    const keys = Object.keys(entries);
    if (keys.length <= cfg.MAX_ENTRIES) return;
    // LRU-evict by lastUsed
    keys
      .sort((a, b) => (entries[a].lastUsed || 0) - (entries[b].lastUsed || 0))
      .slice(0, keys.length - cfg.MAX_ENTRIES)
      .forEach((k) => delete entries[k]);
  }

  return {
    /**
     * Record a verified success. Called by the learn rung / onSuccess hook.
     * @param {{rung?: {key?: string}, request?: object}} ctx
     */
    async record(ctx) {
      const { rung, request } = ctx && typeof ctx === "object" ? ctx : {};
      const rungKey = rung && typeof rung.key === "string" ? rung.key : null;
      if (!rungKey) return false;
      await _ensureLoaded();
      try {
        const fp = fingerprintRequest(request);
        const ts = now();
        const cur = entries[fp];
        if (cur && cur.rung === rungKey && ts - (cur.lastUsed || 0) <= cfg.TTL_MS) {
          cur.wins = (cur.wins || 0) + 1;
          cur.lastUsed = ts;
        } else {
          // new task, or rung changed, or entry expired — restart the count
          entries[fp] = { rung: rungKey, wins: 1, lastUsed: ts };
        }
        _evictIfNeeded();
        await save(entries);
        return true;
      } catch (_) {
        return false; // recipes must never break a success
      }
    },

    /**
     * Which rung should this request START at? null = walk from the bottom.
     * @param {object} request
     * @returns {Promise<string|null>} rung key or null
     */
    async suggest(request) {
      await _ensureLoaded();
      try {
        const fp = fingerprintRequest(request);
        const e = entries[fp];
        if (!e || typeof e.rung !== "string") return null;
        if ((e.wins || 0) < cfg.PROMOTE_AFTER) return null;
        if (now() - (e.lastUsed || 0) > cfg.TTL_MS) return null; // expired
        return e.rung;
      } catch (_) {
        return null;
      }
    },

    /** Full entry for diagnostics. */
    async entryFor(request) {
      await _ensureLoaded();
      return entries[fingerprintRequest(request)] || null;
    },

    /** Forget a task's recipe (a caller that finds the suggestion stale). */
    async forget(request) {
      await _ensureLoaded();
      try {
        delete entries[fingerprintRequest(request)];
        await save(entries);
        return true;
      } catch (_) {
        return false;
      }
    },

    /** Test helper: reset the lazy store. */
    async _reset() {
      entries = {};
    },
  };
}

module.exports = { createRecipeReadback, fingerprintRequest, DEFAULTS };
