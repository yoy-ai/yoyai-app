// ============================================
// YOYAI Universal CalDAV Calendar Connector
// Covers: iCloud Calendar, Fastmail, Nextcloud, ProtonMail Calendar,
//         Zoho Calendar, Fruux, any CalDAV-compatible server
// Tools: list_events, create_event, update_event, delete_event, find_event
// Uses: Node.js built-in fetch (no external deps)
// ============================================

const BaseConnector = require("../base-connector");
const crypto = require("crypto");

// INTEGR-03 fix: all CalDAV fetches enforce a 15s timeout (parity with sibling connectors)
const _calFetch = (url, opts = {}) => fetch(url, { ...opts, signal: opts.signal || AbortSignal.timeout(15000) });

// RFC 5545 line folding: servers wrap long values with CRLF + single space/tab.
// Without unfolding, any folded SUMMARY/DESCRIPTION/LOCATION is silently truncated
// to its first physical line. (Proven: 7-char fold test returned only "…workshop for the")
const _unfoldIcal = (text) => String(text || "").replace(/\r?\n[ \t]/g, "");

function _icalGet(block, k) {
  const m = block.match(new RegExp(`${k}[^:]*:([^\\r\\n]+)`));
  return m ? m[1].trim() : null;
}

const CALDAV_PRESETS = {
  icloud: {
    url: "https://caldav.icloud.com",
    note: "Use an App-Specific Password from appleid.apple.com",
  },
  fastmail: { url: "https://caldav.fastmail.com/dav/", note: "" },
  nextcloud: {
    url: null,
    note: "Use your Nextcloud URL + /remote.php/dav/calendars/<user>/",
  },
  proton: {
    url: "https://calendar.proton.me/dav/",
    note: "Requires ProtonMail Bridge",
  },
  zoho: { url: "https://calendar.zoho.com/caldav/", note: "" },
};

class CalDavConnector extends BaseConnector {
  constructor() {
    super("caldav", {
      name: "Calendar (CalDAV)",
      category: "calendar",
      authType: "credentials",
      description:
        "Universal calendar connector via CalDAV. Works with iCloud, Fastmail, Nextcloud, ProtonMail, Zoho, and any CalDAV server.",
      requiredFields: [
        {
          key: "username",
          label: "Username / Email",
          type: "email",
          placeholder: "you@example.com",
          help: "Your email or CalDAV username",
        },
        {
          key: "password",
          label: "Password / App Password",
          type: "password",
          placeholder: "your password",
          help: "For iCloud, use an App-Specific Password from appleid.apple.com",
        },
        {
          key: "url",
          label: "CalDAV Server URL",
          type: "url",
          placeholder: "https://caldav.icloud.com",
          help: "Auto-filled for known providers. Leave blank for iCloud/Fastmail/Zoho.",
        },
      ],
      tools: [
        {
          name: "list_events",
          description: "List upcoming calendar events.",
          parameters: {
            type: "object",
            properties: {
              days: {
                type: "number",
                default: 7,
                description: "How many days ahead to fetch",
              },
            },
            required: [],
          },
        },
        {
          name: "find_event",
          description: "Search for events by title or keyword.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string" },
              days: { type: "number", default: 30 },
            },
            required: ["query"],
          },
        },
        {
          name: "create_event",
          description: "Create a new calendar event.",
          parameters: {
            type: "object",
            properties: {
              title: { type: "string" },
              start: {
                type: "string",
                description: "ISO 8601 datetime e.g. 2026-03-25T14:00:00",
              },
              end: { type: "string", description: "ISO 8601 datetime" },
              description: { type: "string" },
              location: { type: "string" },
              allDay: { type: "boolean", default: false },
            },
            required: ["title", "start", "end"],
          },
        },
        {
          name: "update_event",
          description: "Update an existing event by UID or title.",
          parameters: {
            type: "object",
            properties: {
              uid: {
                type: "string",
                description: "Event UID from list_events",
              },
              title: { type: "string" },
              start: { type: "string" },
              end: { type: "string" },
              description: { type: "string" },
              location: { type: "string" },
            },
            required: ["uid"],
          },
        },
        {
          name: "delete_event",
          description: "Delete a calendar event by UID.",
          parameters: {
            type: "object",
            properties: { uid: { type: "string" } },
            required: ["uid"],
          },
        },
      ],
    });
    this._calHomeCache = null;
  }

  getPreset(email) {
    if (!email) return null;
    const domain = (email.split("@")[1] || "").toLowerCase();
    if (domain.includes("icloud") || domain.includes("me.com") || domain.includes("mac.com"))
      return CALDAV_PRESETS.icloud;
    if (domain.includes("fastmail")) return CALDAV_PRESETS.fastmail;
    if (domain.includes("proton") || domain.includes("protonmail")) return CALDAV_PRESETS.proton;
    if (domain.includes("zoho")) return CALDAV_PRESETS.zoho;
    return null;
  }

  // â”€â”€ iCal helpers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  _fmtDate(iso, allDay = false) {
    const d = new Date(iso);
    const pad = (n) => String(n).padStart(2, "0");
    const ymd = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
    if (allDay) return { type: "DATE", val: ymd };
    const hms = `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    return { type: "DATETIME", val: `${ymd}T${hms}` };
  }

  _makeVCal(uid, { title, start, end, description = "", location = "", allDay = false }) {
    const s = this._fmtDate(start, allDay);
    const e = this._fmtDate(end, allDay);
    const now = new Date().toISOString().replace(/[-:]/g, "").split(".")[0] + "Z";
    const esc = (s) => (s || "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
    return [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//YOY AI//YOY//EN",
      "CALSCALE:GREGORIAN",
      "METHOD:PUBLISH",
      "BEGIN:VEVENT",
      `UID:${uid}`,
      `DTSTAMP:${now}`,
      `CREATED:${now}`,
      `LAST-MODIFIED:${now}`,
      allDay ? `DTSTART;VALUE=DATE:${s.val}` : `DTSTART:${s.val}`,
      allDay ? `DTEND;VALUE=DATE:${e.val}` : `DTEND:${e.val}`,
      `SUMMARY:${esc(title)}`,
      description ? `DESCRIPTION:${esc(description)}` : null,
      location ? `LOCATION:${esc(location)}` : null,
      "END:VEVENT",
      "END:VCALENDAR",
    ]
      .filter((l) => l !== null)
      .join("\r\n");
  }

  // â”€â”€ Discover calendar home URL â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  async _discoverCalHome(serverUrl, auth) {
    if (this._calHomeCache) return this._calHomeCache;
    try {
      const res = await _calFetch(serverUrl, {
        method: "PROPFIND",
        headers: {
          Authorization: `Basic ${auth}`,
          Depth: "0",
          "Content-Type": "application/xml",
          "User-Agent": "YOY-AI/1.0",
        },
        body: '<?xml version="1.0"?><D:propfind xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><C:calendar-home-set/><D:current-user-principal/></D:prop></D:propfind>',
      });
      const xml = await res.text();
      // Try calendar-home-set href
      const homeMatch = xml.match(/calendar-home-set[\s\S]*?<[^>]*href[^>]*>([^<]+)<\/[^>]*href>/);
      if (homeMatch?.[1]) {
        this._calHomeCache = new URL(homeMatch[1], serverUrl).href;
        return this._calHomeCache;
      }
    } catch (_) {
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    }
    this._calHomeCache = serverUrl;
    return serverUrl;
  }

  // â”€â”€ PROPFIND to list calendar collections â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  async _listCalendars(calHome, auth) {
    try {
      const res = await _calFetch(calHome, {
        method: "PROPFIND",
        headers: {
          Authorization: `Basic ${auth}`,
          Depth: "1",
          "Content-Type": "application/xml",
        },
        body: '<?xml version="1.0"?><D:propfind xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><D:resourcetype/><D:displayname/></D:prop></D:propfind>',
      });
      const xml = await res.text();
      // Find collection hrefs that contain calendar resourcetype
      const urls = [];
      const sections = xml.split("<D:response>");
      for (const sec of sections.slice(1)) {
        if (sec.includes("calendar") && sec.includes("<D:href>")) {
          const m = sec.match(/<D:href>([^<]+)<\/D:href>/);
          if (m) urls.push(new URL(m[1], calHome).href);
        }
      }
      return urls.length ? urls : [calHome];
    } catch (_) {
      return [calHome];
    }
  }

  // â”€â”€ Connection test â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  async testConnection() {
    try {
      this.loadCredentials();
      const { username, password, url } = this.credentials || {};
      if (!username || !password)
        return {
          success: false,
          message: "Username and password are required.",
        };
      const serverUrl = url || this.getPreset(username)?.url;
      if (!serverUrl)
        return {
          success: false,
          message: "CalDAV server URL required. Please enter your CalDAV server URL.",
        };
      const auth = Buffer.from(`${username}:${password}`).toString("base64");
      const res = await _calFetch(serverUrl, {
        method: "PROPFIND",
        headers: {
          Authorization: `Basic ${auth}`,
          Depth: "0",
          "Content-Type": "application/xml",
          "User-Agent": "YOY-AI/1.0",
        },
        body: '<?xml version="1.0"?><D:propfind xmlns:D="DAV:"><D:prop><D:resourcetype/><D:displayname/></D:prop></D:propfind>',
      }).catch((e) => ({ ok: false, status: 0, error: e.message }));
      if (!res.ok && res.status === 0)
        return {
          success: false,
          message: `Cannot reach server: ${res.error || "network error"}`,
        };
      if (res.status === 401) return { success: false, message: "Incorrect username or password." };
      if (res.status === 404)
        return {
          success: false,
          message: `CalDAV path not found at ${serverUrl}. Check your server URL.`,
        };
      if (res.status >= 200 && res.status < 500) {
        this.connected = true;
        this.accountEmail = username;
        this._calHomeCache = null; // reset cache
        this.lastValidatedAt = new Date().toISOString();
        return {
          success: true,
          message: `CalDAV calendar connected for ${username}`,
        };
      }
      return {
        success: false,
        message: `CalDAV server returned status ${res.status}`,
      };
    } catch (e) {
      this.connected = false;
      return { success: false, message: `CalDAV test failed: ${e.message}` };
    }
  }

  // â”€â”€ Tool execution â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "CalDAV calendar is not connected." };
    const { username, password, url } = this.credentials || {};
    const serverUrl = url || this.getPreset(username)?.url;
    if (!serverUrl) return { error: "CalDAV server URL not configured." };
    const auth = Buffer.from(`${username}:${password}`).toString("base64");

    try {
      const calHome = await this._discoverCalHome(serverUrl, auth);
      if (toolName === "list_events" || toolName === "find_event")
        return await this._listOrFindEvents(toolName, args, calHome, auth);
      if (toolName === "create_event") return await this._createEvent(args, calHome, auth);
      if (toolName === "update_event") return await this._updateEvent(args, calHome, auth);
      if (toolName === "delete_event") return await this._deleteEvent(args, calHome, auth);
      return { error: `Unknown CalDAV tool: ${toolName}` };
    } catch (e) {
      return { error: `CalDAV error: ${e.message}` };
    }
  }

  // â”€â”€ list_events â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  async _listOrFindEvents(toolName, args, calHome, auth) {
    const hdrs = {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/xml",
      "User-Agent": "YOY-AI/1.0",
    };
    const days = args?.days || 7;
    const now = new Date();
    const end = new Date(now.getTime() + days * 86400000);
    const fmt = (d) => d.toISOString().replace(/[-:]/g, "").split(".")[0] + "Z";
    const calUrls = await this._listCalendars(calHome, auth);
    const allEvents = [];
    for (const calUrl of calUrls) {
      const reportBody = `<?xml version="1.0" encoding="UTF-8"?>
<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:prop><D:getetag/><C:calendar-data/></D:prop>
  <C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="VEVENT">
    <C:time-range start="${fmt(now)}" end="${fmt(end)}"/>
  </C:comp-filter></C:comp-filter></C:filter>
</C:calendar-query>`;
      const res = await _calFetch(calUrl, {
        method: "REPORT",
        headers: {
          ...hdrs,
          Depth: "1",
          "Content-Type": "application/xml; charset=utf-8",
        },
        body: reportBody,
      });
      if (!res.ok && res.status !== 207) continue;
      const xml = await res.text();
      const blocks = (xml.match(/BEGIN:VEVENT[\s\S]*?END:VEVENT/g) || []).map(_unfoldIcal);
      for (const block of blocks) {
        const get = (k) => _icalGet(block, k);
        // Also get event URL from surrounding response
        allEvents.push({
          uid: get("UID"),
          summary: get("SUMMARY") || "(no title)",
          start: get("DTSTART"),
          end: get("DTEND"),
          location: get("LOCATION"),
          description: get("DESCRIPTION"),
        });
      }
    }
    allEvents.sort((a, b) => (a.start || "").localeCompare(b.start || ""));
    if (toolName === "find_event") {
      const q = (args.query || "").toLowerCase();
      const matches = allEvents.filter(
        (e) =>
          (e.summary || "").toLowerCase().includes(q) ||
          (e.description || "").toLowerCase().includes(q) ||
          (e.location || "").toLowerCase().includes(q),
      );
      return { success: true, events: matches, query: args.query };
    }
    return {
      success: true,
      events: allEvents,
      days,
      count: allEvents.length,
    };
  }

  // â”€â”€ create_event â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  async _createEvent(args, calHome, auth) {
    if (!args?.title || !args?.start || !args?.end) return { error: "title, start, and end are required." };
    const uid = `yoy-${Date.now()}-${crypto.randomBytes(6).toString("hex")}@yoy.ai`;
    const ical = this._makeVCal(uid, args);
    const calUrls = await this._listCalendars(calHome, auth);
    const calUrl = calUrls[0] || calHome;
    const eventUrl = calUrl.replace(/\/?$/, "/") + uid + ".ics";
    const res = await _calFetch(eventUrl, {
      method: "PUT",
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "text/calendar; charset=utf-8",
        "User-Agent": "YOY-AI/1.0",
      },
      body: ical,
    });
    if (res.status === 201 || res.status === 204) {
      return {
        success: true,
        message: `Event "${args.title}" created.`,
        uid,
        url: eventUrl,
      };
    }
    return {
      error: `CalDAV create_event returned ${res.status}: ${await res.text()}`,
    };
  }

  // â”€â”€ update_event â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  async _updateEvent(args, calHome, auth) {
    if (!args?.uid) return { error: "uid is required to update an event." };
    // Fetch the original event to merge fields
    const calUrls = await this._listCalendars(calHome, auth);
    const calUrl = calUrls[0] || calHome;
    const eventUrl = calUrl.replace(/\/?$/, "/") + args.uid + ".ics";
    const getRes = await _calFetch(eventUrl, {
      headers: { Authorization: `Basic ${auth}` },
    });
    let original = {};
    if (getRes.ok) {
      const raw = _unfoldIcal(await getRes.text());
      const get = (k) => _icalGet(raw, k);
      original = {
        title: get("SUMMARY"),
        start: get("DTSTART"),
        end: get("DTEND"),
        description: get("DESCRIPTION"),
        location: get("LOCATION"),
      };
    }
    const merged = {
      title: args.title || original.title,
      start: args.start || original.start,
      end: args.end || original.end,
      description: args.description !== undefined ? args.description : original.description,
      location: args.location !== undefined ? args.location : original.location,
    };
    const ical = this._makeVCal(args.uid, merged);
    const putRes = await _calFetch(eventUrl, {
      method: "PUT",
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "text/calendar; charset=utf-8",
        "If-Match": "*",
        "User-Agent": "YOY-AI/1.0",
      },
      body: ical,
    });
    if (putRes.status === 200 || putRes.status === 204)
      return { success: true, message: `Event updated.`, uid: args.uid };
    return { error: `CalDAV update_event returned ${putRes.status}` };
  }

  // â”€â”€ delete_event â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  async _deleteEvent(args, calHome, auth) {
    if (!args?.uid) return { error: "uid is required." };
    const calUrls = await this._listCalendars(calHome, auth);
    const calUrl = calUrls[0] || calHome;
    const eventUrl = calUrl.replace(/\/?$/, "/") + args.uid + ".ics";
    const res = await _calFetch(eventUrl, {
      method: "DELETE",
      headers: {
        Authorization: `Basic ${auth}`,
        "User-Agent": "YOY-AI/1.0",
      },
    });
    if (res.status === 200 || res.status === 204 || res.status === 404)
      return { success: true, message: `Event ${args.uid} deleted.` };
    return { error: `CalDAV delete returned ${res.status}` };
  }
}

module.exports = CalDavConnector;
