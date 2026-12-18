/**
 * Smart Monitor — YOY Proactive AI
 *
 * Replaces the old hardcoded monitor executor.
 * Now: user-defined monitors → when condition evaluated → YAR.run() for analysis → alert.
 *
 * Design:
 *   1. User creates monitors in Proactive AI tab (e.g., "watch BTC price", "track keyword X")
 *   2. Each monitor has: id, type, query, condition, interval, active
 *   3. A timer fires each monitor at its interval
 *   4. When a monitor fires → builds prompt → YAR.run() evaluates → alerts if condition met
 *   5. Alerts delivered to chatroom via executionFn (which uses broadcastToDesktop)
 *
 * Monitor types:
 *   - "price"    — watch a price/number, alert when it crosses a threshold
 *   - "keyword"  — watch web/news for a keyword, alert when new results appear
 *   - "custom"   — user describes what to watch in plain English
 */

const crypto = require("crypto");
const logger = require('../logger.js');

// ── Module refs ───────────────────────────────────────────────────────────
let _config = null;
let _routineAgent = null;
let _executionFn = null;
let _ipcSend = null;
let _saveFn = null;
let _monitors = [];
const _timers = new Map(); // monitorId → intervalId
const _firstCheckTimers = new Map(); // monitorId → first-check timeoutId (must be cancellable)
const _lastResults = new Map(); // monitorId → last result content
const _runningChecks = new Set(); // monitorId → check currently in flight (overlap guard)

// ── Init ──────────────────────────────────────────────────────────────────

function initSmartMonitor({ config, routineAgent, toolExecutor, ipcSend, saveFn }) {
  _config = config || null;
  _routineAgent = routineAgent || null;
  _executionFn = routineAgent?._executionFn || toolExecutor || null;
  _ipcSend = ipcSend || null;
  _saveFn = saveFn || (() => {});

  // Load persisted monitors from config
  _monitors = _config?.proactive?.monitors || [];

  // Start all active monitors
  _monitors.filter((m) => m.active !== false).forEach((m) => _startMonitorTimer(m));

  logger.debug(`[SmartMonitor] Initialized — ${_monitors.length} monitors loaded`);
}

function stopSmartMonitor() {
  _timers.forEach((timer) => clearInterval(timer));
  _timers.clear();
  _firstCheckTimers.forEach((t) => clearTimeout(t));
  _firstCheckTimers.clear();
  // Full stop: results cache is in-memory only (never persisted), so dropping it
  // here prevents unbounded growth across stop/init cycles.
  _lastResults.clear();
  _runningChecks.clear();
  logger.debug("[SmartMonitor] All monitors stopped");
}

function updateMonitorConfig(config) {
  _config = config;
  const newMonitors = config?.proactive?.monitors || [];

  // Stop removed monitors
  _timers.forEach((timer, id) => {
    if (!newMonitors.find((m) => m.id === id)) {
      clearInterval(timer);
      _timers.delete(id);
      // Removed monitors must also lose their pending first-check and cached
      // result — otherwise a deleted monitor still fires one full LLM check
      // five minutes after deletion, and its cache entry leaks forever.
      _clearFirstCheck(id);
      _lastResults.delete(id);
    }
  });

  _monitors = newMonitors;
  // Start any new active monitors
  _monitors.filter((m) => m.active !== false && !_timers.has(m.id)).forEach((m) => _startMonitorTimer(m));
}

// ── CRUD ──────────────────────────────────────────────────────────────────

function addMonitor(opts) {
  const monitor = {
    id: crypto.randomUUID(),
    type: opts.type || "custom",
    label: opts.label || "Untitled Monitor",
    query: opts.query || opts.description || "",
    condition: opts.condition || "any-change",
    intervalMinutes: opts.intervalMinutes || 60,
    thresholdValue: opts.thresholdValue || null,
    active: opts.active !== false,
    createdAt: Date.now(),
    lastChecked: null,
    lastAlert: null,
  };

  _monitors.push(monitor);
  if (monitor.active) _startMonitorTimer(monitor);
  _persistMonitors();
  return monitor;
}

function removeMonitor(id) {
  const idx = _monitors.findIndex((m) => m.id === id);
  if (idx === -1) return { error: "Monitor not found" };

  const timer = _timers.get(id);
  if (timer) {
    clearInterval(timer);
    _timers.delete(id);
  }

  _clearFirstCheck(id);
  // Drop the cached result too — without this the entry stayed in the Map for
  // the process lifetime (in-memory only, never reclaimed).
  _lastResults.delete(id);
  _monitors.splice(idx, 1);
  _persistMonitors();
  return { success: true };
}

function toggleMonitor(id, active) {
  const monitor = _monitors.find((m) => m.id === id);
  if (!monitor) return { error: "Monitor not found" };

  monitor.active = active;
  if (active) {
    _startMonitorTimer(monitor);
  } else {
    const timer = _timers.get(id);
    if (timer) {
      clearInterval(timer);
      _timers.delete(id);
    }
    _clearFirstCheck(id);
  }
  _persistMonitors();
  return { success: true, active };
}

function listMonitors() {
  return _monitors.map((m) => ({
    id: m.id,
    type: m.type,
    label: m.label,
    query: m.query,
    condition: m.condition,
    intervalMinutes: m.intervalMinutes,
    active: m.active,
    lastChecked: m.lastChecked,
    lastAlert: m.lastAlert,
  }));
}

function getSmartMonitorStatus() {
  return {
    total: _monitors.length,
    active: _monitors.filter((m) => m.active).length,
    monitors: _monitors.map((m) => ({
      id: m.id,
      label: m.label,
      type: m.type,
      active: m.active,
      lastChecked: m.lastChecked,
    })),
  };
}

function cleanupExpired() {
  // Remove monitors that have been inactive for > 30 days
  const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const before = _monitors.length;
  _monitors = _monitors.filter((m) => m.active || !m.lastChecked || m.lastChecked > cutoff);
  const removed = before - _monitors.length;
  if (removed > 0) {
    // Drop the cache entries of the monitors just expired out — the Map keys
    // otherwise survive long after their monitors are gone.
    _lastResults.forEach((_v, id) => {
      if (!_monitors.some((m) => m.id === id)) _lastResults.delete(id);
    });
    _persistMonitors();
  }
  return { removed, remaining: _monitors.length };
}

// ── Monitor Execution ─────────────────────────────────────────────────────

/**
 * [W1110-A26] Guarded unref for module-armed timers.
 *
 * A monitor must still fire while YOY is alive, but neither handle may pin the
 * event loop: `smart-monitor.js` is required by node-only paths too (routine
 * agent boot in scripts/tests), where a live interval keeps the process alive
 * for the full interval after everyone else is done. Same guarded shape as the
 * scheduler health-family / A22 ws timers — truthiness + typeof, because fake
 * timers in vitest have no unref().
 */
function _armUnref(t) {
  if (t && typeof t.unref === "function") t.unref();
  return t;
}

function _startMonitorTimer(monitor) {
  if (_timers.has(monitor.id)) return;

  const intervalMs = (monitor.intervalMinutes || 60) * 60 * 1000;

  // [W1110-A26] Async timer callbacks were unguarded (census
  // `audit-timer-async-callback`: UNPROTECTED at both sites below). A libuv
  // timer cannot await its async callback, so ANY throw before
  // _runMonitorCheck's own try/finally — a null monitor, a future refactor
  // moving `monitor.lastChecked` out of the try — surfaced as an
  // unhandledRejection in the Electron main process, and the monitor went
  // silently dead with no diagnostic trail. Local top-level try/catch keeps the
  // invariant in the callback's own scope instead of depending on a callee.
  const timer = _armUnref(
    setInterval(async () => {
      try {
        await _runMonitorCheck(monitor);
      } catch (e) {
        console.warn(
          `[SmartMonitor] Interval check failed for "${monitor && monitor.label}":`,
          e && e.message ? e.message : String(e)
        );
      }
    }, intervalMs)
  );

  _timers.set(monitor.id, timer);

  _clearFirstCheck(monitor.id);
  // First check after 5 minutes (let YOY settle).
  // Tracked so stop/toggle-off/remove can cancel it — an untracked timeout kept
  // firing a full LLM check after the monitor was disabled or deleted.
  const firstCheck = _armUnref(
    setTimeout(async () => {
      // Settle-once: the handle is dropped BEFORE the check runs, so a re-arm
      // during the await can never race against a stale map entry.
      _firstCheckTimers.delete(monitor.id);
      try {
        await _runMonitorCheck(monitor);
      } catch (e) {
        console.warn(
          `[SmartMonitor] First-check failed for "${monitor && monitor.label}":`,
          e && e.message ? e.message : String(e)
        );
      }
    }, 5 * 60 * 1000)
  );
  _firstCheckTimers.set(monitor.id, firstCheck);
}

function _clearFirstCheck(id) {
  const t = _firstCheckTimers.get(id);
  if (t) {
    clearTimeout(t);
    _firstCheckTimers.delete(id);
  }
}

async function _runMonitorCheck(monitor) {
  if (!_executionFn) return;

  // Overlap guard: a monitor check is a full LLM round-trip (web search +
  // analysis — can take minutes). setInterval does not wait for it, so a slow
  // check used to overlap the next tick of the same monitor: doubled API
  // spend and a _lastResults write race between two in-flight generations.
  // Skip-and-log instead of piling up.
  if (_runningChecks.has(monitor.id)) {
    logger.debug(`[SmartMonitor] Skipping "${monitor.label}" — previous check still in flight`);
    return;
  }

  _runningChecks.add(monitor.id);
  try {
    monitor.lastChecked = Date.now();

    try {
      const prompt = _buildMonitorPrompt(monitor);
      const result = await _executionFn({
        id: `monitor-${monitor.id}-${Date.now()}`,
        task: prompt,
        prompt: prompt,
        type: "smart-monitor",
        label: `Monitor: ${monitor.label}`,
      });

      if (result?.content && !_isQuiet(result.content)) {
        monitor.lastAlert = Date.now();
        logger.debug(`[SmartMonitor] ✅ Alert for "${monitor.label}"`);
      } else {
        logger.debug(`[SmartMonitor] No change for "${monitor.label}"`);
      }

      // Zombie-write guard: if this monitor was removed while the check was
      // in flight, do not resurrect its cache entry.
      if (_monitors.some((m) => m.id === monitor.id)) {
        _lastResults.set(monitor.id, result?.content || "");
      }
    } catch (e) {
      console.warn(`[SmartMonitor] Check error for "${monitor.label}":`, e.message);
    }
  } finally {
    _runningChecks.delete(monitor.id);
  }
}

function _buildMonitorPrompt(monitor) {
  const timezone = _config?.timezone || "Australia/Sydney";
  const now = new Date().toLocaleString("en-AU", { timeZone: timezone });
  const lastResult = _lastResults.get(monitor.id) || "No previous check";

  let conditionInstruction = "";
  switch (monitor.condition) {
    case "below":
      conditionInstruction = `Alert ONLY if the value drops below ${monitor.thresholdValue}.`;
      break;
    case "above":
      conditionInstruction = `Alert ONLY if the value rises above ${monitor.thresholdValue}.`;
      break;
    case "any-change":
      conditionInstruction = "Alert if there is any significant change since the last check.";
      break;
    default:
      conditionInstruction = "Alert if the monitored condition is met or has changed significantly.";
  }

  return `You are checking a user-defined Smart Monitor.

MONITOR: "${monitor.label}"
TYPE: ${monitor.type}
QUERY: ${monitor.query}
CONDITION: ${conditionInstruction}
TIME: ${now}

PREVIOUS CHECK RESULT:
${lastResult}

INSTRUCTIONS:
- Use web_search to check the current status of: "${monitor.query}"
- Compare with the previous result above.
- ${conditionInstruction}
- If the condition is NOT met, respond with ONLY the word "QUIET".
- If the condition IS met, write a brief alert (1-2 sentences) describing what changed.
- Include the current value/status in your alert.`;
}

function _isQuiet(content) {
  return !content || content.trim().toUpperCase().startsWith("QUIET");
}

// ── Persistence ───────────────────────────────────────────────────────────

function _persistMonitors() {
  if (!_config) return;
  if (!_config.proactive) _config.proactive = {};
  _config.proactive.monitors = _monitors;
  try {
    _saveFn();
  } catch(_){if(global.YOY_DEBUG)console.warn('[catch]',_?.message?_.message:String(_).slice(0,80))}
}

// ── Export ────────────────────────────────────────────────────────────────
module.exports = {
  initSmartMonitor,
  stopSmartMonitor,
  updateMonitorConfig,
  addMonitor,
  removeMonitor,
  toggleMonitor,
  listMonitors,
  getSmartMonitorStatus,
  cleanupExpired,
};
