/**
 * calendar-sync-cache.js
 *
 * Read-through cache wiring for the Calendar/Drive incremental sync engine
 * (calendar-drive-sync.js). The engine keeps a local mirror of the user's
 * calendar events and Drive files; this module decides when that mirror may
 * answer a tool call instead of a live Google API request.
 *
 * Contract:
 *   - A cached answer is only used when the matching source was synced within
 *     YOY_CALENDAR_CACHE_TTL_MS (default 5 min). Missing, stale or empty → null,
 *     so the caller falls back to the live API (accuracy first).
 *   - Cached answers are flagged { cached: true, partial: true, syncedAt } —
 *     the mirror stores a compact projection (no description/attendees/creator),
 *     so callers can see the difference.
 *   - After a live call the connector schedules a background refresh, so the
 *     next call inside the TTL window is served from the mirror.
 *   - YOY_CALENDAR_CACHE_TTL_MS=0 disables the cache entirely (always live).
 */

const DEFAULT_TTL_MS = 5 * 60 * 1000;

/** Effective freshness window in ms. 0 = cache disabled. */
function cacheTtlMs() {
  const raw = process.env.YOY_CALENDAR_CACHE_TTL_MS;
  if (raw === undefined || raw === "") return DEFAULT_TTL_MS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_TTL_MS;
  return n;
}

/** The sync-source record for one mirror key, or null. */
function sourceOf(sync, key) {
  try {
    const stats = sync && typeof sync.getStats === "function" ? sync.getStats() : null;
    const sources = Array.isArray(stats && stats.sources) ? stats.sources : [];
    return sources.find((s) => s && s.key === key) || null;
  } catch (_) {
    return null;
  }
}

/** Source record only when it is inside the freshness window; otherwise null. */
function freshSource(sync, key, now) {
  const ttl = cacheTtlMs();
  if (ttl <= 0) return null;
  const src = sourceOf(sync, key);
  if (!src || !src.lastSyncAt) return null;
  const at = Number(src.lastSyncAt);
  if (!Number.isFinite(at)) return null;
  const t = now == null ? Date.now() : now;
  if (t - at > ttl) return null;
  return src;
}

/** Compact mirror event → the shape _formatEvent() returns to the model. */
function toConnectorEvent(ev) {
  return {
    id: ev.id,
    title: ev.summary || "(No title)",
    start: ev.start || "unknown",
    end: ev.end || "unknown",
    location: ev.location || "",
    description: "",
    attendees: [],
    attendeeCount: Number(ev.attendeeCount) || 0,
    creator: "",
    status: ev.status || "",
    htmlLink: ev.htmlLink || "",
  };
}

/**
 * Cache-first answer for google-calendar `_listEvents`.
 * @returns {object|null} tool payload, or null → caller must use the live API
 */
function cachedCalendarEvents(sync, { days = 7, maxResults = 10, calendarId = "primary", now } = {}) {
  if (!sync) return null;
  const src = freshSource(sync, "calendar:" + calendarId, now);
  if (!src) return null;

  let rows;
  try {
    rows = sync.getUpcoming({ withinHours: days * 24 });
  } catch (_) {
    return null;
  }
  if (!Array.isArray(rows) || rows.length === 0) return null;

  const mine = rows.filter((e) => String(e.calendarId || "primary") === String(calendarId));
  if (mine.length === 0) return null;

  const limit = Math.max(1, Number(maxResults) || 10);
  const events = mine.slice(0, limit).map(toConnectorEvent);
  return {
    success: true,
    events,
    total: events.length,
    period: `Next ${days} days`,
    cached: true,
    partial: true,
    syncedAt: src.lastSyncAt,
  };
}

/**
 * Cache-first answer for google-drive `_searchFiles`.
 * The mirror only indexes file NAMES (no fullText) — callers must skip this
 * when a mime-type filter is requested, and it only answers when it has ≥1 hit.
 * @returns {object|null} tool payload, or null → caller must use the live API
 */
function cachedDriveFiles(sync, { query, limit = 10, friendlyMime, now } = {}) {
  if (!sync || !query) return null;
  const src = freshSource(sync, "drive:changes", now);
  if (!src) return null;

  let rows;
  try {
    rows = sync.searchFiles({ query, limit: Math.max(1, Number(limit) || 10) });
  } catch (_) {
    return null;
  }
  if (!Array.isArray(rows) || rows.length === 0) return null;

  const files = rows.map((f) => ({
    id: f.id,
    name: f.name,
    type: typeof friendlyMime === "function" ? friendlyMime(f.mimeType) : f.mimeType || "",
    modified: f.modifiedTime,
    link: f.webViewLink,
    size: f.size ? `${Math.round(Number(f.size) / 1024)}KB` : null,
  }));

  return {
    success: true,
    query,
    files,
    total: files.length,
    cached: true,
    partial: true,
    syncedAt: src.lastSyncAt,
  };
}

const _inflight = new Set();

/**
 * Fire-and-forget mirror refresh (one in flight per kind+opts).
 * Never throws and never blocks the caller's response.
 * @returns {boolean} true if a refresh was started
 */
function scheduleRefresh(sync, kind, opts = {}) {
  if (!sync) return false;
  const key = kind + ":" + JSON.stringify(opts || {});
  if (_inflight.has(key)) return false;
  _inflight.add(key);
  try {
    const run = kind === "calendar" ? sync.syncCalendar(opts) : sync.syncDrive(opts);
    Promise.resolve(run)
      .catch(() => {})
      .then(() => _inflight.delete(key));
    return true;
  } catch (_) {
    _inflight.delete(key);
    return false;
  }
}

/** Test helper — clears the in-flight dedupe set. */
function _resetInflight() {
  _inflight.clear();
}

module.exports = {
  DEFAULT_TTL_MS,
  cacheTtlMs,
  freshSource,
  toConnectorEvent,
  cachedCalendarEvents,
  cachedDriveFiles,
  scheduleRefresh,
  _resetInflight,
};
