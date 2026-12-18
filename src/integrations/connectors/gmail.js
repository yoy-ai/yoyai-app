// ============================================
// YOYAI Gmail/SMTP Connector
// Auth: SMTP credentials (email + app password)
// Tools: send_email, draft_email
// ============================================

const BaseConnector = require("../base-connector");
const nodemailer = require("nodemailer");
const oauth = require("../oauth");
const boundary = require("../../runtime/util/boundary-fs");

class GmailConnector extends BaseConnector {
  constructor() {
    super("gmail", {
      name: "Gmail / Email (SMTP)",
      category: "business",
      authType: "smtp",
      description: "Send emails, draft messages, and manage email communication.",
      requiredFields: [
        {
          key: "email",
          label: "Email Address",
          type: "email",
          placeholder: "you@gmail.com",
          help: "Your Gmail address or any SMTP email",
        },
        {
          key: "password",
          label: "App Password",
          type: "password",
          placeholder: "xxxx xxxx xxxx xxxx",
          help: 'Gmail: Settings → Security → 2FA → App Passwords. Generate one for "Mail".',
        },
        {
          key: "smtpHost",
          label: "SMTP Server",
          type: "text",
          placeholder: "smtp.gmail.com",
          help: "Default: smtp.gmail.com (change for other providers)",
        },
        { key: "smtpPort", label: "SMTP Port", type: "number", placeholder: "587", help: "Default: 587 (TLS)" },
      ],
      tools: [
        {
          name: "send_email",
          description: "Send an email to one or more recipients. Use for sending messages, reports, notifications.",
          parameters: {
            type: "object",
            properties: {
              to: { type: "string", description: "Recipient email(s), comma-separated" },
              subject: { type: "string", description: "Email subject line" },
              body: { type: "string", description: "Email body (plain text or HTML)" },
              isHtml: { type: "boolean", description: "Set true if body contains HTML", default: false },
            },
            required: ["to", "subject", "body"],
          },
        },
        {
          name: "send_email_with_attachment",
          description: "Send an email with a file attachment.",
          parameters: {
            type: "object",
            properties: {
              to: { type: "string", description: "Recipient email(s)" },
              subject: { type: "string", description: "Email subject" },
              body: { type: "string", description: "Email body" },
              attachmentPath: { type: "string", description: "Full path to file to attach" },
            },
            required: ["to", "subject", "body", "attachmentPath"],
          },
        },
        {
          name: "digest",
          description:
            "One-call email briefing: fetches recent emails via Gmail API, auto-categorises (urgent/meetings/finance/newsletters) and returns a summary. Use when the user asks 'what's in my inbox', 'check my email', or wants a briefing. Much faster than fetching messages one by one.",
          parameters: {
            type: "object",
            properties: {
              max: { type: "number", description: "How many recent emails to fetch (default 20, max 50)" },
              unreadOnly: { type: "boolean", description: "Only fetch unread emails (default false)" },
              query: {
                type: "string",
                description: "Optional Gmail search query, e.g. 'from:boss@x.com' or 'newer_than:1d'",
              },
            },
          },
        },
      ],
    });
  }

  async testConnection() {
    try {
      const creds = this.credentials;
      if (creds?.oauthConnected) {
        // OAuth-based connection — verify by checking token validity
        const token = await oauth.getValidAccessToken("gmail").catch(() => null);
        if (!token) return { success: false, message: "Gmail OAuth token expired. Reconnect your Google account." };
        return {
          success: true,
          message: `Connected to Gmail via Google OAuth as ${this.accountEmail || "Google account"}`,
        };
      }
      if (!creds?.email || !creds.password) {
        return { success: false, message: "Email and app password are required." };
      }

      const transporter = nodemailer.createTransport({
        host: creds.smtpHost || "smtp.gmail.com",
        port: parseInt(creds.smtpPort, 10) || 587,
        secure: false,
        auth: { user: creds.email, pass: creds.password },
      });

      await transporter.verify();
      return { success: true, message: `Connected to ${creds.smtpHost || "smtp.gmail.com"} as ${creds.email}` };
    } catch (e) {
      return { success: false, message: `SMTP connection failed: ${e.message}` };
    }
  }

  /**
   * Load credentials — checks BOTH the SMTP credential file AND the
   * OAuth token store (Google OAuth sign-in from the Connect tab).
   * This is what makes the connector "aware" of an OAuth connection
   * so the LLM receives gmail__send_email tools after user authorizes.
   */
  loadCredentials() {
    // 1. Try SMTP credential file first (legacy/manual setup)
    const base = super.loadCredentials();
    if (base) return base;

    // 2. Check OAuth token store (Google OAuth sign-in)
    try {
      const conn = oauth.getStoredConnection("gmail");
      if (conn?.accessToken) {
        this.connected = true;
        this.accountEmail = conn.email || conn.accountEmail || null;
        this.credentials = { oauthConnected: true, oauthProvider: "gmail" };
        return this.credentials;
      }
    } catch (_) {
      /* non-fatal */
    }
    this.connected = false;
    this.credentials = null;
    return null;
  }

  /**
   * fetch wrapper with 20s AbortSignal — bare fetch() hangs forever on stalled
   * connections (parity with onedrive _fetch / caldav _calFetch, INTEGR-05/03).
   */
  async _fetch(url, opts = {}) {
    return fetch(url, { ...opts, signal: AbortSignal.timeout(20000) });
  }

  async executeTool(toolName, args) {
    const baseCheck = await super.executeTool(toolName, args);
    if (baseCheck.error?.includes("not connected")) return baseCheck;

    // OAuth-connected → send via Gmail API (no SMTP app password needed)
    if (this.credentials?.oauthConnected) {
      const token = await oauth.getValidAccessToken("gmail").catch(() => null);
      if (!token) return { error: "Gmail OAuth token expired. Please reconnect your Google account." };
      switch (toolName) {
        case "send_email":
          return await this._sendEmailOAuth(token, args);
        case "send_email_with_attachment":
          return await this._sendEmailAttachmentOAuth(token, args);
        case "digest":
          return await this._digestOAuth(token, args);
        default:
          return { error: `Unknown Gmail tool: ${toolName}` };
      }
    }

    const creds = this.credentials;
    const transporter = nodemailer.createTransport({
      host: creds.smtpHost || "smtp.gmail.com",
      port: parseInt(creds.smtpPort, 10) || 587,
      secure: false,
      auth: { user: creds.email, pass: creds.password },
    });

    switch (toolName) {
      case "send_email":
        return await this._sendEmail(transporter, creds.email, args);
      case "send_email_with_attachment":
        return await this._sendEmailAttachment(transporter, creds.email, args);
      case "digest":
        return {
          error: "Gmail digest requires Google OAuth sign-in (Connect tab). SMTP app passwords cannot read the inbox.",
        };
      default:
        return { error: `Unknown Gmail tool: ${toolName}` };
    }
  }

  /**
   * One-call email briefing — fetch, categorise, summarise.
   * Replaces ~6 tool round-trips (token check → refresh → list → read ×N) with 1 call.
   */
  async _digestOAuth(token, args) {
    try {
      const max = Math.min(Math.max(parseInt(args.max, 10) || 20, 1), 50);
      const parts = [];
      if (args.query) parts.push(args.query);
      if (args.unreadOnly) parts.push("is:unread");
      const q = parts.join(" ") || "newer_than:3d";

      const url =
        `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=${max}` + `&q=${encodeURIComponent(q)}`;
      const listRes = await this._fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      if (!listRes.ok) {
        const err = await listRes.json().catch(() => ({}));
        return { error: `Gmail list error: ${err?.error?.message || listRes.status}` };
      }
      const list = await listRes.json();
      const msgs = list.messages || [];
      if (!msgs.length) {
        return { success: true, total: 0, summary: "No recent emails found.", emails: [] };
      }

      // Fetch each message metadata + snippet in parallel (bounded by max ≤ 50)
      const detail = await Promise.all(
        msgs.slice(0, max).map(async (m) => {
          const r = await this._fetch(
            `https://gmail.googleapis.com/gmail/v1/users/me/messages/${m.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`,
            { headers: { Authorization: `Bearer ${token}` } },
          );
          if (!r.ok) return null;
          const d = await r.json();
          const hdr = {};
          (d.payload?.headers || []).forEach((h) => (hdr[h.name.toLowerCase()] = h.value));
          return {
            id: m.id,
            from: hdr.from || "(unknown)",
            subject: hdr.subject || "(no subject)",
            date: hdr.date || "",
            snippet: (d.snippet || "").slice(0, 160),
            unread: (d.labelIds || []).includes("UNREAD"),
            labels: d.labelIds || [],
          };
        }),
      );
      const emails = detail.filter(Boolean);

      // Lightweight categorisation (no LLM needed — label-driven heuristics)
      const cat = (e) => {
        const s = `${e.subject} ${e.from}`.toLowerCase();
        if (e.labels.includes("CATEGORY_PROMOTIONS")) return "newsletter";
        if (/invoice|payment|receipt|paid|billing|bank|wire|transfer/.test(s)) return "finance";
        if (/invoice?|meeting|call|calendar|appointment|invite|zoom|reschedule/.test(s)) return "meeting";
        if (/urgent|asap|overdue|deadline|critical|action required/.test(s)) return "urgent";
        if (/github|gitlab|jira|ci|build|deploy|failed/.test(s)) return "dev";
        return "general";
      };
      const grouped = { urgent: [], meeting: [], finance: [], dev: [], newsletter: [], general: [] };
      emails.forEach((e) => grouped[cat(e)].push(e));

      const lines = [];
      const section = (title, arr) => {
        if (!arr.length) return;
        lines.push(`${title} (${arr.length}):`);
        arr
          .slice(0, 6)
          .forEach((e) =>
            lines.push(`  • [${e.date.slice(0, 16)}] ${e.subject} — from ${e.from}${e.unread ? " 🔵" : ""}`),
          );
        if (arr.length > 6) lines.push(`  …and ${arr.length - 6} more`);
      };
      section("🔴 Urgent", grouped.urgent);
      section("📅 Meetings", grouped.meeting);
      section("💰 Finance", grouped.finance);
      section("🛠 Dev/CI", grouped.dev);
      section("📰 Newsletters", grouped.newsletter);
      section("📨 General", grouped.general);

      return {
        success: true,
        total: emails.length,
        query: q,
        summary: lines.join("\n"),
        counts: Object.fromEntries(Object.entries(grouped).map(([k, v]) => [k, v.length])),
        emails,
      };
    } catch (e) {
      return { error: `Digest failed: ${e.message}` };
    }
  }

  /** Send email via Gmail API using OAuth token */
  async _sendEmailOAuth(token, args) {
    try {
      const raw = this._buildRawMessage(args, null);
      const res = await this._fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ raw }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: { message: res.statusText } }));
        return { error: `Gmail API error: ${err?.error?.message || res.status}` };
      }
      const data = await res.json();
      return { success: true, message: `Email sent to ${args.to}`, messageId: data.id };
    } catch (e) {
      return { error: `Failed to send email: ${e.message}` };
    }
  }

  /** Send email with attachment via Gmail API using OAuth token */
  async _sendEmailAttachmentOAuth(token, args) {
    try {
      if (!boundary.exists(args.attachmentPath)) {
        return { error: `Attachment not found: ${args.attachmentPath}` };
      }
      const attachment = boundary.read(args.attachmentPath).toString("base64");
      const raw = this._buildRawMessage(args, attachment, args.attachmentPath.split(/[\\/]/).pop());
      const res = await this._fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ raw }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: { message: res.statusText } }));
        return { error: `Gmail API error: ${err?.error?.message || res.status}` };
      }
      const data = await res.json();
      return { success: true, message: `Email with attachment sent to ${args.to}`, messageId: data.id };
    } catch (e) {
      return { error: `Failed to send email: ${e.message}` };
    }
  }

  /** Build base64url RFC822 raw message for Gmail API */
  _buildRawMessage(args, attachmentBase64, attachmentName) {
    const from = this.accountEmail || "me";
    let mime = `From: ${from}\r\nTo: ${args.to}\r\nSubject: ${args.subject || ""}\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="YOY_BOUNDARY"\r\n\r\n--YOY_BOUNDARY\r\nContent-Type: text/plain; charset="UTF-8"\r\n\r\n${args.body || ""}\r\n`;
    if (attachmentBase64) {
      mime += `--YOY_BOUNDARY\r\nContent-Type: application/octet-stream; name="${attachmentName}"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="${attachmentName}"\r\n\r\n${attachmentBase64}\r\n`;
    }
    mime += "--YOY_BOUNDARY--";
    return Buffer.from(mime).toString("base64url");
  }

  async _sendEmail(transporter, from, args) {
    try {
      const info = await transporter.sendMail({
        from: from,
        to: args.to,
        subject: args.subject,
        [args.isHtml ? "html" : "text"]: args.body,
      });
      return { success: true, message: `Email sent to ${args.to}`, messageId: info.messageId };
    } catch (e) {
      return { error: `Failed to send email: ${e.message}` };
    }
  }

  async _sendEmailAttachment(transporter, from, args) {
    try {
      if (!boundary.exists(args.attachmentPath)) {
        return { error: `Attachment not found: ${args.attachmentPath}` };
      }
      const info = await transporter.sendMail({
        from: from,
        to: args.to,
        subject: args.subject,
        text: args.body,
        attachments: [{ path: args.attachmentPath }],
      });
      return { success: true, message: `Email with attachment sent to ${args.to}`, messageId: info.messageId };
    } catch (e) {
      return { error: `Failed to send email: ${e.message}` };
    }
  }
}

module.exports = GmailConnector;
