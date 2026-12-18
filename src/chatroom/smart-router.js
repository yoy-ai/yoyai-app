const logger = require("../runtime/logger.js");
const { createHash } = require("node:crypto");
// [2026-11-30 dispatch] priorityList entries are provider:ordinal, not raw apiKeys indices.
// One shared resolver, also loaded by the renderer, so the two sides cannot drift.
const PriorityList = require("../shared/priority-list-resolver.js");

/**
 * Normalise whatever reached the router into a key ARRAY.
 *
 * [2026-11-21 15:30 launch-backlog row 330] resolve() used to guard with `if (!Array.isArray(apiKeys)) return
 * { orderedKeys: apiKeys || [] }` — it DETECTED the wrong shape and then passed it straight through, so every
 * downstream `allKeys.map(...)` died with "allKeys.map is not a function" and chat stopped working after a restart.
 * A guard that returns the value it just rejected is not a guard; and the legacy object-map shape has to be converted,
 * not dropped.
 */
function asKeyArray(apiKeys) {
  if (Array.isArray(apiKeys)) return apiKeys;
  if (apiKeys && typeof apiKeys === "object") {
    if (Array.isArray(apiKeys.keys)) return apiKeys.keys;
    if (Array.isArray(apiKeys.apiKeys)) return apiKeys.apiKeys;
    const entries = Object.entries(apiKeys).filter(([, v]) => v && typeof v === "object" && !Array.isArray(v));
    if (entries.length) {
      logger.warn(
        `[SmartRouter] apiKeys arrived as an object map (${entries.length} entr${entries.length === 1 ? "y" : "ies"}) — converted to an array. The config should hold a list; this is a compatibility path, not a normal shape.`,
      );
      return entries.map(([id, v]) => ({ id, ...v }));
    }
  }
  if (apiKeys != null) {
    logger.warn(`[SmartRouter] apiKeys was ${typeof apiKeys} — treating as no keys instead of throwing downstream`);
  }
  return [];
}
/**
 * SmartRouter — Multi-preference model routing with failover + auto-recovery
 *
 * Reads routing.priorityList from config (format: "provider:keyIndex")
 * and returns apiKeys sorted so apiKeys[0] = user's highest-priority available model.
 *
 * Failover: a failing route is benched and skipped for a bounded window.
 * Return-to-preferred: the timer re-enables benched routes (default 1 min).
 */

class SmartRouter {
  constructor() {
    /** @type {Map<string, { failCount: number, benchUntil: number }>} */
    this._benched = new Map(); // key: routeKey (e.g. "anthropic:4")
    this._recoveryTimer = null;
    /** 2026-09-18 (Brian, P1): APIHealthMonitor ref for circuit-breaker aware routing */
    this._healthMonitor = null;
    this._MAX_FAIL_BACKOFF_MS = 30 * 60 * 1000; // 30 min max backoff
  }

  /**
   * Resolve the ordered key list given the full apiKeys array and routing config.
   * @param {Array} apiKeys  — full apiKeys from config (unordered)
   * @param {Object} routing — routing config (priorityList, autoFailover, returnToPreferred)
   * @returns {{ orderedKeys: Array, activeRouteKey: string, reason: string }}
   */
  resolve(apiKeys, routing = {}) {
    const priorityList = routing.priorityList || [];
    apiKeys = asKeyArray(apiKeys);

    if (apiKeys.length === 0) {
      return { orderedKeys: [], activeRouteKey: "none", reason: "no-keys" };
    }

    if (priorityList.length === 0) {
      return this._resolveWithoutPriorityList(apiKeys, routing);
    }

    // autoFailover defaults true; only an explicit false disables it.
    const resolved = this._collectRoutable(apiKeys, priorityList, Date.now(), routing.autoFailover !== false);

    if (resolved.length === 0) {
      return this._benchExhaustedResult(apiKeys);
    }

    const healthSunk = this._sinkCoolingKeys(resolved);
    const active = resolved[0];

    return {
      orderedKeys: resolved.map((r) => r.keyEntry),
      activeRouteKey: active.routeKey,
      reason: (this._benched.size > 0 ? "priority-with-failover" : "priority") + (healthSunk > 0 ? "+health" : ""),
    };
  }

  /**
   * Single owner for the "no priorityList" ladder: task1=local, task1=<provider:idx>,
   * then plain original order. Extracted verbatim from resolve() — same order of
   * checks, same reason strings, same debug lines.
   */
  _resolveWithoutPriorityList(apiKeys, routing) {
    const task1 = routing.task1;
    if (task1 === "local") {
      logger.debug("[SmartRouter] task1=local — YAR will route to local Qwen (cloud keys ignored)");
      return { orderedKeys: apiKeys, activeRouteKey: "local", reason: "user-prefers-local" };
    }
    if (task1 && task1 !== "auto") {
      const [, idxStr] = task1.split(":");
      const idx = parseInt(idxStr, 10);
      const preferred = Number.isFinite(idx) ? apiKeys[idx] : null;
      if (preferred?.key) {
        const reordered = [preferred, ...apiKeys.filter((_, i) => i !== idx)];
        logger.debug(`[SmartRouter] task1 route: ${task1} → ${preferred.provider}/${preferred.model || "default"}`);
        return { orderedKeys: reordered, activeRouteKey: this._routeKey(preferred, idx), reason: "task1-preference" };
      }
    }
    // No usable preference — use keys as-is (original order)
    return { orderedKeys: apiKeys, activeRouteKey: this._routeKey(apiKeys[0], 0), reason: "no-priority-list" };
  }

  /**
   * Single owner for building the routable list: listed routes first (bench-filtered),
   * then every key not named in priorityList at the tail.
   */
  _collectRoutable(apiKeys, priorityList, now, autoFailover) {
    const resolved = this._listedRoutes(priorityList, apiKeys, now, autoFailover);
    this._appendUnlistedRoutes(resolved, apiKeys, this._namedIndices(priorityList, apiKeys));
    return resolved;
  }

  /**
   * Global indices of every key the list actually NAMES.
   *
   * [2026-11-30 dispatch: "the routing list is read as numbers, and the provider name in it is
   * decoration"] This set is built from the RESOLVER, not from the entry's digits. An entry
   * "deepseek:4" names the DeepSeek key — apiKeys[4] is therefore still UNLISTED and belongs at the
   * tail. Building this set from digits (the old behaviour) would both hide a real routable key and
   * silently treat the wrong key as "named".
   */
  _namedIndices(priorityList, apiKeys) {
    const named = new Set();
    for (const hit of PriorityList.resolveList(priorityList, apiKeys)) named.add(hit.index);
    return named;
  }

  /** Priority-list entries in declared order, skipping benched routes unless autoFailover is off. */
  _listedRoutes(priorityList, apiKeys, now, autoFailover) {
    const resolved = [];
    // [2026-12-07 Grace] List-aware resolution: the list's format (global index vs provider ordinal) is
    // decided once for the whole list by the shared resolver, and a key an earlier entry named is never
    // handed out twice. Per-entry resolution named one zai key twice, pushed her first zai key to the
    // TAIL as "unlisted", and so ranked the order the user never chose — with one fallback missing.
    for (const { hit } of PriorityList.resolveListDetailed(Array.isArray(priorityList) ? priorityList : [], apiKeys)) {
      // An entry is "provider:N" = the Nth key BELONGING TO THAT PROVIDER (shared resolver, the same
      // owner the renderer uses). Before 2026-11-30 this was parseInt() on the digits alone, so
      // "deepseek:4" silently became apiKeys[4] — a zai-coding key — and the declared DeepSeek
      // fallback never existed in the ranked order. That is how long turns died at the tail.
      if (hit.debug) logger.debug(`[SmartRouter] ${hit.debug}`);
      if (hit.index < 0 || !hit.key?.key) continue; // provider has no keys — skip, never borrow

      const idx = hit.index;
      const keyEntry = hit.key;
      const routeKey = this._routeKey(keyEntry, idx);
      const benchInfo = this._benched.get(routeKey);
      const isBenched = benchInfo && benchInfo.benchUntil > now;

      // A benched route sits this turn out — UNLESS autoFailover is off, in which
      // case it still takes the turn. Both arms pushed a byte-identical object, so
      // this is one push, not two (sonarjs/no-duplicated-branches).
      if (!isBenched || !autoFailover) resolved.push({ routeKey, keyEntry, idx });
    }
    return resolved;
  }

  /** Any keys not named in priorityList go at the tail (in apiKeys order). */
  _appendUnlistedRoutes(resolved, apiKeys, namedIndices) {
    for (let i = 0; i < apiKeys.length; i++) {
      if (!namedIndices.has(i) && apiKeys[i]?.key) {
        resolved.push({ routeKey: this._routeKey(apiKeys[i], i), keyEntry: apiKeys[i], idx: i });
      }
    }
  }

  /** Every route benched: first available key takes the turn, else an explicit no-route answer. */
  _benchExhaustedResult(apiKeys) {
    const spare = apiKeys.find((k) => k?.key);
    if (spare) {
      logger.debug("[SmartRouter] All preferred routes benched — first available key takes the turn");
      return {
        orderedKeys: [spare, ...apiKeys.filter((k) => k !== spare)],
        activeRouteKey: "spare-key",
        reason: "bench-exhausted",
      };
    }
    return { orderedKeys: apiKeys, activeRouteKey: "none", reason: "bench-exhausted-no-spare" };
  }

  /**
   * Unify with APIHealthMonitor circuit state: keys the monitor marked DEAD/HALF_OPEN
   * sink to the END of the order (stable partition — never dropped).
   * Returns how many keys were sunk.
   */
  _sinkCoolingKeys(resolved) {
    if (!this._healthMonitor || typeof this._healthMonitor.isCoolingDown !== "function") return 0;

    const viable = [];
    const cooling = [];
    for (const r of resolved) {
      (this._isCoolingDown(r) ? cooling : viable).push(r);
    }
    if (cooling.length === 0 || viable.length === 0) return 0;

    resolved.length = 0;
    resolved.push(...viable, ...cooling);
    const healthSunk = cooling.length;
    logger.debug("[SmartRouter] " + healthSunk + " key(s) with open circuit sunk to end (monitor state)");
    return healthSunk;
  }

  /**
   * Single owner for the optional monitor probe. Best-effort: a throwing
   * isCoolingDown() must not sink healthy keys, but leave a debug trail so an
   * interface breach is diagnosable.
   */
  _isCoolingDown(route) {
    let down = false;
    try {
      down = this._healthMonitor.isCoolingDown(route.keyEntry) === true;
    } catch (err) {
      // best-effort: monitor probe is optional — a throwing isCoolingDown() must not
      // sink healthy keys, but leave a debug trail so an interface breach is diagnosable
      logger.debug(
        `[SmartRouter] isCoolingDown() threw for ${route.routeKey} — treating as viable (${err?.message || "unknown"})`,
      );
      down = false;
    }
    return down;
  }

  /**
   * Record a successful call on a route — clear its benched state.
   * @param {string} routeKey — e.g. "anthropic:4"
   */
  recordSuccess(routeKey) {
    if (!routeKey) return;
    if (this._benched.has(routeKey)) {
      logger.debug(`[SmartRouter] ✅ Route recovered: ${routeKey}`);
      this._benched.delete(routeKey);
    }
  }

  /**
   * Record a failed call on a route — bench it with exponential backoff.
   * @param {string} routeKey — e.g. "anthropic:4"
   */
  recordFailure(routeKey) {
    if (!routeKey) return;
    const existing = this._benched.get(routeKey) || { failCount: 0, benchUntil: 0 };
    const failCount = existing.failCount + 1;
    // Exponential backoff: 1min → 2min → 4min → 8min → 16min → 30min cap
    // base 1min (was 3min): benched windows stay short
    const backoffMs = Math.min(1 * 60 * 1000 * 2 ** (failCount - 1), this._MAX_FAIL_BACKOFF_MS);
    this._benched.set(routeKey, { failCount, benchUntil: Date.now() + backoffMs });
    logger.debug(
      `[SmartRouter] ⚠️ Route benched: ${routeKey} (fail #${failCount}, back in ${Math.round(backoffMs / 60000)}min)`,
    );
  }

  /**
   * Start periodic recovery timer — re-enables benched routes.
   * @param {Function} onRecovery — callback with list of recovered routeKeys
   * @param {number} intervalMs — check interval (default 1 min)
   */
  startRecoveryTimer(onRecovery, intervalMs = 1 * 60 * 1000) {
    if (this._recoveryTimer) clearInterval(this._recoveryTimer);
    this._recoveryTimer = setInterval(() => {
      const now = Date.now();
      const recovered = [];
      for (const [routeKey, info] of this._benched.entries()) {
        if (info.benchUntil <= now) {
          this._benched.delete(routeKey);
          recovered.push(routeKey);
        }
      }
      if (recovered.length > 0 && typeof onRecovery === "function") {
        onRecovery(recovered);
      }
    }, intervalMs);
    if (this._recoveryTimer.unref) this._recoveryTimer.unref(); // don't keep Node alive
  }

  stopRecoveryTimer() {
    if (this._recoveryTimer) {
      clearInterval(this._recoveryTimer);
      this._recoveryTimer = null;
    }
  }

  /**
   * 2026-09-18 (Brian, P1): inject the APIHealthMonitor so key ordering can consult
   * real circuit-breaker state. Optional - if never called, behaviour is unchanged.
   */
  setHealthMonitor(monitor) {
    this._healthMonitor = monitor || null;
  }

  _routeKey(keyEntry, idx) {
    if (!keyEntry) return `unknown:${idx}`;
    const provider = keyEntry.provider || "unknown";
    // 2026-09-09: fingerprint must match APIHealthMonitor._keyId so
    // reportFailure/reportSuccess hit the same state entry the UI shows.
    // Identity stays position-independent (apiKeys get reordered every turn —
    // an index-embedded id would detach health state from the physical key).
    const tail = (keyEntry.key || "").slice(-12);
    const fp = createHash("sha256")
      .update(provider + ":" + tail)
      .digest("hex")
      .slice(0, 8);
    return `${provider}:${fp}`;
  }
}

module.exports = { SmartRouter };
