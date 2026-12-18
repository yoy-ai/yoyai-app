// ============================================
// YOYAI Calendly Connector
// Auth: Personal Access Token
// Tools: list_events, list_event_types, get_user, list_invitees
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class CalendlyConnector extends BaseConnector {
  constructor() {
    super("calendly", {
      name: "Calendly",
      category: "business",
      authType: "apikey",
      description: "Manage events, event types, and view invitees from your Calendly account.",
      requiredFields: [
        {
          key: "apiToken",
          label: "Personal Access Token",
          type: "password",
          placeholder: "token...",
          help: "Calendly → Integrations → API & Webhooks → Personal Access Tokens",
        },
      ],
      tools: [
        {
          name: "list_events",
          description: "List scheduled events. Shows event name, time, status, and invitee.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Max events to return (max 100)", default: 10 },
            },
            required: [],
          },
        },
        {
          name: "list_event_types",
          description: "List available event types (meeting types) in your account.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Max event types to return (max 100)", default: 10 },
            },
            required: [],
          },
        },
        {
          name: "get_user",
          description: "Get current user information and scheduling link.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_invitees",
          description: "List invitees for a specific event.",
          parameters: {
            type: "object",
            properties: {
              eventUri: { type: "string", description: "Event URI (from list_events)" },
            },
            required: ["eventUri"],
          },
        },
      ],
    });
  }

  _apiRequest(method, endpoint, data = null) {
    const options = {
      hostname: "api.calendly.com",
      path: endpoint,
      method: method,
      headers: {
        Authorization: `Bearer ${this.credentials.apiToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
    };

    return this._requestJson(options, {
      payload: data ? JSON.stringify(data) : "",
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.apiToken) {
        return { success: false, message: "API token is required." };
      }
      const result = await this._apiRequest("GET", "/users/me");
      return { success: true, message: `Connected! User: ${result.resource?.name || result.resource?.email}` };
    } catch (e) {
      return { success: false, message: `Calendly connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.apiToken) {
      return { error: "Calendly is not configured. Please add your API token." };
    }

    try {
      switch (toolName) {
        case "list_events":
          return await this._listEvents(args.limit || 10);
        case "list_event_types":
          return await this._listEventTypes(args.limit || 10);
        case "get_user":
          return await this._getUser();
        case "list_invitees":
          return await this._listInvitees(args.eventUri);
        default:
          return { error: `Unknown Calendly tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Calendly error: ${e.message}` };
    }
  }

  async _listEvents(limit) {
    const user = await this._apiRequest("GET", "/users/me");
    const userUri = user.resource?.uri;
    if (!userUri) throw new Error("Could not get user URI");

    const result = await this._apiRequest("GET", `/scheduled_events?user=${userUri}&count=${Math.min(limit, 100)}`);
    const events = (result.collection || []).map((e) => ({
      uri: e.uri,
      name: e.name,
      status: e.status,
      startTime: e.start_time,
      endTime: e.end_time,
      location: e.location?.type,
    }));
    return { success: true, events, total: events.length };
  }

  async _listEventTypes(limit) {
    const user = await this._apiRequest("GET", "/users/me");
    const userUri = user.resource?.uri;
    if (!userUri) throw new Error("Could not get user URI");

    const result = await this._apiRequest("GET", `/event_types?user=${userUri}&count=${Math.min(limit, 100)}`);
    const eventTypes = (result.collection || []).map((et) => ({
      uri: et.uri,
      name: et.name,
      duration: et.duration,
      schedulingUrl: et.scheduling_url,
    }));
    return { success: true, eventTypes, total: eventTypes.length };
  }

  async _getUser() {
    const result = await this._apiRequest("GET", "/users/me");
    const u = result.resource;
    return {
      success: true,
      user: {
        uri: u.uri,
        name: u.name,
        email: u.email,
        schedulingUrl: u.scheduling_url,
      },
    };
  }

  async _listInvitees(eventUri) {
    const result = await this._apiRequest("GET", `/scheduled_events/${encodeURIComponent(eventUri)}/invitees`);
    const invitees = (result.collection || []).map((i) => ({
      uri: i.uri,
      email: i.email,
      name: i.name,
      status: i.status,
      createdAt: i.created_at,
    }));
    return { success: true, invitees, total: invitees.length };
  }
}

module.exports = CalendlyConnector;
