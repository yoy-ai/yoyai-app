/**
 * calendar-sync-background.js
 *
 * Periodic background refresh for the Calendar/Drive incremental mirror.
 *
 * WHY THIS EXISTS
 *   #5359/#5365 wired a read-through cache over the incremental sync engine and
 *   #5369 exposed `sync_now` for the agent. Both only refresh the mirror when a
 *   TOOL CALL happens — so a user who hasn't asked anything for hours gets a
 *   stale (or empty) mirror and the cache saves nothing on the first question.
 *   This module adds the missing trigger: a lightweight, LLM-free timer.
 *
 * CONTRACT
 *   - NO LLM. A plain timer calling syncCalendar/syncDrive directly. A scheduler
 *     task would fire executionFn → a full model turn; far too expensive to run
 *     every few minutes.
 *   - Non-fatal everywhere: never throws, never blocks boot.
 *   - Only syncs a connector that is loaded AND connected.
 *   - Overlap guarded: one tick at a time.
 *   - Interval = clamp(cacheTtlMs()/2, 60s, 15min) so the mirror stays inside the
 *     read-through cache's freshness window. YOY_CALENDAR_BG_SYNC_MS overrides
 *     (0 = disabled). YOY_CALENDAR_CACHE_TTL_MS=0 disables too — with the cache
 *     off the mirror serves nothing, so there is nothing to keep warm.
 *   - Timer is unref()'d: it must never hold the process open.
 *   - startCalendarSyncBackground() is idempotent for the same manager.
 */

const DEFAULT_MIN_MS = 60 * 1000;
const DEFAULT_MAX_MS = 15 * 60 * 1000;
const FIRST_TICK_MS = 15 * 1000;

/** Interval the background refresh should run at, in ms. 0 = disabled. */
function backgroundIntervalMs() {
  const raw = process.env.YOY_CALENDAR_BG_SYNC_MS;
  if (raw !== undefined && raw !== "") {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  // Cache switched off (TTL=0) → mirror unused → do not maintain it.
  const { cacheTtlMs } = require("./calendar-sync-cache");
  const ttl = cacheTtlMs();
  if (ttl <= 0) return 0;
  const half = Math.floor(ttl / 2);
  return Math.max(DEFAULT_MIN_MS, Math.min(DEFAULT_MAX_MS, half));
}

/** The calendar connector id used by the manager's Map (two historical spellings). */
function calendarConnector(manager) {
  const map = manager && manager.connectors;
  if (!map || typeof map.get !== "function") return null;
  return map.get("gcalendar") || map.get("google-calendar") || null;
}

/** The drive connector, or null. */
function driveConnector(manager) {
  const map = manager && manager.connectors;
  if (!map || typeof map.get !== "function") return null;
  return map.get("google-drive") || null;
}

/**
 * One background refresh pass.
 * @returns {Promise<{calendar: string, drive: string}>} what was attempted
 */
async function tick(manager) {
  const out = { calendar: "skipped", drive: "skipped" };
  try {
    if (!manager || typeof manager.getCalendarSync !== "function") return out;
    const sync = manager.getCalendarSync();
    if (!sync) return out;

    const cal = calendarConnector(manager);
    if (cal && cal.connected === true && typeof sync.syncCalendar === "function") {
      try {
        await sync.syncCalendar({ calendarId: "primary" });
        out.calendar = "synced";
      } catch (e) {
        out.calendar = "error";
      }
    }

    const drv = driveConnector(manager);
    if (drv && drv.connected === true && typeof sync.syncDrive === "function") {
      try {
        await sync.syncDrive();
        out.drive = "synced";
      } catch (e) {
        out.drive = "error";
      }
    }
  } catch (e) {
    // never throw out of a background tick — but never silent either (w1116 ratchet)
    console.warn("[calendar-sync-background] tick failed:", e && e.message ? e.message : e);
  }
  return out;
}

let _handle = null;

/**
 * Start the periodic background refresh.
 * @param {object} opts
 * @param {object} opts.manager  IntegrationManager (or any object with getCalendarSync + connectors Map)
 * @param {number} [opts.intervalMs]  override; 0 = disabled
 * @returns {object} handle { intervalMs, stop(), tick(), running }
 */
function startCalendarSyncBackground(opts = {}) {
  const manager = opts.manager || null;
  if (!manager) return { intervalMs: 0, stop() {}, tick: async () => ({ calendar: "skipped", drive: "skipped" }) };

  // Idempotent for the same manager.
  if (_handle && _handle.manager === manager && _handle.timer) return _handle;

  // Different manager → stop the previous timer first.
  if (_handle) stopCalendarSyncBackground();

  const intervalMs = typeof opts.intervalMs === "number" ? opts.intervalMs : backgroundIntervalMs();

  const handle = {
    manager,
    intervalMs,
    timer: null,
    firstTimer: null,
    running: false,
    tick: async () => {
      if (handle.running) return { calendar: "busy", drive: "busy" };
      handle.running = true;
      try {
        return await tick(manager);
      } finally {
        handle.running = false;
      }
    },
    stop() {
      if (handle.timer) clearInterval(handle.timer);
      if (handle.firstTimer) clearTimeout(handle.firstTimer);
      handle.timer = null;
      handle.firstTimer = null;
      if (_handle === handle) _handle = null;
    },
  };

  if (!(intervalMs > 0)) return handle; // disabled

  _handle = handle;

  // Warm the mirror once shortly after boot, then on the interval.
  handle.firstTimer = setTimeout(() => {
    handle.firstTimer = null;
    handle.tick().catch(() => {});
  }, FIRST_TICK_MS);
  if (typeof handle.firstTimer.unref === "function") handle.firstTimer.unref();

  handle.timer = setInterval(() => {
    handle.tick().catch(() => {});
  }, intervalMs);
  if (typeof handle.timer.unref === "function") handle.timer.unref();

  return handle;
}

/** Stop the active background refresh (if any). */
function stopCalendarSyncBackground() {
  if (_handle) {
    try {
      _handle.stop();
    } catch (e) {
      // non-fatal — say it once, never silent (w1116 ratchet)
      console.debug("[calendar-sync-background] stop() failed:", e && e.message ? e.message : e);
    }
    _handle = null;
  }
}

/** The active handle, or null (test helper). */
function activeHandle() {
  return _handle;
}

module.exports = {
  DEFAULT_MIN_MS,
  DEFAULT_MAX_MS,
  FIRST_TICK_MS,
  backgroundIntervalMs,
  startCalendarSyncBackground,
  stopCalendarSyncBackground,
  activeHandle,
  _tick: tick,
};
