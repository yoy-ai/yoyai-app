// ============================================
// YOYAI Brevo Connector (formerly Sendinblue)
// Email marketing + transactional + SMS
// Auth: API Key
// API: https://developers.brevo.com/docs
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class BrevoConnector extends BaseConnector {
  constructor() {
    super("brevo", {
      name: "Brevo",
      category: "marketing",
      authType: "apikey",
      description:
        "Send transactional emails, manage contacts, campaigns and marketing automation via Brevo (formerly Sendinblue).",
      requiredFields: [
        {
          key: "apiKey",
          label: "API Key",
          type: "password",
          placeholder: "xkeysib-xxx...",
          help: "app.brevo.com → Account → SMTP & API → API Keys → Generate a new API key.",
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
              fromName: { type: "string", default: "YOY AI" },
              subject: { type: "string" },
              htmlContent: { type: "string" },
              textContent: { type: "string" },
            },
            required: ["to", "subject"],
          },
        },
        {
          name: "list_contacts",
          description: "List contacts/subscribers.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 50 },
              offset: { type: "number", default: 0 },
              email: { type: "string", description: "Filter by email" },
            },
            required: [],
          },
        },
        {
          name: "get_contact",
          description: "Get a contact by email.",
          parameters: {
            type: "object",
            properties: { email: { type: "string" } },
            required: ["email"],
          },
        },
        {
          name: "create_contact",
          description: "Create or update a contact.",
          parameters: {
            type: "object",
            properties: {
              email: { type: "string" },
              firstName: { type: "string" },
              lastName: { type: "string" },
              listIds: {
                type: "array",
                items: { type: "number" },
                description: "IDs of lists to add contact to",
              },
              attributes: { type: "object", description: "Custom attributes" },
            },
            required: ["email"],
          },
        },
        {
          name: "delete_contact",
          description: "Delete a contact.",
          parameters: {
            type: "object",
            properties: { email: { type: "string" } },
            required: ["email"],
          },
        },
        {
          name: "list_campaigns",
          description: "List email campaigns.",
          parameters: {
            type: "object",
            properties: {
              status: {
                type: "string",
                enum: ["draft", "sent", "archive", "queued", "suspended", "inProcess"],
              },
              limit: { type: "number", default: 20 },
            },
            required: [],
          },
        },
        {
          name: "get_campaign",
          description: "Get campaign details including stats.",
          parameters: {
            type: "object",
            properties: { campaignId: { type: "number" } },
            required: ["campaignId"],
          },
        },
        {
          name: "get_account",
          description: "Get account info and usage stats.",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "api.brevo.com",
        port: 443,
        path: `/v3${path}`,
        method,
        headers: {
          "api-key": this.credentials?.apiKey || "",
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": "YOY-AI/1.0",
        },
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            if (res.statusCode === 204) return resolve({});
            const json = JSON.parse(data);
            if (res.statusCode === 401) return reject(new Error("Invalid Brevo API key."));
            if (res.statusCode >= 400) return reject(new Error(json.message || `Brevo error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Brevo API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Brevo API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiKey) return { success: false, message: "API Key is required." };
      const d = await this._request("GET", "/account");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Brevo connected: ${d.email} (${d.companyName || "no company name"}) — plan: ${d.plan?.[0]?.type || "unknown"}`,
      };
    } catch (e) {
      return { success: false, message: `Brevo: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Brevo is not connected." };
    try {
      switch (toolName) {
        case "send_email": {
          const body = {
            sender: {
              email: args.from || "noreply@yoyai.app",
              name: args.fromName || "YOY AI",
            },
            to: [{ email: args.to, name: args.toName || args.to }],
            subject: args.subject,
            htmlContent: args.htmlContent || `<p>${args.textContent || args.subject}</p>`,
            textContent: args.textContent,
          };
          const d = await this._request("POST", "/smtp/email", body);
          return {
            success: true,
            messageId: d.messageId,
            message: `Email sent to ${args.to}.`,
          };
        }
        case "list_contacts": {
          let q = `/contacts?limit=${args.limit || 50}&offset=${args.offset || 0}`;
          if (args.email) q += `&email=${encodeURIComponent(args.email)}`;
          const d = await this._request("GET", q);
          return {
            success: true,
            count: d.count,
            contacts: (d.contacts || []).map((c) => ({
              id: c.id,
              email: c.email,
              firstName: c.attributes?.FIRSTNAME,
              lastName: c.attributes?.LASTNAME,
              blacklisted: c.emailBlacklisted,
            })),
          };
        }
        case "get_contact": {
          const d = await this._request("GET", `/contacts/${encodeURIComponent(args.email)}`);
          return {
            success: true,
            contact: {
              id: d.id,
              email: d.email,
              attributes: d.attributes,
              blacklisted: d.emailBlacklisted,
              listIds: d.listIds,
              createdAt: d.createdAt,
            },
          };
        }
        case "create_contact": {
          const body = {
            email: args.email,
            attributes: {
              ...(args.attributes || {}),
              FIRSTNAME: args.firstName,
              LASTNAME: args.lastName,
            },
          };
          if (args.listIds?.length) body.listIds = args.listIds;
          await this._request("POST", "/contacts", body);
          return {
            success: true,
            message: `Contact ${args.email} created/updated.`,
          };
        }
        case "delete_contact": {
          await this._request("DELETE", `/contacts/${encodeURIComponent(args.email)}`);
          return { success: true, message: `Contact ${args.email} deleted.` };
        }
        case "list_campaigns": {
          let q = `/emailCampaigns?limit=${args.limit || 20}`;
          if (args.status) q += `&status=${args.status}`;
          const d = await this._request("GET", q);
          return {
            success: true,
            count: d.count,
            campaigns: (d.campaigns || []).map((c) => ({
              id: c.id,
              name: c.name,
              subject: c.subject,
              status: c.status,
              recipients: c.recipients?.listIds,
              createdAt: c.createdAt,
              scheduledAt: c.scheduledAt,
            })),
          };
        }
        case "get_campaign": {
          const d = await this._request("GET", `/emailCampaigns/${args.campaignId}`);
          return {
            success: true,
            campaign: {
              id: d.id,
              name: d.name,
              subject: d.subject,
              status: d.status,
              sentDate: d.sentDate,
              statistics: d.statistics
                ? {
                    delivered: d.statistics.globalStats?.delivered,
                    opens: d.statistics.globalStats?.uniqueViews,
                    clicks: d.statistics.globalStats?.uniqueClicks,
                    unsubscribed: d.statistics.globalStats?.unsubscriptions,
                  }
                : null,
            },
          };
        }
        case "get_account": {
          const d = await this._request("GET", "/account");
          return {
            success: true,
            email: d.email,
            company: d.companyName,
            plan: d.plan?.[0]?.type,
            credits: d.plan?.[0]?.credits,
          };
        }
        default:
          return { error: `Unknown Brevo tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Brevo error: ${e.message}` };
    }
  }
}

module.exports = BrevoConnector;
