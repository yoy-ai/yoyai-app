// ============================================
// YOYAI Microsoft 365 / Outlook Connector
// Auth: Access Token (OAuth2)
// Tools: list_emails, send_email, list_calendar_events, create_event, list_files
// ============================================

const BaseConnector = require("../base-connector");
const oauth = require("../oauth");

class Microsoft365Connector extends BaseConnector {
  constructor() {
    super("microsoft365", {
      name: "Microsoft 365 / Outlook",
      category: "business",
      authType: "oauth2",
      description: "Manage emails, calendar events, and files via Microsoft Graph API.",
      requiredFields: [
        {
          key: "accessToken",
          label: "Access Token",
          type: "password",
          placeholder: "eyJ0eXAi...",
          help: "Microsoft Azure AD OAuth2 access token with Mail.Read, Calendars.ReadWrite, Files.Read scopes",
        },
      ],
      tools: [
        {
          name: "list_emails",
          description: "List recent emails from inbox. Returns subject, from, received time.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of emails to return (max 50)", default: 10 },
            },
            required: [],
          },
        },
        {
          name: "send_email",
          description: "Send an email via Outlook.",
          parameters: {
            type: "object",
            properties: {
              to: { type: "string", description: "Recipient email address" },
              subject: { type: "string", description: "Email subject" },
              body: { type: "string", description: "Email body content (plain text)" },
            },
            required: ["to", "subject", "body"],
          },
        },
        {
          name: "list_calendar_events",
          description: "List upcoming calendar events.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of events to return", default: 10 },
            },
            required: [],
          },
        },
        {
          name: "create_event",
          description: "Create a new calendar event.",
          parameters: {
            type: "object",
            properties: {
              subject: { type: "string", description: "Event title" },
              start: { type: "string", description: "Start datetime (ISO 8601 format, e.g., 2024-01-15T09:00:00)" },
              end: { type: "string", description: "End datetime (ISO 8601 format, e.g., 2024-01-15T10:00:00)" },
              location: { type: "string", description: "Optional location" },
              body: { type: "string", description: "Optional description" },
            },
            required: ["subject", "start", "end"],
          },
        },
        {
          name: "list_files",
          description: "List files in OneDrive root folder.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of files to return", default: 20 },
            },
            required: [],
          },
        },
      ],
    });
  }

  // Microsoft Graph API helper
  _apiRequest(method, endpoint, data = null) {
    const postData = data ? JSON.stringify(data) : "";

    const options = {
      hostname: "graph.microsoft.com",
      path: `/v1.0/${endpoint}`,
      method: method,
      headers: {
        Authorization: `Bearer ${this.credentials.accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
    };

    // Transport owner: BaseConnector._requestJson.
    return this._requestJson(options, {
      payload: postData,
      timeoutMs: 15000,
      invalidMsg: "Invalid Microsoft Graph response",
      timeoutMsg: "Microsoft Graph API timeout",
      errorOf: BaseConnector.errorOfEnvelope("error.message", "message"),
    });
  }

  /**
   * Load credentials — checks BOTH the credential file AND the OAuth token
   * store (Microsoft OAuth sign-in from the Connect tab). This makes the
   * connector "aware" of an OAuth connection so the LLM receives
   * microsoft365__* tools after user authorizes.
   */
  loadCredentials() {
    // 1. Try credential file first (manual access token setup)
    const base = super.loadCredentials();
    if (base) return base;

    // 2. Check OAuth token store (Microsoft OAuth sign-in)
    try {
      const conn =
        oauth.getStoredConnection("microsoft") ||
        oauth.getStoredConnection("outlook") ||
        oauth.getStoredConnection("microsoft365");
      if (conn?.accessToken) {
        this.connected = true;
        this.accountEmail = conn.email || conn.accountEmail || null;
        this.credentials = { accessToken: conn.accessToken, oauthConnected: true, oauthProvider: "microsoft" };
        return this.credentials;
      }
    } catch (_) {
      /* non-fatal */
    }
    this.connected = false;
    this.credentials = null;
    return null;
  }

  async testConnection() {
    try {
      if (!this.credentials?.accessToken) {
        return { success: false, message: "Microsoft 365 access token is required." };
      }
      const me = await this._apiRequest("GET", "me");
      return { success: true, message: `Connected as ${me.displayName || me.mail || me.userPrincipalName}` };
    } catch (e) {
      return { success: false, message: `Microsoft 365 connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.accessToken) {
      return { error: "Microsoft 365 is not configured. Please add your access token." };
    }

    try {
      switch (toolName) {
        case "list_emails":
          return await this._listEmails(args.limit || 10);
        case "send_email":
          return await this._sendEmail(args);
        case "list_calendar_events":
          return await this._listCalendarEvents(args.limit || 10);
        case "create_event":
          return await this._createEvent(args);
        case "list_files":
          return await this._listFiles(args.limit || 20);
        default:
          return { error: `Unknown Microsoft 365 tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Microsoft 365 error: ${e.message}` };
    }
  }

  async _listEmails(limit) {
    const data = await this._apiRequest(
      "GET",
      `me/messages?$top=${Math.min(limit, 50)}&$select=subject,from,receivedDateTime,isRead&$orderby=receivedDateTime desc`,
    );
    const emails = data.value.map((e) => ({
      id: e.id,
      subject: e.subject,
      from: e.from?.emailAddress?.address,
      received: new Date(e.receivedDateTime).toLocaleString(),
      read: e.isRead,
    }));
    return { success: true, emails, total: emails.length };
  }

  async _sendEmail(args) {
    const payload = {
      message: {
        subject: args.subject,
        body: { contentType: "Text", content: args.body },
        toRecipients: [{ emailAddress: { address: args.to } }],
      },
      saveToSentItems: true,
    };
    const result = await this._apiRequest("POST", "me/sendMail", payload);
    return { success: true, message: `Email sent to ${args.to}` };
  }

  async _listCalendarEvents(limit) {
    const now = new Date().toISOString();
    const data = await this._apiRequest(
      "GET",
      `me/calendar/events?$top=${limit}&$select=subject,start,end,location,organizer&$orderby=start/dateTime`,
    );
    const events = data.value.map((e) => ({
      id: e.id,
      subject: e.subject,
      start: e.start?.dateTime,
      end: e.end?.dateTime,
      location: e.location?.displayName,
      organizer: e.organizer?.emailAddress?.name,
    }));
    return { success: true, events, total: events.length };
  }

  async _createEvent(args) {
    const payload = {
      subject: args.subject,
      start: { dateTime: args.start, timeZone: "UTC" },
      end: { dateTime: args.end, timeZone: "UTC" },
      location: args.location ? { displayName: args.location } : undefined,
      body: args.body ? { contentType: "Text", content: args.body } : undefined,
    };
    const result = await this._apiRequest("POST", "me/calendar/events", payload);
    return {
      success: true,
      event: { id: result.id, subject: result.subject },
      message: `Event "${args.subject}" created.`,
    };
  }

  async _listFiles(limit) {
    const data = await this._apiRequest(
      "GET",
      `me/drive/root/children?$top=${limit}&$select=name,size,createdDateTime,webUrl`,
    );
    const files = data.value.map((f) => ({
      name: f.name,
      size: f.size,
      created: new Date(f.createdDateTime).toLocaleDateString(),
      url: f.webUrl,
    }));
    return { success: true, files, total: files.length };
  }
}

module.exports = Microsoft365Connector;
