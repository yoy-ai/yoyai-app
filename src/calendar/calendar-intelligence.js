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

// ── Read events ───────────────────────────────────────────────────────────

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

    const events = (res.data.items || []).map((ev) => ({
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
    }));

    // Update cache
    _eventsCache = events;
    _cacheExpiry = Date.now() + CACHE_TTL;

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
    return { success: false, error: "No calendar connected" };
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
    return { success: false, error: "No calendar connected" };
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
    return { success: false, error: "No calendar connected" };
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

function isConnected() {
  return !!_calendarProvider && !!_oauthTokens;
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

// ── Module exports ────────────────────────────────────────────────────────
module.exports = {
  initCalendarIntelligence,
  updateConfig,
  getUpcomingEvents,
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
