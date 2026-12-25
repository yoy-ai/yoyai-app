/**
 * Calendar Intelligence — YOY AI Assistant
 *
 * Provides calendar awareness for the AI assistant:
 *   - Read upcoming events from connected calendar
 *   - Detect scheduling conflicts
 *   - Generate meeting prep notes
 *   - Suggest optimal meeting times
 *   - Create/modify events via user approval
 *
 * Trust Model:
 *   - Read operations: always available (no approval needed)
 *   - Write operations (create/modify/delete): always require user approval
 */

const fs = require("fs");
const path = require("path");
const logger = require("../runtime/logger.js");

// ── Module state ──────────────────────────────────────────────────────────
let _config = null;
let _calendarProvider = null; // "google" | "outlook" | null
let _oauthTokens = null;
let _calendarClient = null;
let _approvalGateway = null;
let _icsUrl = null; // no-OAuth calendar source (secret ICS feed URL)

// ── Event cache ───────────────────────────────────────────────────────────
let _eventsCache = [];
let _cacheExpiry = 0;
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

// ── Initialise ────────────────────────────────────────────────────────────
// SINGLE OWNER for "the calendar identity changed": the fields that must be
// dropped on provider switch, disconnect and re-init. Both entry points used to
// hand-copy this list; the second copy had drifted in order and needed its own
// FIX marker just to stay in sync with the first.
function _resetCalendarState() {
  _calendarProvider = null;
  _oauthTokens = null;
  _calendarClient = null;
  _eventsCache = [];
  _cacheExpiry = 0;
  _icsUrl = null;
}

function initCalendarIntelligence(opts = {}) {
  _config = opts.config || null;
  _approvalGateway = opts.approvalGateway || null;
  _resetCalendarState();
  _loadCalendarProvider();
  logger.debug("[CalendarIntelligence] Initialized — provider:", _calendarProvider || "none");
}

function updateConfig(config) {
  _config = config;
  _resetCalendarState();
  _loadCalendarProvider();
}

function _loadCalendarProvider() {
  if (!_config) return;
  const emailConfig = _config.email || {};
  const calConfig = _config.calendar || {};
  if (calConfig.connected) {
    _calendarProvider = calConfig.provider || emailConfig.provider || null;
    _oauthTokens = calConfig.tokens || emailConfig.tokens || null;
  }
  // 2026-12-19 — no-OAuth calendar: a secret ICS URL works without Google OAuth
  const icsUrl = calConfig.icsUrl || (calConfig.ics && calConfig.ics.url) || null;
  _icsUrl = typeof icsUrl === "string" && icsUrl.trim() ? icsUrl.trim() : null;
}

// ── Calendar client factory ───────────────────────────────────────────────
function _getCalendarClient() {
  if (_calendarClient) return _calendarClient;
  if (!_oauthTokens || !_calendarProvider) return null;

  if (_calendarProvider === "google") {
    const { google } = require("googleapis");
    const oauth2Client = new google.auth.OAuth2();
    oauth2Client.setCredentials(_oauthTokens);
    _calendarClient = google.calendar({ version: "v3", auth: oauth2Client });
    return _calendarClient;
  }

  // Outlook can be added later
  logger.debug("[CalendarIntelligence] Unsupported provider:", _calendarProvider);
  return null;
}

// ── Connector-backed calendars (G2) ───────────────────────────────────────
// CalDAV (iCloud / Fastmail / Nextcloud / Proton / Zoho) and Microsoft
// Calendar (Outlook / Microsoft 365) store their credentials inside the
// integrations layer, so they never appear as config.calendar.tokens.
// Without this layer the assistant answered "No calendar connected" for a
// user who had a working calendar connector.
const _CONNECTOR_CALENDAR_IDS = ["caldav", "microsoft-calendar"];

function _getCalendarConnector() {
  try {
    const mgr = global.integrationManager;
    if (!mgr || typeof mgr.getConnector !== "function") return null;
    for (const id of _CONNECTOR_CALENDAR_IDS) {
      const conn = mgr.getConnector(id);
      if (conn && conn.connected) return conn;
    }
  } catch (e) {
    logger.debug("[CalendarIntelligence] connector lookup failed:", e.message);
  }
  return null;
}

// CalDAV returns raw iCal stamps (20261221T090000Z); Microsoft returns ISO.
function _connectorStampToIso(v) {
  if (!v) return null;
  const s = String(v);
  const m = s.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${m[7] || "Z"}`;
  return s;
}

function _mapConnectorEvent(ev, connectorId) {
  const start = _connectorStampToIso(ev.start);
  const end = _connectorStampToIso(ev.end);
  return {
    id: ev.uid || ev.id || null,
    title: ev.summary || ev.subject || "(No title)",
    description: ev.description || "",
    location: ev.location || "",
    start,
    end,
    isAllDay: /^\d{4}-\d{2}-\d{2}$/.test(String(start || "")),
    attendees: ev.attendees || [],
    organizer: ev.organizer || null,
    hangoutLink: ev.meetingUrl || ev.url || null,
    recurrence: null,
    source: connectorId,
  };
}

async function _getUpcomingFromConnector(conn, daysAhead, maxResults) {
  try {
    const res = await conn.executeTool("list_events", { days: daysAhead, limit: maxResults });
    if (!res || res.error) {
      return { success: false, error: (res && res.error) || "Calendar connector error", events: [] };
    }
    const events = (res.events || []).map((ev) => _mapConnectorEvent(ev, conn.id));
    _eventsCache = events;
    _cacheExpiry = Date.now() + CACHE_TTL;
    _maybeRefreshMemory(events);
    return {
      success: true,
      events: events.slice(0, maxResults),
      count: events.length,
      cached: false,
      source: conn.id,
    };
  } catch (e) {
    console.error("[CalendarIntelligence] connector getUpcomingEvents error:", e.message);
    return { success: false, error: e.message, events: [] };
  }
}

async function _createEventViaConnector(conn, d) {
  const args =
    conn.id === "caldav"
      ? {
          title: d.title,
          start: d.startTime,
          end: d.endTime,
          description: d.description || "",
          location: d.location || "",
        }
      : {
          subject: d.title,
          start: d.startTime,
          end: d.endTime,
          body: d.description || "",
          location: d.location || "",
          attendees: d.attendees || [],
        };
  try {
    const res = await conn.executeTool("create_event", args);
    if (!res || res.error) return { success: false, error: (res && res.error) || "Connector error" };
    _eventsCache = [];
    _cacheExpiry = 0;
    return {
      success: true,
      eventId: res.uid || res.eventId || null,
      htmlLink: res.url || res.webLink || res.meetingUrl || null,
      message: "Event created: " + d.title,
    };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

async function _updateEventViaConnector(conn, eventId, updates) {
  const args =
    conn.id === "caldav"
      ? {
          uid: eventId,
          title: updates.title,
          start: updates.startTime,
          end: updates.endTime,
          description: updates.description,
          location: updates.location,
        }
      : {
          eventId,
          subject: updates.title,
          start: updates.startTime,
          end: updates.endTime,
          location: updates.location,
        };
  try {
    const res = await conn.executeTool("update_event", args);
    if (!res || res.error) return { success: false, error: (res && res.error) || "Connector error" };
    _eventsCache = [];
    _cacheExpiry = 0;
    return { success: true, eventId, message: "Event updated: " + (updates.title || "existing event") };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

async function _deleteEventViaConnector(conn, eventId) {
  const args = conn.id === "caldav" ? { uid: eventId } : { eventId };
  try {
    const res = await conn.executeTool("delete_event", args);
    if (!res || res.error) return { success: false, error: (res && res.error) || "Connector error" };
    _eventsCache = [];
    _cacheExpiry = 0;
    return { success: true, message: "Event deleted" };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

// ── Read events ───────────────────────────────────────────────────────────

/** Map one Google Calendar API item into our event shape (upcoming + past share it). */
function _mapGoogleEvent(ev) {
  return {
    id: ev.id,
    title: ev.summary || "(No title)",
    description: ev.description || "",
    location: ev.location || "",
    start: ev.start?.dateTime || ev.start?.date,
    end: ev.end?.dateTime || ev.end?.date,
    isAllDay: !ev.start?.dateTime,
    attendees: (ev.attendees || []).map((a) => ({
      email: a.email,
      name: a.displayName || a.email,
      status: a.responseStatus,
    })),
    organizer: ev.organizer?.email || null,
    hangoutLink: ev.hangoutLink || null,
    recurrence: ev.recurrence || null,
  };
}

/**
 * Fetch PAST events — calendar deep memory needs history ("last met 12-12").
 * Google OAuth path only: connector list_events is forward-only.
 * @param {object} opts { daysBack = 90, maxResults = 250 }
 */
async function getPastEvents(opts = {}) {
  const daysBack = opts.daysBack || 90;
  const maxResults = opts.maxResults || 250;
  const client = _getCalendarClient();
  if (!client) return { success: false, error: "No calendar connected", events: [] };
  try {
    const now = new Date();
    const past = new Date(now.getTime() - daysBack * 24 * 60 * 60 * 1000);
    const res = await client.events.list({
      calendarId: "primary",
      timeMin: past.toISOString(),
      timeMax: now.toISOString(),
      maxResults: Math.min(maxResults, 250),
      singleEvents: true,
      orderBy: "startTime",
    });
    const events = (res.data.items || []).map(_mapGoogleEvent);
    return { success: true, events, count: events.length };
  } catch (e) {
    console.error("[CalendarIntelligence] getPastEvents error:", e.message);
    return { success: false, error: e.message, events: [] };
  }
}

// ── Calendar deep memory ──────────────────────────────────────────────────
// [2026-12-23] The USR line used to show only title + time. After a successful
// calendar read we rebuild the per-contact index (past 90 days + upcoming) so
// the next prompt can say WHO the appointment is with and when we last met.
// Throttled to once an hour, fire-and-forget — never delays or fails a read.
const MEMORY_REFRESH_MIN_MS = 60 * 60 * 1000;
let _memoryRefreshAt = 0;

function _maybeRefreshMemory(upcomingEvents) {
  if (Date.now() - _memoryRefreshAt < MEMORY_REFRESH_MIN_MS) return;
  _memoryRefreshAt = Date.now();
  Promise.resolve()
    .then(async () => {
      const mem = require("./calendar-memory");
      let past = [];
      try {
        const p = await getPastEvents({ daysBack: 90, maxResults: 250 });
        if (p && p.success) past = p.events || [];
      } catch (e) {
        console.debug("[CalendarIntelligence] memory past-events skipped:", (e && e.message) || e); // fail-open
      }
      const all = past.concat(Array.isArray(upcomingEvents) ? upcomingEvents : []);
      if (all.length) mem.rebuildFromEvents(all);
    })
    .catch((e) => {
      console.debug("[CalendarIntelligence] memory refresh skipped:", (e && e.message) || e); // fail-open
    });
}

/**
 * Fetch upcoming events from the connected calendar.
 * @param {object} opts
 * @param {number} opts.daysAhead - How many days ahead to look (default 7)
 * @param {number} opts.maxResults - Max events to return (default 25)
 * @returns {Promise<{success, events, count}>}
 */
async function getUpcomingEvents(opts = {}) {
  const daysAhead = opts.daysAhead || 7;
  const maxResults = opts.maxResults || 25;

  // Check cache
  if (_eventsCache.length > 0 && Date.now() < _cacheExpiry) {
    return { success: true, events: _eventsCache.slice(0, maxResults), count: _eventsCache.length, cached: true };
  }

  const client = _getCalendarClient();
  if (!client) {
    // 2026-12-19 — no-OAuth path: a configured secret ICS URL still gives read-only events
    if (_icsUrl) return _getUpcomingFromIcs(daysAhead, maxResults);
    // G2 — connector-backed calendars (CalDAV / Microsoft Calendar) carry their
    // own credentials, so they work without OAuth tokens in config.calendar.
    const conn = _getCalendarConnector();
    if (conn) return _getUpcomingFromConnector(conn, daysAhead, maxResults);
    return { success: false, error: "No calendar connected", events: [] };
  }

  try {
    const now = new Date();
    const future = new Date(now.getTime() + daysAhead * 24 * 60 * 60 * 1000);

    const res = await client.events.list({
      calendarId: "primary",
      timeMin: now.toISOString(),
      timeMax: future.toISOString(),
      maxResults: Math.min(maxResults, 100),
      singleEvents: true,
      orderBy: "startTime",
    });

    const events = (res.data.items || []).map(_mapGoogleEvent);

    // Update cache
    _eventsCache = events;
    _cacheExpiry = Date.now() + CACHE_TTL;

    _maybeRefreshMemory(events);
    return { success: true, events: events.slice(0, maxResults), count: events.length, cached: false };
  } catch (e) {
    console.error("[CalendarIntelligence] getUpcomingEvents error:", e.message);
    return { success: false, error: e.message, events: [] };
  }
}

/**
 * Get events for a specific date.
 * @param {string} date - ISO date string (e.g. "2026-05-10")
 */
async function getEventsForDate(date) {
  const result = await getUpcomingEvents({ daysAhead: 30, maxResults: 100 });
  if (!result.success) return result;

  const targetDate = new Date(date).toDateString();
  const filtered = result.events.filter((ev) => {
    const evDate = new Date(ev.start).toDateString();
    return evDate === targetDate;
  });

  return { success: true, events: filtered, count: filtered.length, date };
}

/**
 * Get the next event (next upcoming event from now).
 */
async function getNextEvent() {
  const result = await getUpcomingEvents({ daysAhead: 7, maxResults: 10 });
  if (!result.success) return result;

  const now = new Date();
  const upcoming = result.events.filter((ev) => !ev.isAllDay && new Date(ev.start) > now);

  if (upcoming.length === 0) {
    return { success: true, event: null, message: "No upcoming events" };
  }

  return { success: true, event: upcoming[0] };
}

// ── Conflict detection ────────────────────────────────────────────────────

/**
 * Check if a proposed time slot conflicts with existing events.
 * @param {string} startTime - ISO datetime
 * @param {string} endTime - ISO datetime
 * @returns {Promise<{success, conflicts, hasConflict}>}
 */
async function checkConflicts(startTime, endTime) {
  const result = await getUpcomingEvents({ daysAhead: 30, maxResults: 100 });
  if (!result.success) return { ...result, conflicts: [], hasConflict: false };

  const proposedStart = new Date(startTime);
  const proposedEnd = new Date(endTime);
  const conflicts = [];

  for (const ev of result.events) {
    if (ev.isAllDay) continue;
    const evStart = new Date(ev.start);
    const evEnd = new Date(ev.end);
    if (proposedStart < evEnd && proposedEnd > evStart) {
      conflicts.push(ev);
    }
  }

  return { success: true, conflicts, hasConflict: conflicts.length > 0 };
}

/**
 * Find available time slots on a given date.
 * @param {string} date - ISO date string
 * @param {number} durationMinutes - Meeting duration (default 60)
 * @param {object} workHours - { start: 9, end: 17 }
 */
async function findAvailableSlots(date, durationMinutes = 60, workHours = { start: 9, end: 17 }) {
  const result = await getEventsForDate(date);
  if (!result.success) return result;

  const targetDate = new Date(date);
  const dayStart = new Date(targetDate);
  dayStart.setHours(workHours.start, 0, 0, 0);
  const dayEnd = new Date(targetDate);
  dayEnd.setHours(workHours.end, 0, 0, 0);

  const busySlots = result.events
    .filter((ev) => !ev.isAllDay)
    .map((ev) => ({ start: new Date(ev.start), end: new Date(ev.end) }))
    .sort((a, b) => a.start - b.start);

  const availableSlots = [];
  let current = new Date(dayStart);

  for (const busy of busySlots) {
    if (current < busy.start) {
      const gapMinutes = (busy.start - current) / (60 * 1000);
      if (gapMinutes >= durationMinutes) {
        availableSlots.push({
          start: current.toISOString(),
          end: busy.start.toISOString(),
          durationMinutes: Math.floor(gapMinutes),
        });
      }
    }
    current = new Date(Math.max(current, busy.end));
  }

  // Remaining time after last busy slot
  if (current < dayEnd) {
    const gapMinutes = (dayEnd - current) / (60 * 1000);
    if (gapMinutes >= durationMinutes) {
      availableSlots.push({
        start: current.toISOString(),
        end: dayEnd.toISOString(),
        durationMinutes: Math.floor(gapMinutes),
      });
    }
  }

  return {
    success: true,
    date,
    durationMinutes,
    availableSlots,
    busyEvents: result.events.filter((ev) => !ev.isAllDay),
    count: availableSlots.length,
  };
}

// ── Meeting prep notes ────────────────────────────────────────────────────

/**
 * Generate preparation notes for an upcoming meeting/event.
 * @param {string} eventId - Calendar event ID
 */
async function generateMeetingPrep(eventId) {
  const result = await getUpcomingEvents({ daysAhead: 30, maxResults: 100 });
  if (!result.success) return result;

  const event = result.events.find((ev) => ev.id === eventId);
  if (!event) {
    return { success: false, error: "Event not found: " + eventId };
  }

  const prepNotes = {
    event: {
      title: event.title,
      start: event.start,
      end: event.end,
      location: event.location,
      hangoutLink: event.hangoutLink,
    },
    attendees: event.attendees,
    summary: [],
    suggestedTopics: [],
    timeUntil: _formatTimeUntil(new Date(event.start)),
    needsPrep: false,
  };

  // Identify what prep might be needed based on event characteristics
  const titleLower = event.title.toLowerCase();
  if (titleLower.includes("review") || titleLower.includes("demo")) {
    prepNotes.suggestedTopics.push("Prepare latest progress/updates");
    prepNotes.needsPrep = true;
  }
  if (titleLower.includes("interview")) {
    prepNotes.suggestedTopics.push("Review candidate profile", "Prepare questions");
    prepNotes.needsPrep = true;
  }
  if (titleLower.includes("pitch") || titleLower.includes("presentation")) {
    prepNotes.suggestedTopics.push("Review pitch deck", "Prepare key talking points");
    prepNotes.needsPrep = true;
  }
  if (event.attendees.length > 3) {
    prepNotes.suggestedTopics.push("Large meeting — consider agenda");
  }
  if (event.description) {
    prepNotes.summary.push("Event has description — review for action items");
  }

  return { success: true, prepNotes };
}

// ── Create event (requires approval) ──────────────────────────────────────

/**
 * Create a calendar event. ALWAYS requires user approval.
 * @param {object} eventDetails
 * @param {string} eventDetails.title - Event title
 * @param {string} eventDetails.startTime - ISO datetime
 * @param {string} eventDetails.endTime - ISO datetime
 * @param {string} [eventDetails.description] - Description
 * @param {string} [eventDetails.location] - Location
 * @param {string[]} [eventDetails.attendees] - Email addresses
 * @returns {Promise<{success, eventId, approvalRequired}>}
 */
async function createEvent(eventDetails) {
  const client = _getCalendarClient();
  if (!client) {
    // G2 — connector-backed calendars: route the write through the connector
    const conn = _getCalendarConnector();
    if (conn) return _createEventViaConnector(conn, eventDetails);
    return _notWritableError();
  }

  // Check for conflicts first
  const conflictCheck = await checkConflicts(eventDetails.startTime, eventDetails.endTime);
  if (conflictCheck.hasConflict) {
    return {
      success: false,
      error: "Time conflict detected",
      conflicts: conflictCheck.conflicts,
      suggestion: "Use findAvailableSlots to find a free time",
    };
  }

  try {
    const event = {
      summary: eventDetails.title,
      description: eventDetails.description || "",
      location: eventDetails.location || "",
      start: { dateTime: eventDetails.startTime, timeZone: "Australia/Sydney" },
      end: { dateTime: eventDetails.endTime, timeZone: "Australia/Sydney" },
    };

    if (eventDetails.attendees && eventDetails.attendees.length > 0) {
      event.attendees = eventDetails.attendees.map((email) => ({ email }));
    }

    const res = await client.events.insert({ calendarId: "primary", resource: event });

    // Invalidate cache
    _eventsCache = [];
    _cacheExpiry = 0;

    return {
      success: true,
      eventId: res.data.id,
      htmlLink: res.data.htmlLink,
      message: "Event created: " + eventDetails.title,
    };
  } catch (e) {
    console.error("[CalendarIntelligence] createEvent error:", e.message);
    return { success: false, error: e.message };
  }
}

/**
 * Delete an event. ALWAYS requires explicit user approval via approval gateway.
 */
async function deleteEvent(eventId) {
  const client = _getCalendarClient();
  if (!client) {
    // G2 — connector-backed calendars: route the delete through the connector
    const conn = _getCalendarConnector();
    if (conn) return _deleteEventViaConnector(conn, eventId);
    return _notWritableError();
  }

  try {
    await client.events.delete({ calendarId: "primary", eventId });
    _eventsCache = [];
    _cacheExpiry = 0;
    return { success: true, message: "Event deleted" };
  } catch (e) {
    console.error("[CalendarIntelligence] deleteEvent error:", e.message);
    return { success: false, error: e.message };
  }
}

// ── Today's summary ───────────────────────────────────────────────────────

/**
 * Get a summary of today's calendar for morning briefing.
 */

/**
 * Update an existing calendar event. ALWAYS requires explicit user confirmation.
 */
async function updateEvent(eventId, updates) {
  const client = _getCalendarClient();
  if (!client) {
    // G2 — connector-backed calendars: route the update through the connector
    const conn = _getCalendarConnector();
    if (conn) return _updateEventViaConnector(conn, eventId, updates);
    return _notWritableError();
  }

  try {
    const event = {};

    if (updates.title) event.summary = updates.title;
    if (updates.description) event.description = updates.description;
    if (updates.location) event.location = updates.location;
    if (updates.startTime) event.start = { dateTime: updates.startTime, timeZone: "Australia/Sydney" };
    if (updates.endTime) event.end = { dateTime: updates.endTime, timeZone: "Australia/Sydney" };
    if (updates.attendees && updates.attendees.length > 0) {
      event.attendees = updates.attendees.map((email) => ({ email }));
    }

    const res = await client.events.patch({
      calendarId: "primary",
      eventId,
      resource: event,
    });

    // Invalidate cache
    _eventsCache = [];
    _cacheExpiry = 0;

    return {
      success: true,
      eventId: res.data.id,
      htmlLink: res.data.htmlLink,
      message: "Event updated: " + (updates.title || "existing event"),
    };
  } catch (e) {
    console.error("[CalendarIntelligence] updateEvent error:", e.message);
    return { success: false, error: e.message };
  }
}

async function getTodaySummary() {
  const today = new Date().toISOString().split("T")[0];
  const result = await getEventsForDate(today);

  if (!result.success) {
    return { success: false, error: result.error, summary: null };
  }

  const now = new Date();
  const upcoming = result.events.filter((ev) => !ev.isAllDay && new Date(ev.start) > now);
  const past = result.events.filter((ev) => !ev.isAllDay && new Date(ev.end) <= now);
  const allDay = result.events.filter((ev) => ev.isAllDay);

  return {
    success: true,
    date: today,
    totalEvents: result.events.length,
    upcomingCount: upcoming.length,
    pastCount: past.length,
    allDayEvents: allDay.map((ev) => ev.title),
    upcomingEvents: upcoming.map((ev) => ({
      title: ev.title,
      start: ev.start,
      end: ev.end,
      location: ev.location,
      attendees: ev.attendees.length,
      timeUntil: _formatTimeUntil(new Date(ev.start)),
    })),
    nextEvent: upcoming[0] || null,
  };
}

// ── Helpers ───────────────────────────────────────────────────────────────

function _formatTimeUntil(targetDate) {
  const diff = targetDate - Date.now();
  if (diff < 0) return "now";
  const hours = Math.floor(diff / (60 * 60 * 1000));
  const minutes = Math.floor((diff % (60 * 60 * 1000)) / (60 * 1000));
  if (hours > 24) return Math.floor(hours / 24) + "d " + (hours % 24) + "h";
  if (hours > 0) return hours + "h " + minutes + "m";
  return minutes + "m";
}

// 2026-12-19 — no-OAuth calendar source: read-only events from a secret ICS feed URL
async function _getUpcomingFromIcs(daysAhead, maxResults) {
  try {
    const icsFeed = require("./ics-feed.js");
    const res = await icsFeed.fetchIcsFeed(_icsUrl);
    if (!res.success) {
      return { success: false, error: res.error || "ICS feed unavailable", events: [] };
    }
    const now = new Date();
    const future = new Date(now.getTime() + daysAhead * 24 * 60 * 60 * 1000);
    const events = res.events.filter((ev) => {
      const s = new Date(ev.start);
      const e = new Date(ev.end);
      return e >= now && s <= future;
    });
    _eventsCache = events;
    _cacheExpiry = Date.now() + CACHE_TTL;
    return { success: true, events: events.slice(0, maxResults), count: events.length, cached: false, source: "ics" };
  } catch (e) {
    return { success: false, error: e.message, events: [] };
  }
}

// 2026-12-21 — G3: an ICS-only calendar is connected (isConnected() === true)
// but read-only. Write ops used to answer "No calendar connected", which
// contradicted the connected state shown in Settings.
const ICS_READONLY_ERROR =
  "Calendar is connected as a read-only ICS feed. To add, edit or delete events, connect Google Calendar in Settings → Connections.";

function _notWritableError() {
  if (_icsUrl) {
    return { success: false, error: ICS_READONLY_ERROR, readOnly: true };
  }
  return { success: false, error: "No calendar connected" };
}

function isConnected() {
  // G2 — a connected CalDAV / Microsoft Calendar connector counts as connected
  return (!!_calendarProvider && !!_oauthTokens) || !!_icsUrl || !!_getCalendarConnector();
}

function getStatus() {
  return {
    connected: isConnected(),
    provider: _calendarProvider,
    cachedEvents: _eventsCache.length,
    cacheExpiry: _cacheExpiry ? new Date(_cacheExpiry).toISOString() : null,
  };
}

// ── Aliases for tool-executor compatibility ──────────────────────────────
// Tool-executor calls findFreeSlots / getTodaySchedule / getMeetingPrep
const findFreeSlots = findAvailableSlots;
const getTodaySchedule = getTodaySummary;
const getMeetingPrep = generateMeetingPrep;

/**
 * Synchronous peek at the cached upcoming events — prompt builders are sync and
 * cannot await getUpcomingEvents(). Returns [] when the cache is empty or stale
 * (no network, never throws).
 * [usr 2026-12-22] Lets the USER SETUP block show the next appointments instead
 * of only "Calendar: connected".
 */
function peekCachedEvents(limit = 3) {
  try {
    const n = Math.max(1, Number(limit) || 3);
    if (!Array.isArray(_eventsCache) || _eventsCache.length === 0) return [];
    if (Date.now() >= _cacheExpiry) return [];
    return _eventsCache.slice(0, n);
  } catch (e) {
    console.debug("[CalendarIntelligence] peekCachedEvents skipped:", (e && e.message) || e);
    return [];
  }
}

// ── Module exports ────────────────────────────────────────────────────────
module.exports = {
  initCalendarIntelligence,
  updateConfig,
  getUpcomingEvents,
  getPastEvents,
  peekCachedEvents,
  checkConflicts,
  findAvailableSlots,
  generateMeetingPrep,
  createEvent,
  deleteEvent,
  updateEvent,
  getTodaySummary,
  getTodaySchedule,
  findFreeSlots,
  getMeetingPrep,
  isConnected,
  getStatus,
};
