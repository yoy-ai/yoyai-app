/**
 * Meeting Reminder — YOY Proactive AI
 *
 * Fires a short chat reminder N minutes before a calendar event starts.
 *
 * WHY: the proactive engine only had three fixed briefing slots
 * (morning / afternoon / evening). A 2pm meeting got one mention at 7am and
 * nothing afterwards — so a meeting could arrive with no last-minute warning.
 *
 * Design (same shape as morning-briefing.js):
 *   1. A 60-second tick (only while initialised)
 *   2. Read today's calendar via global.calendarIntelligence.getTodaySummary()
 *   3. Any event starting within `minutesBefore` (default 10) that has not
 *      been reminded yet → one short message through the notify bridge
 *      (the same RoutineAgent._notify(msg, "proactive") path every other
 *      proactive message uses — IPC chat + Telegram)
 *   4. Remember the event key for the rest of the day so it fires ONCE
 *
 * Config: proactive.meetingReminder = { enabled, minutesBefore }
 *   - absent → enabled (opt-out: set enabled:false)
 *   - minutesBefore default 10, clamped to 1..120
 *
 * Fail-open everywhere: a calendar read failure must never throw out of a tick.
 */

const logger = require("../logger.js");

// ── Module refs ───────────────────────────────────────────────────────────
let _config = null;
let _notify = null;
let _timer = null;
const _reminded = new Set(); // event keys already reminded (in-memory)

const TICK_MS = 60 * 1000;
const DEFAULT_LEAD_MIN = 10;
const MAX_LEAD_MIN = 120;
const REMINDED_MAX = 500; // cap: keep the Set bounded across a long uptime

/** Effective settings for this tick (config is live-reloaded by the caller). */
function _settings() {
  const p = (_config && _config.proactive && _config.proactive.meetingReminder) || {};
  const lead = Number(p.minutesBefore);
  return {
    enabled: p.enabled !== false,
    minutesBefore: Number.isFinite(lead) && lead > 0 ? Math.min(lead, MAX_LEAD_MIN) : DEFAULT_LEAD_MIN,
  };
}

/** Stable identity for one calendar event (used for the once-only guard). */
function _eventKey(ev) {
  const id = ev && (ev.id || ev.eventId || ev.uid);
  if (id) return String(id);
  const start = ev && ev.start ? String(ev.start) : "";
  const title = ev && (ev.title || ev.summary) ? String(ev.title || ev.summary) : "";
  return start + "|" + title;
}

/** "14:00" in the user's timezone. */
function _formatTime(startMs, tz) {
  try {
    return new Date(startMs).toLocaleTimeString("en-AU", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: tz || "Australia/Sydney",
    });
  } catch (_) {
    return new Date(startMs).toISOString().slice(11, 16);
  }
}

/** Optional one-liner about WHO the meeting is with (calendar deep memory). */
function _memoryContext(ev) {
  try {
    const cm = require("../../calendar/calendar-memory");
    if (cm && typeof cm.contextForEvent === "function") {
      const ctx = cm.contextForEvent(ev);
      return ctx ? String(ctx).slice(0, 200) : "";
    }
  } catch (e) {
    logger.debug("[MeetingReminder] calendar-memory context skipped:", (e && e.message) || e);
  }
  return "";
}

/** Today's upcoming events (fail-open → []). */
async function _upcomingEvents() {
  try {
    const ci = global.calendarIntelligence;
    if (!ci || typeof ci.isConnected !== "function" || !ci.isConnected()) return [];
    if (typeof ci.getTodaySummary !== "function") return [];
    const r = await ci.getTodaySummary();
    if (!r || !r.success) return [];
    return Array.isArray(r.upcomingEvents) ? r.upcomingEvents : [];
  } catch (e) {
    logger.debug("[MeetingReminder] calendar read skipped:", (e && e.message) || e);
    return [];
  }
}

/** Build the reminder text (pure — exported for tests). */
function buildReminderMessage(ev, startMs, nowMs, tz) {
  const mins = Math.max(1, Math.round((startMs - nowMs) / 60000));
  const time = _formatTime(startMs, tz);
  const title = String((ev && (ev.title || ev.summary)) || "(untitled)").slice(0, 80);
  let line = "⏰ 仲有 " + mins + " 分鐘：" + time + " — " + title;
  if (ev && ev.location) line += " @ " + ev.location;
  const ctx = _memoryContext(ev);
  if (ctx) line += "\n" + ctx;
  return line;
}

/**
 * One tick. Returns how many reminders fired (0 or 1 in practice).
 * Exported for tests — pass nowMs to control the clock.
 */
async function tickMeetingReminder(nowMs) {
  const now = typeof nowMs === "number" ? nowMs : Date.now();
  const s = _settings();
  if (!s.enabled || typeof _notify !== "function") return 0;
  const evs = await _upcomingEvents();
  if (!evs.length) return 0;
  const tz = _config && _config.identity && _config.identity.timezone ? _config.identity.timezone : "Australia/Sydney";
  let fired = 0;
  for (const ev of evs) {
    const startMs = ev && ev.start ? new Date(ev.start).getTime() : NaN;
    if (!Number.isFinite(startMs)) continue;
    const diff = startMs - now;
    if (diff <= 0 || diff > s.minutesBefore * 60000) continue; // not imminent
    const key = _eventKey(ev);
    if (_reminded.has(key)) continue; // once per event
    if (_reminded.size >= REMINDED_MAX) _reminded.clear();
    _reminded.add(key);
    try {
      _notify(buildReminderMessage(ev, startMs, now, tz));
      fired++;
    } catch (e) {
      logger.debug("[MeetingReminder] notify failed:", (e && e.message) || e);
    }
  }
  return fired;
}

/**
 * Wire refs. Called from RoutineAgent init (same place as Morning Briefing).
 * @param {object} opts
 * @param {object} opts.config - YOY config
 * @param {function} opts.notify - (message) => void  (RoutineAgent._notify(..., "proactive"))
 */
function initMeetingReminder({ config, notify } = {}) {
  _config = config || null;
  if (typeof notify === "function") _notify = notify;
  if (_timer) clearInterval(_timer);
  _timer = setInterval(() => {
    tickMeetingReminder().catch(() => {});
  }, TICK_MS);
  if (typeof _timer.unref === "function") _timer.unref();
  logger.debug("[MeetingReminder] Initialized (60s tick)");
}

/**
 * One-line wiring helper for RoutineAgent init (keeps index.js under its
 * 800-line ceiling): config + the existing _notify(..., "proactive") bridge.
 */
function initFromAgent(agent) {
  return initMeetingReminder({
    config: agent && agent._config,
    notify: (m) => agent && typeof agent._notify === "function" && agent._notify(m, "proactive"),
  });
}

function getMeetingReminderStatus() {
  const s = _settings();
  return { enabled: s.enabled, minutesBefore: s.minutesBefore, remindedCount: _reminded.size };
}

function shutdown() {
  if (_timer) clearInterval(_timer);
  _timer = null;
  logger.debug("[MeetingReminder] Shutdown");
}

module.exports = {
  initMeetingReminder,
  tickMeetingReminder,
  buildReminderMessage,
  getMeetingReminderStatus,
  shutdown,
  _settings,
  _eventKey,
  _resetMeetingReminderState: () => {
    _reminded.clear();
    if (_timer) clearInterval(_timer);
    _timer = null;
    _notify = null;
    _config = null;
  },
};
