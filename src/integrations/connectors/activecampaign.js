// ============================================
// YOYAI ActiveCampaign Connector
// Email marketing + CRM + automation powerhouse
// Auth: API Key + Account URL
// API: https://developers.activecampaign.com/reference
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");
const { URL } = require("url");

class ActiveCampaignConnector extends BaseConnector {
  constructor() {
    super("activecampaign", {
      name: "ActiveCampaign",
      category: "marketing",
      authType: "apikey",
      description: "Manage contacts, lists, campaigns and automations in ActiveCampaign via REST API.",
      requiredFields: [
        {
          key: "apiKey",
          label: "API Key",
          type: "password",
          placeholder: "your-api-key",
          help: "ActiveCampaign → Settings → Developer → API Key",
        },
        {
          key: "accountUrl",
          label: "Account URL",
          type: "url",
          placeholder: "https://youraccout.api-us1.com",
          help: "ActiveCampaign → Settings → Developer → API Access URL (includes your account name)",
        },
      ],
      tools: [
        {
          name: "list_contacts",
          description: "List contacts.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              search: { type: "string" },
            },
            required: [],
          },
        },
        {
          name: "get_contact",
          description: "Get a contact by ID.",
          parameters: {
            type: "object",
            properties: { contactId: { type: "string" } },
            required: ["contactId"],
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
              phone: { type: "string" },
            },
            required: ["email"],
          },
        },
        {
          name: "list_lists",
          description: "List all email lists.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "add_to_list",
          description: "Subscribe a contact to a list.",
          parameters: {
            type: "object",
            properties: {
              contactId: { type: "string" },
              listId: { type: "string" },
            },
            required: ["contactId", "listId"],
          },
        },
        {
          name: "list_campaigns",
          description: "List email campaigns.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              status: {
                type: "string",
                description: "0=Draft,1=Scheduled,2=Sending,3=Sent,4=Disabled",
              },
            },
            required: [],
          },
        },
        {
          name: "get_campaign",
          description: "Get details of a campaign.",
          parameters: {
            type: "object",
            properties: { campaignId: { type: "string" } },
            required: ["campaignId"],
          },
        },
        {
          name: "list_automations",
          description: "List automations.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 20 } },
            required: [],
          },
        },
        {
          name: "add_tag",
          description: "Add a tag to a contact.",
          parameters: {
            type: "object",
            properties: {
              contactId: { type: "string" },
              tagId: { type: "string" },
            },
            required: ["contactId", "tagId"],
          },
        },
        {
          name: "list_tags",
          description: "List all tags.",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const base = (this.credentials?.accountUrl || "").replace(/\/$/, "");
      const parsed = new URL(`${base}/api/3${path}`);
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: parsed.hostname,
        port: parsed.port || 443,
        path: parsed.pathname + (parsed.search || ""),
        method,
        headers: {
          "Api-Token": this.credentials?.apiKey || "",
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
            if (res.statusCode === 401 || res.statusCode === 403)
              return reject(new Error("Invalid ActiveCampaign API key or account URL."));
            if (res.statusCode >= 400)
              return reject(new Error(json.errors?.[0]?.title || `ActiveCampaign error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid ActiveCampaign API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("ActiveCampaign API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiKey) return { success: false, message: "API Key is required." };
      if (!this.credentials?.accountUrl) return { success: false, message: "Account URL is required." };
      const d = await this._request("GET", "/contacts?limit=1");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `ActiveCampaign connected. ${d.meta?.total || 0} contacts in account.`,
      };
    } catch (e) {
      return { success: false, message: `ActiveCampaign: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "ActiveCampaign is not connected." };
    try {
      switch (toolName) {
        case "list_contacts": {
          let q = `?limit=${args.limit || 20}`;
          if (args.search) q += `&search=${encodeURIComponent(args.search)}`;
          const d = await this._request("GET", `/contacts${q}`);
          return {
            success: true,
            contacts: (d.contacts || []).map((c) => ({
              id: c.id,
              email: c.email,
              firstName: c.firstName,
              lastName: c.lastName,
              phone: c.phone,
              score: c.score,
            })),
          };
        }
        case "get_contact": {
          const d = await this._request("GET", `/contacts/${args.contactId}`);
          return {
            success: true,
            contact: {
              id: d.contact?.id,
              email: d.contact?.email,
              firstName: d.contact?.firstName,
              lastName: d.contact?.lastName,
              phone: d.contact?.phone,
              tags: d.tags,
            },
          };
        }
        case "create_contact": {
          const body = { contact: { email: args.email } };
          if (args.firstName) body.contact.firstName = args.firstName;
          if (args.lastName) body.contact.lastName = args.lastName;
          if (args.phone) body.contact.phone = args.phone;
          const d = await this._request("POST", "/contact/sync", body);
          return {
            success: true,
            contact: { id: d.contact?.id, email: d.contact?.email },
          };
        }
        case "list_lists": {
          const d = await this._request("GET", "/lists?limit=100");
          return {
            success: true,
            lists: (d.lists || []).map((l) => ({
              id: l.id,
              name: l.name,
              subscribers: l.subscriber_count,
            })),
          };
        }
        case "add_to_list": {
          await this._request("POST", "/contactLists", {
            contactList: {
              list: args.listId,
              contact: args.contactId,
              status: "1",
            },
          });
          return {
            success: true,
            message: `Contact ${args.contactId} subscribed to list ${args.listId}.`,
          };
        }
        case "list_campaigns": {
          let q = `?limit=${args.limit || 20}`;
          if (args.status !== undefined) q += `&filters[status]=${args.status}`;
          const d = await this._request("GET", `/campaigns${q}`);
          return {
            success: true,
            campaigns: (d.campaigns || []).map((c) => ({
              id: c.id,
              name: c.name,
              type: c.type,
              status: c.status,
              opens: c.opens,
              clicks: c.uniqueclicks,
              sendamt: c.sendamt,
            })),
          };
        }
        case "get_campaign": {
          const d = await this._request("GET", `/campaigns/${args.campaignId}`);
          return {
            success: true,
            campaign: {
              id: d.campaign?.id,
              name: d.campaign?.name,
              type: d.campaign?.type,
              status: d.campaign?.status,
              subject: d.campaign?.subject,
              opens: d.campaign?.opens,
              clicks: d.campaign?.uniqueclicks,
            },
          };
        }
        case "list_automations": {
          const d = await this._request("GET", `/automations?limit=${args.limit || 20}`);
          return {
            success: true,
            automations: (d.automations || []).map((a) => ({
              id: a.id,
              name: a.name,
              status: a.status,
              entered: a.entered,
              exited: a.exited,
            })),
          };
        }
        case "add_tag": {
          await this._request("POST", "/contactTags", {
            contactTag: { contact: args.contactId, tag: args.tagId },
          });
          return {
            success: true,
            message: `Tag ${args.tagId} added to contact ${args.contactId}.`,
          };
        }
        case "list_tags": {
          const d = await this._request("GET", "/tags?limit=100");
          return {
            success: true,
            tags: (d.tags || []).map((t) => ({
              id: t.id,
              name: t.tag,
              type: t.tagType,
            })),
          };
        }
        default:
          return { error: `Unknown ActiveCampaign tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `ActiveCampaign error: ${e.message}` };
    }
  }
}

module.exports = ActiveCampaignConnector;
