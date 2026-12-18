// ============================================
// YOYAI iCloud Connector (Apple)
// One-card setup for Apple users: Apple ID + App-Specific Password
// connects BOTH iCloud Mail (IMAP) and iCloud Calendar (CalDAV).
//
// Composition pattern: reuses the existing ImapConnector and
// CalDavConnector engines internally — zero protocol code duplicated.
// iCloud Drive is NOT covered (Apple publishes no public API).
//
// Setup guide shown to users:
//   1. account.apple.com → Sign-In & Security → App-Specific Passwords
//   2. Generate a password (label e.g. "YOY AI")
//   3. Paste Apple ID + that password here. Done.
// ============================================

const BaseConnector = require("../base-connector");
const ImapConnector = require("./imap");
const CalDavConnector = require("./caldav");

const ICLOUD_IMAP = { host: "imap.mail.me.com", port: 993 };
const ICLOUD_SMTP = { host: "smtp.mail.me.com", port: 587, secure: false };
const ICLOUD_CALDAV_URL = "https://caldav.icloud.com";

// Email tools delegated to the IMAP engine
const EMAIL_TOOLS = ["read_inbox", "search_emails", "send_email", "reply_to_email"];
// Calendar tools delegated to the CalDAV engine (names per caldav.js)
const CAL_TOOLS = ["list_events", "create_event", "update_event", "delete_event", "find_event"];

class IcloudConnector extends BaseConnector {
  constructor() {
    super("icloud", {
      name: "iCloud (Mail + Calendar)",
      category: "email",
      authType: "credentials",
      description:
        "Apple iCloud in one step: connect your Apple ID once and get iCloud Mail (read, search, send, reply) AND iCloud Calendar (list, create, update, delete events). Uses an App-Specific Password — your real Apple password is never stored.",
      requiredFields: [
        {
          key: "appleId",
          label: "Apple ID",
          type: "email",
          placeholder: "you@icloud.com",
          help: "Your Apple ID email (e.g. name@icloud.com or name@gmail.com)",
        },
        {
          key: "appPassword",
          label: "App-Specific Password",
          type: "password",
          placeholder: "xxxx-xxxx-xxxx-xxxx",
          help: 'Go to account.apple.com → Sign-In & Security → App-Specific Passwords → generate one (label it "YOY AI") and paste it here. NOT your normal Apple password.',
        },
      ],
      tools: [
        // ── Email (via IMAP engine) ──
        {
          name: "read_inbox",
          description: "Read recent emails from the iCloud inbox.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 10 },
              unreadOnly: { type: "boolean", default: false },
            },
            required: [],
          },
        },
        {
          name: "search_emails",
          description: "Search iCloud emails by keyword, sender, or subject.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string" },
              limit: { type: "number", default: 10 },
            },
            required: ["query"],
          },
        },
        {
          name: "send_email",
          description: "Send an email from the iCloud account.",
          parameters: {
            type: "object",
            properties: {
              to: { type: "string", description: "Recipient email address" },
              subject: { type: "string" },
              body: { type: "string", description: "Plain text email body" },
              cc: { type: "string", description: "Optional CC addresses, comma-separated" },
            },
            required: ["to", "subject", "body"],
          },
        },
        {
          name: "reply_to_email",
          description: "Reply to an iCloud email by subject or sender.",
          parameters: {
            type: "object",
            properties: {
              to: { type: "string" },
              subject: { type: "string" },
              body: { type: "string" },
            },
            required: ["to", "subject", "body"],
          },
        },
        // ── Calendar (via CalDAV engine) ──
        {
          name: "list_events",
          description: "List upcoming iCloud Calendar events.",
          parameters: {
            type: "object",
            properties: {
              days: { type: "number", default: 7, description: "How many days ahead" },
            },
            required: [],
          },
        },
        {
          name: "create_event",
          description: "Create an event in iCloud Calendar.",
          parameters: {
            type: "object",
            properties: {
              title: { type: "string" },
              start: { type: "string", description: "ISO datetime, e.g. 2026-11-12T09:00:00" },
              end: { type: "string", description: "ISO datetime" },
              location: { type: "string" },
              notes: { type: "string" },
            },
            required: ["title", "start", "end"],
          },
        },
        {
          name: "update_event",
          description: "Update an existing iCloud Calendar event (by title match).",
          parameters: {
            type: "object",
            properties: {
              title: { type: "string", description: "Title of the event to update" },
              newTitle: { type: "string" },
              start: { type: "string" },
              end: { type: "string" },
              location: { type: "string" },
              notes: { type: "string" },
            },
            required: ["title"],
          },
        },
        {
          name: "delete_event",
          description: "Delete an iCloud Calendar event (by title match).",
          parameters: {
            type: "object",
            properties: { title: { type: "string" } },
            required: ["title"],
          },
        },
        {
          name: "find_event",
          description: "Search iCloud Calendar events by keyword.",
          parameters: {
            type: "object",
            properties: { query: { type: "string" } },
            required: ["query"],
          },
        },
      ],
    });

    // Composition: child engines, no protocol code of our own
    this._imap = new ImapConnector();
    this._caldav = new CalDavConnector();

    // Both children read credentials via loadCredentials(). We pin that method
    // on the instances so they source creds from OUR iCloud credential store —
    // no imap.json/caldav.json side-files are ever written or read.
    const self = this;
    this._imap.loadCredentials = function () {
      const c = self._mappedCreds();
      if (!c) return null;
      this.credentials = c.imap;
      this.connected = true;
      return this.credentials;
    };
    this._caldav.loadCredentials = function () {
      const c = self._mappedCreds();
      if (!c) return null;
      this.credentials = c.caldav;
      this.connected = true;
      return this.credentials;
    };
  }

  // Map stored iCloud creds into the shapes the two engines expect
  _mappedCreds() {
    this.loadCredentials(); // base impl: reads icloud.json
    const { appleId, appPassword } = this.credentials || {};
    if (!appleId || !appPassword) return null;
    return {
      imap: {
        email: appleId,
        password: appPassword,
        imapHost: ICLOUD_IMAP.host,
        imapPort: String(ICLOUD_IMAP.port),
        smtpHost: ICLOUD_SMTP.host,
        smtpPort: String(ICLOUD_SMTP.port),
      },
      caldav: {
        username: appleId,
        password: appPassword,
        url: ICLOUD_CALDAV_URL,
      },
    };
  }

  async testConnection() {
    const mapped = this._mappedCreds();
    if (!mapped) {
      return { success: false, message: "Apple ID and App-Specific Password are both required." };
    }
    // Validate mail first (fast fail on wrong password), then calendar.
    const mail = await this._imap.testConnection();
    if (!mail?.success) {
      return {
        success: false,
        message: `iCloud Mail failed: ${mail?.message || "unknown error"}. Double-check the App-Specific Password (generate a new one at account.apple.com if needed).`,
      };
    }
    const cal = await this._caldav.testConnection();
    if (!cal?.success) {
      // Mail works but calendar doesn't — still connect mail, report both.
      this.connected = true;
      this.saveCredentials(this.credentials);
      return {
        success: true,
        message: `iCloud Mail connected ✅. Calendar could not be verified (${cal?.message || "unknown"}) — events may still work; try listing events.`,
      };
    }
    this.connected = true;
    this.saveCredentials(this.credentials);
    return {
      success: true,
      message: `iCloud connected for ${mapped.imap.email} — Mail + Calendar both verified ✅`,
    };
  }

  disconnect() {
    super.disconnect();
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected || !this._mappedCreds()) {
      return {
        error: "iCloud is not connected. Set up your Apple ID + App-Specific Password first.",
      };
    }
    try {
      if (EMAIL_TOOLS.includes(toolName)) return await this._imap.executeTool(toolName, args || {});
      if (CAL_TOOLS.includes(toolName)) return await this._caldav.executeTool(toolName, args || {});
      return { error: `Unknown iCloud tool: ${toolName}` };
    } catch (e) {
      return { error: `iCloud ${toolName} failed: ${e.message}` };
    }
  }
}

module.exports = IcloudConnector;
