// ============================================
// YOYAI Microsoft Calendar (Outlook) Connector
// Calendar events, meetings, availability
// Auth: OAuth Access Token (Microsoft Graph)
// API: https://docs.microsoft.com/en-us/graph/api/resources/calendar
// ============================================

const BaseConnector = require("../base-connector");

// Transport-shaped config for the shared BaseConnector._requestBearerJson owner.
const MS_GRAPH = {
  hostname: "graph.microsoft.com",
  pathPrefix: "/v1.0",
  errorPrefix: "Microsoft Calendar error ",
  unauthorizedMsg: "Invalid or expired Microsoft access token.",
  forbiddenMsg: "Insufficient permissions. Add Calendars.ReadWrite scope.",
  invalidMsg: "Invalid Microsoft Graph API response",
  timeoutMsg: "Microsoft Graph API timeout",
};

class MicrosoftCalendarConnector extends BaseConnector {
  constructor() {
    super("microsoft-calendar", {
      name: "Microsoft Calendar",
      category: "productivity",
      authType: "oauth",
      description: "Read and manage Outlook calendar events, check availability and create meetings.",
      requiredFields: [
        {
          key: "accessToken",
          label: "OAuth Access Token",
          type: "password",
          placeholder: "eyJ0eXAi...",
          help: "Microsoft OAuth access token with Calendars.ReadWrite scope. Use Azure portal → App registrations → add Calendars.ReadWrite permission.",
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
                description: "Look-ahead days",
              },
              limit: { type: "number", default: 20 },
              calendarId: {
                type: "string",
                description: "Calendar ID (default: primary)",
              },
            },
            required: [],
          },
        },
        {
          name: "get_event",
          description: "Get a specific event by ID.",
          parameters: {
            type: "object",
            properties: { eventId: { type: "string" } },
            required: ["eventId"],
          },
        },
        {
          name: "create_event",
          description: "Create a calendar event.",
          parameters: {
            type: "object",
            properties: {
              subject: { type: "string" },
              start: { type: "string", description: "ISO 8601 datetime" },
              end: { type: "string", description: "ISO 8601 datetime" },
              timeZone: { type: "string", default: "UTC" },
              attendees: {
                type: "array",
                items: { type: "string" },
                description: "Email addresses",
              },
              location: { type: "string" },
              body: { type: "string" },
              isOnlineMeeting: { type: "boolean", default: false },
            },
            required: ["subject", "start", "end"],
          },
        },
        {
          name: "update_event",
          description: "Update an event subject, time or location.",
          parameters: {
            type: "object",
            properties: {
              eventId: { type: "string" },
              subject: { type: "string" },
              start: { type: "string" },
              end: { type: "string" },
              timeZone: { type: "string", default: "UTC" },
              location: { type: "string" },
            },
            required: ["eventId"],
          },
        },
        {
          name: "delete_event",
          description: "Delete a calendar event.",
          parameters: {
            type: "object",
            properties: { eventId: { type: "string" } },
            required: ["eventId"],
          },
        },
        {
          name: "list_calendars",
          description: "List all calendars in the account.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "get_schedule",
          description: "Get free/busy schedule for one or more email addresses.",
          parameters: {
            type: "object",
            properties: {
              emails: { type: "array", items: { type: "string" } },
              startTime: { type: "string", description: "ISO 8601" },
              endTime: { type: "string", description: "ISO 8601" },
              timeZone: { type: "string", default: "UTC" },
            },
            required: ["emails", "startTime", "endTime"],
          },
        },
        {
          name: "find_meeting_times",
          description: "Suggest available meeting times for attendees.",
          parameters: {
            type: "object",
            properties: {
              attendees: {
                type: "array",
                items: { type: "string" },
                description: "Email addresses",
              },
              durationMinutes: { type: "number", default: 60 },
              timeZone: { type: "string", default: "UTC" },
            },
            required: ["attendees"],
          },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return this._requestBearerJson(MS_GRAPH, method, path, body);
  }

  _calBase(calId) {
    return calId ? `/me/calendars/${calId}/events` : "/me/events";
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessToken) return { success: false, message: "Access Token is required." };
      const d = await this._request("GET", "/me?$select=displayName,mail,userPrincipalName");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Microsoft Calendar connected: ${d.displayName} (${d.mail || d.userPrincipalName})`,
      };
    } catch (e) {
      return { success: false, message: `Microsoft Calendar: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Microsoft Calendar is not connected." };
    try {
      switch (toolName) {
        case "list_events": {
          const now = new Date();
          const end = new Date(Date.now() + (args.days || 7) * 86400000);
          const base = this._calBase(args.calendarId);
          const d = await this._request(
            "GET",
            `${base}?$top=${args.limit || 20}&$orderby=start/dateTime&$filter=start/dateTime ge '${now.toISOString()}' and start/dateTime le '${end.toISOString()}'&$select=id,subject,start,end,location,isOnlineMeeting,webLink`,
          );
          return {
            success: true,
            events: (d.value || []).map((e) => ({
              id: e.id,
              subject: e.subject,
              start: e.start?.dateTime,
              end: e.end?.dateTime,
              location: e.location?.displayName,
              isOnline: e.isOnlineMeeting,
              url: e.webLink,
            })),
          };
        }
        case "get_event": {
          const d = await this._request(
            "GET",
            `/me/events/${args.eventId}?$select=id,subject,start,end,location,attendees,body,isOnlineMeeting,onlineMeeting`,
          );
          return {
            success: true,
            event: {
              id: d.id,
              subject: d.subject,
              start: d.start?.dateTime,
              end: d.end?.dateTime,
              location: d.location?.displayName,
              attendees: d.attendees?.map((a) => ({
                email: a.emailAddress?.address,
                name: a.emailAddress?.name,
                status: a.status?.response,
              })),
              body: d.body?.content?.replace(/<[^>]+>/g, "").slice(0, 300),
              meetingUrl: d.onlineMeeting?.joinUrl,
            },
          };
        }
        case "create_event": {
          const body = {
            subject: args.subject,
            start: { dateTime: args.start, timeZone: args.timeZone || "UTC" },
            end: { dateTime: args.end, timeZone: args.timeZone || "UTC" },
            isOnlineMeeting: args.isOnlineMeeting || false,
          };
          if (args.location) body.location = { displayName: args.location };
          if (args.body) body.body = { contentType: "text", content: args.body };
          if (args.attendees?.length)
            body.attendees = args.attendees.map((email) => ({
              emailAddress: { address: email },
              type: "required",
            }));
          const d = await this._request("POST", "/me/events", body);
          return {
            success: true,
            eventId: d.id,
            subject: d.subject,
            webLink: d.webLink,
            meetingUrl: d.onlineMeeting?.joinUrl,
          };
        }
        case "update_event": {
          const body = {};
          if (args.subject) body.subject = args.subject;
          if (args.location) body.location = { displayName: args.location };
          if (args.start)
            body.start = {
              dateTime: args.start,
              timeZone: args.timeZone || "UTC",
            };
          if (args.end) body.end = { dateTime: args.end, timeZone: args.timeZone || "UTC" };
          const d = await this._request("PATCH", `/me/events/${args.eventId}`, body);
          return {
            success: true,
            eventId: d.id,
            subject: d.subject,
            message: "Event updated.",
          };
        }
        case "delete_event": {
          await this._request("DELETE", `/me/events/${args.eventId}`);
          return { success: true, message: `Event ${args.eventId} deleted.` };
        }
        case "list_calendars": {
          const d = await this._request("GET", "/me/calendars?$select=id,name,color,isDefaultCalendar,canEdit");
          return {
            success: true,
            calendars: (d.value || []).map((c) => ({
              id: c.id,
              name: c.name,
              isDefault: c.isDefaultCalendar,
              canEdit: c.canEdit,
              color: c.color,
            })),
          };
        }
        case "get_schedule": {
          const body = {
            schedules: args.emails,
            startTime: {
              dateTime: args.startTime,
              timeZone: args.timeZone || "UTC",
            },
            endTime: {
              dateTime: args.endTime,
              timeZone: args.timeZone || "UTC",
            },
            availabilityViewInterval: 30,
          };
          const d = await this._request("POST", "/me/calendar/getSchedule", body);
          return {
            success: true,
            schedules: (d.value || []).map((s) => ({
              email: s.scheduleId,
              workingHours: s.workingHours?.daysOfWeek,
              busySlots: (s.scheduleItems || []).map((i) => ({
                start: i.start?.dateTime,
                end: i.end?.dateTime,
                status: i.status,
                subject: i.subject,
              })),
            })),
          };
        }
        case "find_meeting_times": {
          const body = {
            attendees: (args.attendees || []).map((email) => ({
              emailAddress: { address: email },
              type: "required",
            })),
            meetingDuration: `PT${args.durationMinutes || 60}M`,
            returnSuggestionReasons: true,
          };
          const d = await this._request("POST", "/me/findMeetingTimes", body);
          return {
            success: true,
            suggestions: (d.meetingTimeSuggestions || []).slice(0, 5).map((s) => ({
              start: s.meetingTimeSlot?.start?.dateTime,
              end: s.meetingTimeSlot?.end?.dateTime,
              confidence: s.confidence,
              reason: s.suggestionReason,
            })),
          };
        }
        default:
          return { error: `Unknown Microsoft Calendar tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Microsoft Calendar error: ${e.message}` };
    }
  }
}

module.exports = MicrosoftCalendarConnector;
