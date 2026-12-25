// ============================================
// YOYAI Google Calendar Connector
// Runtime truth:
// - OAuth mode: read/write calendar events via Google Calendar REST API
// - Uses the same Google OAuth token as Gmail (calendar scope)
// - Full CRUD: list, search, create, update, delete, find free slots
// ============================================

const BaseConnector = require("../base-connector");
const oauth = require("../oauth");
const calendarCache = require("../../calendar/calendar-sync-cache");

class GoogleCalendarConnector extends BaseConnector {
  constructor() {
    super("gcalendar", {
      name: "Google Calendar",
      category: "business",
      authType: "oauth2",
      description:
        "Google Calendar integration with full read/write access. View, create, update, and delete events via OAuth.",
      requiredFields: [],
      tools: [
        {
          name: "list_events",
          description: "List upcoming calendar events. Shows title, date/time, location.",
          parameters: {
            type: "object",
            properties: {
              days: { type: "number", description: "Number of days ahead to look (default 7)", default: 7 },
              maxResults: { type: "number", description: "Max events to return (default 10)", default: 10 },
              calendarId: {
                type: "string",
                description: "Calendar ID (default: primary)",
                default: "primary",
              },
            },
            required: [],
          },
        },
        {
          name: "search_events",
          description: "Search calendar events by keyword.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string", description: "Search term (matches event title/description)" },
              days: { type: "number", description: "Number of days ahead to search", default: 30 },
            },
            required: ["query"],
          },
        },
        {
          name: "todays_schedule",
          description: "Get today's full schedule with all events.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "create_event",
          description: "Create a new calendar event.",
          parameters: {
            type: "object",
            properties: {
              title: { type: "string", description: "Event title" },
              date: { type: "string", description: "Date in YYYY-MM-DD format" },
              startTime: { type: "string", description: "Start time in HH:MM format (24h)" },
              endTime: { type: "string", description: "End time in HH:MM format (24h)" },
              description: { type: "string", description: "Event description/notes" },
              location: { type: "string", description: "Event location" },
              attendees: {
                type: "array",
                items: { type: "string" },
                description: "Email addresses of attendees",
              },
            },
            required: ["title", "date", "startTime", "endTime"],
          },
        },
        {
          name: "update_event",
          description: "Update an existing calendar event.",
          parameters: {
            type: "object",
            properties: {
              eventId: { type: "string", description: "Google Calendar event ID" },
              title: { type: "string", description: "New event title" },
              date: { type: "string", description: "New date in YYYY-MM-DD format" },
              startTime: { type: "string", description: "New start time in HH:MM format (24h)" },
              endTime: { type: "string", description: "New end time in HH:MM format (24h)" },
              description: { type: "string", description: "New description" },
              location: { type: "string", description: "New location" },
            },
            required: ["eventId"],
          },
        },
        {
          name: "delete_event",
          description: "Delete a calendar event.",
          parameters: {
            type: "object",
            properties: {
              eventId: { type: "string", description: "Google Calendar event ID" },
            },
            required: ["eventId"],
          },
        },
        {
          name: "find_free_slots",
          description: "Find available time slots in the calendar.",
          parameters: {
            type: "object",
            properties: {
              date: { type: "string", description: "Date to check in YYYY-MM-DD format" },
              durationMinutes: {
                type: "number",
                description: "Required slot duration in minutes (default 30)",
                default: 30,
              },
              workingHoursStart: { type: "string", description: "Working day start (default 09:00)", default: "09:00" },
              workingHoursEnd: { type: "string", description: "Working day end (default 17:00)", default: "17:00" },
            },
            required: ["date"],
          },
        },
        {
          name: "get_event",
          description: "Get full details of a specific calendar event.",
          parameters: {
            type: "object",
            properties: {
              eventId: { type: "string", description: "Google Calendar event ID" },
            },
            required: ["eventId"],
          },
        },
        {
          name: "sync_now",
          description:
            "Refresh the local Calendar mirror now using incremental sync (Google syncToken), then read from cache. Call this when the user needs the freshest calendar state.",
          parameters: { type: "object", properties: {} },
        },
        {
          name: "sync_status",
          description:
            "Report the freshness of the local Calendar mirror: events cached, last sync time, sync mode and whether an incremental token is held. Read-only. Call before sync_now to decide whether a refresh is actually needed.",
          parameters: { type: "object", properties: {} },
        },
      ],
    });
  }

  // ============================================
  // INTERNAL: Get valid OAuth token
  // ============================================
  async _getAccessToken() {
    // Try google-calendar token first, then gmail, then google-drive
    let token = await oauth.getValidAccessToken("google-calendar").catch(() => null);
    if (!token) token = await oauth.getValidAccessToken("gmail").catch(() => null);
    if (!token) token = await oauth.getValidAccessToken("gmail-realtime").catch(() => null);
    if (!token) token = await oauth.getValidAccessToken("google-drive").catch(() => null);
    if (!token) {
      throw new Error("Google Calendar not authorized. Please connect your Google account via the Connect page first.");
    }
    return token;
  }

  // ── Low-level Calendar API helpers ──────────────────────────────────────

  async _calRequest(endpoint, params = {}, calendarId = "primary") {
    const token = await this._getAccessToken();
    const calId = encodeURIComponent(calendarId);
    const url = new URL(`https://www.googleapis.com/calendar/v3/calendars/${calId}/${endpoint}`);
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
    });
    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: { message: res.statusText } }));
      throw new Error(err?.error?.message || `Calendar API error ${res.status}`);
    }
    return await res.json();
  }

  async _calWrite(method, endpoint, body = null, calendarId = "primary") {
    const token = await this._getAccessToken();
    const calId = encodeURIComponent(calendarId);
    const url = `https://www.googleapis.com/calendar/v3/calendars/${calId}/${endpoint}`;
    const opts = {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
    };
    if (body) opts.body = JSON.stringify(body);
    opts.signal = AbortSignal.timeout(15000);
    const res = await fetch(url, opts);
    if (res.status === 204) return {};
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: { message: res.statusText } }));
      throw new Error(err?.error?.message || `Calendar write error ${res.status}`);
    }
    const ct = res.headers.get("content-type") || "";
    return ct.includes("json") ? await res.json() : {};
  }

  // ── Event formatting ────────────────────────────────────────────────────

  _formatEvent(e) {
    return {
      id: e.id,
      title: e.summary || "(No title)",
      start: e.start?.dateTime || e.start?.date || "unknown",
      end: e.end?.dateTime || e.end?.date || "unknown",
      location: e.location || "",
      description: e.description || "",
      attendees: (e.attendees || []).map((a) => ({ email: a.email, name: a.displayName, status: a.responseStatus })),
      creator: e.creator?.email || "",
      status: e.status || "",
      htmlLink: e.htmlLink || "",
    };
  }

  // ============================================
  // CONNECTION MANAGEMENT
  // ============================================

  loadCredentials() {
    try {
      const conn =
        oauth.getStoredConnection("google-calendar") ||
        oauth.getStoredConnection("gmail") ||
        oauth.getStoredConnection("gmail-realtime") ||
        oauth.getStoredConnection("google-drive");
      if (conn?.accessToken) {
        this.connected = true;
        this.accountEmail = conn.email || conn.accountEmail || null;
        this.credentials = { oauthConnected: true };
        return this.credentials;
      }
    } catch (_) {
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    }
    this.connected = false;
    this.credentials = null;
    return null;
  }

  async testConnection() {
    try {
      this.loadCredentials();
      const token = await this._getAccessToken();
      if (!token) {
        return {
          success: false,
          message: "No valid Google OAuth token found. Please connect your Google account first.",
        };
      }

      // List calendar list to confirm access
      const calList = await fetch("https://www.googleapis.com/calendar/v3/users/me/calendarList", {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        signal: AbortSignal.timeout(15000),
      }).then((r) => r.json());

      const primary = (calList.items || []).find((c) => c.primary);
      this.connected = true;
      this.accountEmail = primary?.id || null;
      this.lastValidatedAt = new Date().toISOString();

      return {
        success: true,
        message: `Google Calendar connected. ${calList.items?.length || 0} calendars found. Primary: ${primary?.summary || "unknown"}.`,
        calendars: (calList.items || []).map((c) => ({ id: c.id, name: c.summary, primary: !!c.primary })),
      };
    } catch (e) {
      this.connected = false;
      this.lastError = e.message;
      return {
        success: false,
        message: `Google Calendar connection failed: ${e.message}`,
      };
    }
  }

  // ============================================
  // TOOLS
  // ============================================

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) {
      return {
        error: "Google Calendar is not connected. Please connect your Google account via the Connect page first.",
      };
    }

    try {
      switch (toolName) {
        case "list_events":
          return await this._listEvents(args || {});
        case "search_events":
          return await this._searchEvents(args || {});
        case "todays_schedule":
          return await this._todaysSchedule();
        case "create_event":
          return await this._createEvent(args || {});
        case "update_event":
          return await this._updateEvent(args || {});
        case "delete_event":
          return await this._deleteEvent(args || {});
        case "find_free_slots":
          return await this._findFreeSlots(args || {});
        case "get_event":
          return await this._getEvent(args || {});
        case "sync_now":
          return await this._syncNow();
        case "sync_status":
          return await this._syncStatus();
        default:
          return { error: `Unknown Google Calendar tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Google Calendar error: ${e.message}` };
    }
  }

  // ── Tool implementations ────────────────────────────────────────────────

  /** Lazy handle on the shared Calendar/Drive sync engine (cache-first reads). */
  _calendarSyncEngine() {
    try {
      return typeof this.calendarSyncProvider === "function" ? this.calendarSyncProvider() : null;
    } catch (_) {
      return null;
    }
  }

  /** Incremental Calendar sync into the local mirror (agent-callable). */
  async _syncNow() {
    const sync = this._calendarSyncEngine();
    if (!sync) return { success: false, error: "Calendar sync engine unavailable." };
    try {
      const r = await sync.syncCalendar({ calendarId: "primary" });
      return {
        success: true,
        mode: r.mode,
        added: r.added,
        updated: r.updated,
        removed: r.removed,
        total: r.total,
        message:
          "Calendar mirror refreshed (" +
          r.mode +
          ") - " +
          r.added +
          " added, " +
          r.updated +
          " updated, " +
          r.removed +
          " removed, " +
          r.total +
          " cached.",
      };
    } catch (e) {
      return { success: false, error: "Calendar sync failed: " + e.message };
    }
  }

  /** Report mirror freshness without touching the network (read-only). */
  async _syncStatus() {
    const sync = this._calendarSyncEngine();
    if (!sync || typeof sync.getStats !== "function") {
      return { success: false, error: "Calendar sync engine unavailable." };
    }
    try {
      const stats = sync.getStats();
      const src = (stats.sources || []).find((s) => s.key === "calendar:primary") || null;
      const lastSyncAt = src && src.lastSyncAt ? src.lastSyncAt : null;
      const ageMinutes = lastSyncAt ? Math.round((Date.now() - lastSyncAt) / 60000) : null;
      return {
        success: true,
        source: "calendar:primary",
        events: stats.events,
        lastSyncAt,
        ageMinutes,
        mode: src ? src.mode : null,
        hasToken: !!(src && src.hasToken),
        stale: lastSyncAt ? ageMinutes > 180 : true,
        message: lastSyncAt
          ? "Calendar mirror: " + stats.events + " events, last synced " + ageMinutes + " min ago."
          : "Calendar mirror: " + stats.events + " events, never synced.",
      };
    } catch (e) {
      return { success: false, error: "Calendar sync status failed: " + e.message };
    }
  }

  async _listEvents({ days = 7, maxResults = 10, calendarId = "primary" }) {
    const sync = this._calendarSyncEngine();
    const cached = calendarCache.cachedCalendarEvents(sync, { days, maxResults, calendarId });
    if (cached) return cached;

    const now = new Date();
    const future = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);

    const data = await this._calRequest(
      "events",
      {
        timeMin: now.toISOString(),
        timeMax: future.toISOString(),
        maxResults,
        singleEvents: true,
        orderBy: "startTime",
      },
      calendarId,
    );

    const events = (data.items || []).map((e) => this._formatEvent(e));
    calendarCache.scheduleRefresh(sync, "calendar", { calendarId });
    return { success: true, events, total: events.length, period: `Next ${days} days` };
  }

  async _searchEvents({ query, days = 30 }) {
    const now = new Date();
    const future = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);

    const data = await this._calRequest("events", {
      timeMin: now.toISOString(),
      timeMax: future.toISOString(),
      q: query,
      maxResults: 20,
      singleEvents: true,
      orderBy: "startTime",
    });

    const events = (data.items || []).map((e) => this._formatEvent(e));
    return { success: true, events, query, total: events.length };
  }

  async _todaysSchedule() {
    const now = new Date();
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const endOfDay = new Date(startOfDay.getTime() + 24 * 60 * 60 * 1000);

    const data = await this._calRequest("events", {
      timeMin: startOfDay.toISOString(),
      timeMax: endOfDay.toISOString(),
      singleEvents: true,
      orderBy: "startTime",
    });

    const events = (data.items || []).map((e) => this._formatEvent(e));
    return {
      success: true,
      date:
        now.getFullYear() +
        "-" +
        String(now.getMonth() + 1).padStart(2, "0") +
        "-" +
        String(now.getDate()).padStart(2, "0"),
      events,
      total: events.length,
      message: events.length > 0 ? `${events.length} events today.` : "No events today.",
    };
  }

  async _createEvent({ title, date, startTime, endTime, description, location, attendees }) {
    if (!title || !date || !startTime || !endTime) {
      return { success: false, error: "title, date, startTime, and endTime are required." };
    }

    const startDateTime = `${date}T${startTime}:00`;
    const endDateTime = `${date}T${endTime}:00`;

    const event = {
      summary: title,
      start: {
        dateTime: startDateTime,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "Australia/Sydney",
      },
      end: { dateTime: endDateTime, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "Australia/Sydney" },
    };

    if (description) event.description = description;
    if (location) event.location = location;
    if (attendees?.length) {
      event.attendees = attendees.map((email) => ({ email }));
    }

    const result = await this._calWrite("POST", "events", event);
    return {
      success: true,
      event: this._formatEvent(result),
      message: `Event "${title}" created for ${date} ${startTime}-${endTime}.`,
      htmlLink: result.htmlLink || "",
    };
  }

  async _updateEvent({ eventId, title, date, startTime, endTime, description, location }) {
    if (!eventId) return { success: false, error: "eventId is required." };

    // Get existing event first
    const existing = await this._calRequest(`events/${eventId}`);

    // Build update patch
    const patch = {};
    if (title) patch.summary = title;
    if (description !== undefined) patch.description = description;
    if (location !== undefined) patch.location = location;

    // Handle date/time changes
    if (date || startTime || endTime) {
      const origStart = existing.start?.dateTime || existing.start?.date;
      const origEnd = existing.end?.dateTime || existing.end?.date;

      if (date || startTime) {
        const d = date || origStart.split("T")[0];
        const t = startTime || origStart.split("T")[1]?.substring(0, 5) || "09:00";
        patch.start = { dateTime: `${d}T${t}:00`, timeZone: existing.start?.timeZone || "Australia/Sydney" };
      }
      if (date || endTime) {
        const d = date || origEnd.split("T")[0];
        const t = endTime || origEnd.split("T")[1]?.substring(0, 5) || "10:00";
        patch.end = { dateTime: `${d}T${t}:00`, timeZone: existing.end?.timeZone || "Australia/Sydney" };
      }
    }

    const result = await this._calWrite("PATCH", `events/${eventId}`, patch);
    return {
      success: true,
      event: this._formatEvent(result),
      message: `Event "${result.summary || eventId}" updated.`,
    };
  }

  async _deleteEvent({ eventId }) {
    if (!eventId) return { success: false, error: "eventId is required." };

    await this._calWrite("DELETE", `events/${eventId}`);
    return {
      success: true,
      message: `Event ${eventId} deleted.`,
    };
  }

  async _findFreeSlots({ date, durationMinutes = 30, workingHoursStart = "09:00", workingHoursEnd = "17:00" }) {
    if (!date) return { success: false, error: "date is required." };

    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "Australia/Sydney";
    const dayStart = new Date(`${date}T${workingHoursStart}:00`);
    const dayEnd = new Date(`${date}T${workingHoursEnd}:00`);

    // Get all events for that day
    const data = await this._calRequest("events", {
      timeMin: dayStart.toISOString(),
      timeMax: dayEnd.toISOString(),
      singleEvents: true,
      orderBy: "startTime",
    });

    const busySlots = (data.items || [])
      .filter((e) => e.start?.dateTime && e.end?.dateTime) // skip all-day events
      .map((e) => ({
        start: new Date(e.start.dateTime),
        end: new Date(e.end.dateTime),
      }));

    // Calculate free slots
    const freeSlots = [];
    let cursor = new Date(dayStart);

    for (const busy of busySlots) {
      const gapMs = busy.start.getTime() - cursor.getTime();
      const gapMin = gapMs / 60000;
      if (gapMin >= durationMinutes) {
        freeSlots.push({
          start: cursor.toISOString(),
          end: busy.start.toISOString(),
          durationMinutes: Math.round(gapMin),
        });
      }
      cursor = new Date(Math.max(cursor.getTime(), busy.end.getTime()));
    }

    // Remaining time after last busy slot
    const finalGapMs = dayEnd.getTime() - cursor.getTime();
    const finalGapMin = finalGapMs / 60000;
    if (finalGapMin >= durationMinutes) {
      freeSlots.push({
        start: cursor.toISOString(),
        end: dayEnd.toISOString(),
        durationMinutes: Math.round(finalGapMin),
      });
    }

    return {
      success: true,
      date,
      workingHours: `${workingHoursStart}-${workingHoursEnd}`,
      freeSlots,
      totalFreeSlots: freeSlots.length,
      totalFreeMinutes: freeSlots.reduce((sum, s) => sum + s.durationMinutes, 0),
    };
  }

  async _getEvent({ eventId }) {
    if (!eventId) return { success: false, error: "eventId is required." };
    const result = await this._calRequest(`events/${eventId}`);
    return {
      success: true,
      event: this._formatEvent(result),
    };
  }
}

module.exports = GoogleCalendarConnector;
