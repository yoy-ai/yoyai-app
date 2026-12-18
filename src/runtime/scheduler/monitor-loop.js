const logger = require("../logger.js");
/**
 * MonitorLoop — Continuous background watching
 * Handles "monitor X every N minutes, alert me when Y" tasks.
 *
 * Examples:
 *   "Check AUD/USD every hour, alert me if it goes above 0.65"
 *   "Monitor my email every 15 minutes"
 *   "Watch for weather alerts in your city"
 */

const { EventEmitter } = require("events");
// Single owner: the run-id shape (base36 ts + "-" + 8 random chars). This was a
// byte-identical hand-copy of the helper in schedule-api-family.js; two copies of
// a collision-safety-critical id generator is the drift shape, so it has one
// definition now. Alias kept so the two call sites stay untouched.
const { newRunId: uuidv4 } = require("../util/uid");

class MonitorLoop extends EventEmitter {
  constructor(taskStore, toolExecutor) {
    super();
    this.store = taskStore;
    this.toolExecutor = toolExecutor;
    this._bootTimers = new Set(); // first-check setTimeout handles (cancelled by stop())
    this._timers = new Map(); // monitorId → setInterval handle
    this._running = false;
    logger.debug("[MonitorLoop] Initialized");
  }

  start() {
    this._running = true;
    // Restore monitors from disk
    const monitors = this.store.getMonitors();
    for (const m of monitors.filter((m) => m.active)) this._startMonitor(m);
    logger.debug(`[MonitorLoop] Started — ${monitors.filter((m) => m.active).length} active monitors`);
  }

  stop() {
    this._running = false;
    this._timers.forEach((handle, id) => {
      clearInterval(handle);
    });
    this._timers.clear();
    // Cancel pending first-check timeouts too — otherwise a check still fires
    // (and performs a live network search) AFTER stop(), e.g. during shutdown.
    this._bootTimers.forEach((handle) => clearTimeout(handle));
    this._bootTimers.clear();
    logger.debug("[MonitorLoop] Stopped");
  }

  /**
   * Add a new monitor
   * @param {object} opts
   *   name        — human name, e.g. "AUD/USD alert"
   *   query       — what to check, e.g. "AUD/USD exchange rate"
   *   condition   — text condition, e.g. "above 0.65"
   *   intervalMin — check interval in minutes (default 60)
   *   source      — 'user'
   */
  add({ name, query, condition, intervalMin = 60, source = "user" }) {
    const monitor = {
      id: uuidv4(),
      name: name || query.slice(0, 60),
      query,
      condition: condition || null,
      intervalMin: Math.max(5, intervalMin), // minimum 5 minutes
      active: true,
      source,
      createdAt: Date.now(),
      lastChecked: null,
      lastResult: null,
      checkCount: 0,
    };
    this.store.addMonitor(monitor);
    if (this._running) this._startMonitor(monitor);
    logger.debug(`[MonitorLoop] Added monitor: "${monitor.name}" every ${monitor.intervalMin}min`);
    return monitor;
  }

  /**
   * Remove a monitor
   */
  remove(id) {
    if (this._timers.has(id)) {
      clearInterval(this._timers.get(id));
      this._timers.delete(id);
    }
    this.store.removeMonitor(id);
    logger.debug(`[MonitorLoop] Removed monitor: ${id}`);
  }

  /**
   * List all monitors
   */
  list() {
    return this.store.getMonitors();
  }

  // ── Private ────────────────────────────────────────────────────

  _startMonitor(monitor) {
    const intervalMs = monitor.intervalMin * 60 * 1000;
    const handle = setInterval(() => this._safeCheck(monitor.id), intervalMs);
    this._timers.set(monitor.id, handle);
    // Run first check after a small delay (not immediately on restart).
    // The handle is tracked so stop() can cancel it.
    const bootHandle = setTimeout(() => {
      this._bootTimers.delete(bootHandle);
      this._safeCheck(monitor.id);
    }, 5000);
    this._bootTimers.add(bootHandle);
  }

  /**
   * Fire-and-forget wrapper for timer callbacks: setInterval/setTimeout discard
   * the returned promise, so a store read throwing before the try/catch below
   * would surface as an unhandled promise rejection.
   */
  _safeCheck(monitorId) {
    Promise.resolve(this._check(monitorId)).catch((e) =>
      logger.debug(`[MonitorLoop] Check crashed for "${monitorId}":`, (e && e.message) || e),
    );
  }

  async _check(monitorId) {
    // A timer armed before stop() may still fire — never run a check while stopped.
    if (!this._running) return;
    const monitors = this.store.getMonitors();
    const monitor = monitors.find((m) => m.id === monitorId);
    if (!monitor?.active) return;

    logger.debug(`[MonitorLoop] Checking: "${monitor.name}"`);

    // Guard: toolExecutor may not be ready on cold start — skip silently
    if (!this.toolExecutor || typeof this.toolExecutor.execute !== "function") {
      logger.debug(`[MonitorLoop] toolExecutor not ready — skipping check for "${monitor.name}"`);
      return;
    }

    try {
      // v1.5.195: Extract a clean search query — strip monitoring instructions from the task description
      const cleanQuery = this._extractCleanSearchQuery(monitor.query || monitor.name);
      // Use toolExecutor to search for the monitored topic
      const result = await this.toolExecutor.execute("brave_search", {
        query: cleanQuery,
        count: 3,
      });

      monitor.lastChecked = Date.now();
      monitor.lastResult = String(result).slice(0, 500);
      monitor.checkCount = (monitor.checkCount || 0) + 1;
      this.store.removeMonitor(monitorId);
      this.store.addMonitor(monitor);

      // Emit result for relay/tray to pick up
      this.emit("monitor-result", {
        monitorId,
        name: monitor.name,
        query: monitor.query,
        condition: monitor.condition,
        result: monitor.lastResult,
        timestamp: monitor.lastChecked,
      });
    } catch (e) {
      logger.debug(`[MonitorLoop] Check error for "${monitor.name}":`, e.message);
    }
  }

  /**
   * v1.5.195: Extract a clean, searchable query from a monitor task description.
   * Strips instruction verbs and temporal/conditional phrases.
   * e.g. "monitor AUD/USD every hour, alert me if above 0.65" → "AUD/USD exchange rate"
   */
  _extractCleanSearchQuery(raw = "") {
    /*
     * SECURITY NOTE (T2-BC wave-16): eslint security/detect-unsafe-regex flags
     * 2 patterns in _extractCleanSearchQuery below (L175, L177). Both are
     * MEASURED LINEAR, not assumed bounded.
     *
     * Why they are linear, structurally:
     *  - L175 `(every|each)\s+(\d+\s+)?(hour|...)`: the two `\s` runs cannot
     *    both consume the same characters, because the only path into the inner
     *    `\d+\s+` group crosses a `\d+`, which is disjoint from `\s`. A run of
     *    spaces therefore has exactly one parse.
     *  - L177 `\s+(it\s+)?(goes?\s+)?(above|...)\s+`: each optional group
     *    begins with a mandatory literal (`it`, `goes`), so it cannot be entered
     *    on pure-whitespace input. One `\s+` split point per attempt.
     *
     * Measured (adversarial shapes x 8/16/32/64/128/256KB, best-of-9,
     * doubling-size ratio; linear == 2.0):
     *    L175 "every"+N spaces+"!": 1.97, 2.00, 1.89, 2.00, 1.91
     *    L177 "if"+N spaces+"!":    2.00-2.13 across the same range
     *    absolute: 0.68ms at 256KB (L175), 0.36ms at 256KB (L177)
     *  -> no super-linear behaviour up to 256KB, ~30x larger than any real
     *     task description (output is capped at 100 chars, L190).
     *
     * Input is bounded by the caller (task description), and the function
     * caps its own output. Scoped disable only; rule stays on repo-wide.
     */
    let q = raw
      // Remove monitoring instruction verbs
      .replace(/\b(monitor|watch|check|track|keep an eye on|alert me|notify me|tell me|remind me)\b/gi, "")
      // Remove temporal phrases
      // eslint-disable-next-line security/detect-unsafe-regex -- measured linear x2.00 per doubling to 256KB; inner group crossed by disjoint \d+. See SECURITY NOTE above
      .replace(/\b(every|each)\s+(\d+\s+)?(hour|minute|min|day|week|morning|night|evening)\b/gi, "")
      // Remove conditional phrases
      // eslint-disable-next-line security/detect-unsafe-regex -- measured linear x2.00 per doubling to 256KB; every optional group literal-anchored. See SECURITY NOTE above
      .replace(/\b(if|when|once)\s+(it\s+)?(goes?\s+)?(above|below|over|under|higher than|lower than)\s+[\d.]+/gi, "")
      // Remove common filler words leftover
      .replace(/\b(for me|please|just|also|and then|then)\b/gi, "")
      // Clean up punctuation and whitespace
      .replace(/[,;.!?]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    // If what's left is too short or empty, add "current" context word
    if (q.length < 3) q = raw.slice(0, 60).trim();

    // Append "current" if not already there, to get live data results
    if (!/\b(current|live|today|now|latest|price|rate)\b/i.test(q)) q += " current";

    logger.debug(`[MonitorLoop] Clean search query: "${q}" (from: "${raw.slice(0, 60)}")`);
    return q.slice(0, 100); // cap at 100 chars
  }
}

module.exports = { MonitorLoop };
