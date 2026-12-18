// ============================================
// YOYAI Freshdesk Connector
// Customer support ticketing platform
// Auth: API Key (support.freshdesk.com → Profile Settings → Your API Key)
// API: https://developers.freshdesk.com/api/
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class FreshdeskConnector extends BaseConnector {
  constructor() {
    super("freshdesk", {
      name: "Freshdesk",
      category: "support",
      authType: "apikey",
      description:
        "Manage support tickets, contacts and agents in Freshdesk. Create, update, reply to and close tickets via REST API.",
      requiredFields: [
        {
          key: "apiKey",
          label: "API Key",
          type: "password",
          placeholder: "your-api-key",
          help: "Log into Freshdesk → Click your avatar (top right) → Profile Settings → Your API Key (bottom right)",
        },
        {
          key: "subdomain",
          label: "Subdomain",
          type: "text",
          placeholder: "mycompany",
          help: "Your Freshdesk URL is https://YOUR-SUBDOMAIN.freshdesk.com",
        },
      ],
      tools: [
        {
          name: "list_tickets",
          description: "List recent support tickets.",
          parameters: {
            type: "object",
            properties: {
              status: {
                type: "string",
                enum: ["open", "pending", "resolved", "closed", "all"],
                default: "open",
              },
              limit: { type: "number", default: 20 },
            },
            required: [],
          },
        },
        {
          name: "get_ticket",
          description: "Get full details of a ticket.",
          parameters: {
            type: "object",
            properties: { ticketId: { type: "number" } },
            required: ["ticketId"],
          },
        },
        {
          name: "create_ticket",
          description: "Create a new support ticket.",
          parameters: {
            type: "object",
            properties: {
              subject: { type: "string" },
              description: { type: "string" },
              email: { type: "string" },
              priority: {
                type: "number",
                enum: [1, 2, 3, 4],
                description: "1=Low,2=Medium,3=High,4=Urgent",
                default: 2,
              },
              tags: { type: "array", items: { type: "string" } },
            },
            required: ["subject", "description", "email"],
          },
        },
        {
          name: "reply_to_ticket",
          description: "Reply to a ticket.",
          parameters: {
            type: "object",
            properties: {
              ticketId: { type: "number" },
              body: { type: "string" },
            },
            required: ["ticketId", "body"],
          },
        },
        {
          name: "add_note",
          description: "Add a private note to a ticket.",
          parameters: {
            type: "object",
            properties: {
              ticketId: { type: "number" },
              body: { type: "string" },
            },
            required: ["ticketId", "body"],
          },
        },
        {
          name: "update_ticket",
          description: "Update ticket status, priority or assignee.",
          parameters: {
            type: "object",
            properties: {
              ticketId: { type: "number" },
              status: {
                type: "number",
                description: "2=Open,3=Pending,4=Resolved,5=Closed",
              },
              priority: { type: "number" },
              responderId: { type: "number" },
            },
            required: ["ticketId"],
          },
        },
        {
          name: "list_contacts",
          description: "List contacts (customers) in Freshdesk.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 20 } },
            required: [],
          },
        },
        {
          name: "get_contact",
          description: "Get a contact by ID.",
          parameters: {
            type: "object",
            properties: { contactId: { type: "number" } },
            required: ["contactId"],
          },
        },
        {
          name: "create_contact",
          description: "Create a new contact.",
          parameters: {
            type: "object",
            properties: {
              name: { type: "string" },
              email: { type: "string" },
              phone: { type: "string" },
              company: { type: "string" },
            },
            required: ["email"],
          },
        },
        {
          name: "list_agents",
          description: "List all support agents.",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const sub = this.credentials?.subdomain;
      const key = this.credentials?.apiKey;
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: `${sub}.freshdesk.com`,
        port: 443,
        path: `/api/v2${path}`,
        method,
        headers: {
          Authorization: `Basic ${Buffer.from(`${key}:X`).toString("base64")}`,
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
            if (res.statusCode === 401) return reject(new Error("Invalid API key or subdomain."));
            if (res.statusCode === 404) return reject(new Error(`Freshdesk resource not found: ${path}`));
            if (res.statusCode >= 400) {
              const msg = json.description || json.errors?.[0]?.message || `Freshdesk error ${res.statusCode}`;
              return reject(new Error(msg));
            }
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Freshdesk API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Freshdesk API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiKey) return { success: false, message: "API Key is required." };
      if (!this.credentials?.subdomain) return { success: false, message: "Subdomain is required." };
      const d = await this._request("GET", "/tickets?per_page=1");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Freshdesk connected to ${this.credentials.subdomain}.freshdesk.com`,
      };
    } catch (e) {
      return { success: false, message: `Freshdesk: ${e.message}` };
    }
  }

  _mapStatus(status) {
    const map = { open: 2, pending: 3, resolved: 4, closed: 5 };
    return map[status] || null;
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Freshdesk is not connected." };
    try {
      switch (toolName) {
        case "list_tickets": {
          const status = this._mapStatus(args.status || "open");
          const q = status ? `?status=${status}&per_page=${args.limit || 20}` : `?per_page=${args.limit || 20}`;
          const d = await this._request("GET", `/tickets${q}`);
          return {
            success: true,
            tickets: (Array.isArray(d) ? d : []).map((t) => ({
              id: t.id,
              subject: t.subject,
              status: t.status,
              priority: t.priority,
              email: t.email || t.requester_id,
              createdAt: t.created_at,
              updatedAt: t.updated_at,
            })),
          };
        }
        case "get_ticket": {
          const d = await this._request("GET", `/tickets/${args.ticketId}?include=conversations`);
          return {
            success: true,
            ticket: {
              id: d.id,
              subject: d.subject,
              description: d.description_text,
              status: d.status,
              priority: d.priority,
              tags: d.tags,
              createdAt: d.created_at,
              conversations: (d.conversations || []).slice(-5).map((c) => ({
                id: c.id,
                body: (c.body_text || "").slice(0, 300),
                incoming: c.incoming,
                createdAt: c.created_at,
              })),
            },
          };
        }
        case "create_ticket": {
          const body = {
            subject: args.subject,
            description: args.description,
            email: args.email,
            priority: args.priority || 2,
            source: 2,
          };
          if (args.tags) body.tags = args.tags;
          const d = await this._request("POST", "/tickets", body);
          return {
            success: true,
            ticket: {
              id: d.id,
              subject: d.subject,
              url: `https://${this.credentials.subdomain}.freshdesk.com/a/tickets/${d.id}`,
            },
          };
        }
        case "reply_to_ticket": {
          await this._request("POST", `/tickets/${args.ticketId}/reply`, {
            body: args.body,
          });
          return {
            success: true,
            message: `Reply sent to ticket #${args.ticketId}.`,
          };
        }
        case "add_note": {
          await this._request("POST", `/tickets/${args.ticketId}/notes`, {
            body: args.body,
            private: true,
          });
          return {
            success: true,
            message: `Private note added to ticket #${args.ticketId}.`,
          };
        }
        case "update_ticket": {
          const body = {};
          if (args.status) body.status = args.status;
          if (args.priority) body.priority = args.priority;
          if (args.responderId) body.responder_id = args.responderId;
          await this._request("PUT", `/tickets/${args.ticketId}`, body);
          return {
            success: true,
            message: `Ticket #${args.ticketId} updated.`,
          };
        }
        case "list_contacts": {
          const d = await this._request("GET", `/contacts?per_page=${args.limit || 20}`);
          return {
            success: true,
            contacts: (Array.isArray(d) ? d : []).map((c) => ({
              id: c.id,
              name: c.name,
              email: c.email,
              phone: c.phone,
              company: c.company_name,
              createdAt: c.created_at,
            })),
          };
        }
        case "get_contact": {
          const d = await this._request("GET", `/contacts/${args.contactId}`);
          return {
            success: true,
            contact: {
              id: d.id,
              name: d.name,
              email: d.email,
              phone: d.phone,
              company: d.company_name,
              tags: d.tags,
              createdAt: d.created_at,
            },
          };
        }
        case "create_contact": {
          const body = { email: args.email };
          if (args.name) body.name = args.name;
          if (args.phone) body.phone = args.phone;
          if (args.company) body.company = args.company;
          const d = await this._request("POST", "/contacts", body);
          return {
            success: true,
            contact: { id: d.id, name: d.name, email: d.email },
          };
        }
        case "list_agents": {
          const d = await this._request("GET", "/agents?per_page=100");
          return {
            success: true,
            agents: (Array.isArray(d) ? d : []).map((a) => ({
              id: a.id,
              name: a.contact?.name,
              email: a.contact?.email,
              type: a.type,
              available: a.available,
            })),
          };
        }
        default:
          return { error: `Unknown Freshdesk tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Freshdesk error: ${e.message}` };
    }
  }
}

module.exports = FreshdeskConnector;
