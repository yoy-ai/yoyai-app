// ============================================
// YOYAI SendGrid Connector
// Transactional + marketing email at scale
// Auth: API Key
// API: https://docs.sendgrid.com/api-reference
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class SendGridConnector extends BaseConnector {
  constructor() {
    super("sendgrid", {
      name: "SendGrid",
      category: "marketing",
      authType: "apikey",
      description: "Send transactional emails, manage contact lists, and track delivery stats via SendGrid.",
      requiredFields: [
        {
          key: "apiKey",
          label: "API Key",
          type: "password",
          placeholder: "SG.xxx...",
          help: "app.sendgrid.com → Settings → API Keys → Create API Key. Grant Full Access or at least Mail Send + Contacts.",
        },
      ],
      tools: [
        {
          name: "send_email",
          description: "Send a transactional email.",
          parameters: {
            type: "object",
            properties: {
              to: { type: "string" },
              toName: { type: "string" },
              from: { type: "string" },
              fromName: { type: "string" },
              subject: { type: "string" },
              text: { type: "string", description: "Plain text body" },
              html: { type: "string", description: "HTML body" },
              templateId: {
                type: "string",
                description: "SendGrid dynamic template ID",
              },
              dynamicData: {
                type: "object",
                description: "Template variable data",
              },
            },
            required: ["to", "from", "subject"],
          },
        },
        {
          name: "send_bulk",
          description: "Send to multiple recipients (up to 1000 per call).",
          parameters: {
            type: "object",
            properties: {
              recipients: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    email: { type: "string" },
                    name: { type: "string" },
                  },
                },
                description: "Array of {email, name}",
              },
              from: { type: "string" },
              fromName: { type: "string" },
              subject: { type: "string" },
              html: { type: "string" },
              templateId: { type: "string" },
            },
            required: ["recipients", "from", "subject"],
          },
        },
        {
          name: "get_stats",
          description: "Get email delivery stats for a date range.",
          parameters: {
            type: "object",
            properties: {
              startDate: { type: "string", description: "YYYY-MM-DD" },
              endDate: { type: "string", description: "YYYY-MM-DD" },
            },
            required: ["startDate"],
          },
        },
        {
          name: "list_templates",
          description: "List dynamic email templates.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 20 } },
            required: [],
          },
        },
        {
          name: "list_contacts",
          description: "List marketing contacts.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "add_contact",
          description: "Add a contact to the marketing list.",
          parameters: {
            type: "object",
            properties: {
              email: { type: "string" },
              firstName: { type: "string" },
              lastName: { type: "string" },
              listIds: { type: "array", items: { type: "string" } },
            },
            required: ["email"],
          },
        },
        {
          name: "get_suppressions",
          description: "List unsubscribed email addresses.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 50 } },
            required: [],
          },
        },
        {
          name: "validate_email",
          description: "Validate an email address (requires Email Validation add-on).",
          parameters: {
            type: "object",
            properties: { email: { type: "string" } },
            required: ["email"],
          },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "api.sendgrid.com",
        port: 443,
        path: `/v3${path}`,
        method,
        headers: {
          Authorization: `Bearer ${this.credentials?.apiKey || ""}`,
          "Content-Type": "application/json",
          "User-Agent": "YOY-AI/1.0",
        },
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            if (res.statusCode === 202 || res.statusCode === 204) return resolve({ success: true });
            const json = data ? JSON.parse(data) : {};
            if (res.statusCode === 401) return reject(new Error("Invalid SendGrid API key."));
            if (res.statusCode === 403)
              return reject(
                new Error("SendGrid API key lacks permissions. Ensure Mail Send + Contacts scopes are granted."),
              );
            if (res.statusCode >= 400)
              return reject(new Error(json.errors?.[0]?.message || `SendGrid error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid SendGrid API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("SendGrid API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiKey) return { success: false, message: "API Key is required." };
      const d = await this._request("GET", "/user/profile");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `SendGrid connected: ${d.email || d.username || "Account verified"}`,
      };
    } catch (e) {
      return { success: false, message: `SendGrid: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "SendGrid is not connected." };
    try {
      switch (toolName) {
        case "send_email": {
          const body = {
            personalizations: [{ to: [{ email: args.to, name: args.toName || "" }] }],
            from: { email: args.from, name: args.fromName || "" },
            subject: args.subject,
          };
          if (args.templateId) {
            body.template_id = args.templateId;
            if (args.dynamicData) body.personalizations[0].dynamic_template_data = args.dynamicData;
          } else {
            body.content = [];
            if (args.text) body.content.push({ type: "text/plain", value: args.text });
            if (args.html) body.content.push({ type: "text/html", value: args.html });
            if (!body.content.length) body.content.push({ type: "text/plain", value: "" });
          }
          await this._request("POST", "/mail/send", body);
          return { success: true, message: `Email sent to ${args.to}` };
        }
        case "send_bulk": {
          const body = {
            personalizations: args.recipients.map((r) => ({
              to: [{ email: r.email, name: r.name || "" }],
            })),
            from: { email: args.from, name: args.fromName || "" },
            subject: args.subject,
            content: [{ type: "text/html", value: args.html || "" }],
          };
          if (args.templateId) {
            body.template_id = args.templateId;
            delete body.content;
          }
          await this._request("POST", "/mail/send", body);
          return {
            success: true,
            message: `Bulk email sent to ${args.recipients.length} recipients.`,
          };
        }
        case "get_stats": {
          const end = args.endDate || new Date().toISOString().slice(0, 10);
          const d = await this._request("GET", `/stats?start_date=${args.startDate}&end_date=${end}&aggregated_by=day`);
          const totals = (d || []).reduce(
            (a, day) => {
              const s = day.stats?.[0]?.metrics || {};
              a.delivered += s.delivered || 0;
              a.opens += s.opens || 0;
              a.clicks += s.clicks || 0;
              a.bounces += s.bounces || 0;
              a.unsubscribes += s.unsubscribes || 0;
              return a;
            },
            { delivered: 0, opens: 0, clicks: 0, bounces: 0, unsubscribes: 0 },
          );
          return {
            success: true,
            period: `${args.startDate} → ${end}`,
            totals,
          };
        }
        case "list_templates": {
          const d = await this._request("GET", `/templates?generations=dynamic&page_size=${args.limit || 20}`);
          return {
            success: true,
            templates: (d.templates || []).map((t) => ({
              id: t.id,
              name: t.name,
              updatedAt: t.updated_at,
            })),
          };
        }
        case "list_contacts": {
          const d = await this._request("GET", "/marketing/contacts/count");
          return {
            success: true,
            contactCount: d.contact_count,
            message: `Use the SendGrid dashboard to browse individual contacts. Total: ${d.contact_count}`,
          };
        }
        case "add_contact": {
          const body = {
            contacts: [
              {
                email: args.email,
                first_name: args.firstName || "",
                last_name: args.lastName || "",
              },
            ],
          };
          if (args.listIds?.length) body.list_ids = args.listIds;
          const d = await this._request("PUT", "/marketing/contacts", body);
          return {
            success: true,
            jobId: d.job_id,
            message: `Contact ${args.email} added. Processing in background (job: ${d.job_id}).`,
          };
        }
        case "get_suppressions": {
          const d = await this._request("GET", `/suppression/unsubscribes?limit=${args.limit || 50}`);
          return {
            success: true,
            suppressions: (d || []).map((s) => ({
              email: s.email,
              created: new Date(s.created * 1000).toISOString(),
            })),
          };
        }
        case "validate_email": {
          const d = await this._request("POST", "/validations/email", {
            email: args.email,
            source: "yoy-ai",
          });
          const r = d.result;
          return {
            success: true,
            email: args.email,
            verdict: r?.verdict,
            score: r?.score,
            suggestion: r?.suggestion?.address,
          };
        }
        default:
          return { error: `Unknown SendGrid tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `SendGrid error: ${e.message}` };
    }
  }
}

module.exports = SendGridConnector;
