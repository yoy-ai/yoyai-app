// ============================================
// YOYAI Freshsales Connector (Freshworks CRM)
// Contacts, deals, accounts, activities
// Auth: API Key
// API: https://developer.freshworks.com/crm/api
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class FreshsalesConnector extends BaseConnector {
  constructor() {
    super("freshsales", {
      name: "Freshsales",
      category: "crm",
      authType: "apikey",
      description: "Manage contacts, deals, accounts and sales activities in Freshsales CRM.",
      requiredFields: [
        {
          key: "apiKey",
          label: "API Key",
          type: "password",
          placeholder: "xxx...",
          help: "Freshsales → Profile Settings → API Settings → Your API Key.",
        },
        {
          key: "subdomain",
          label: "Account Subdomain",
          type: "text",
          placeholder: "yourcompany",
          help: "Your Freshsales subdomain: yourcompany (from yourcompany.myfreshworks.com).",
        },
      ],
      tools: [
        {
          name: "list_contacts",
          description: "List CRM contacts.",
          parameters: {
            type: "object",
            properties: {
              page: { type: "number", default: 1 },
              perPage: { type: "number", default: 25 },
            },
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
              firstName: { type: "string" },
              lastName: { type: "string" },
              email: { type: "string" },
              phone: { type: "string" },
              jobTitle: { type: "string" },
              company: { type: "string" },
            },
            required: ["email"],
          },
        },
        {
          name: "update_contact",
          description: "Update a contact.",
          parameters: {
            type: "object",
            properties: {
              contactId: { type: "number" },
              firstName: { type: "string" },
              lastName: { type: "string" },
              phone: { type: "string" },
              jobTitle: { type: "string" },
            },
            required: ["contactId"],
          },
        },
        {
          name: "list_deals",
          description: "List all deals.",
          parameters: {
            type: "object",
            properties: {
              page: { type: "number", default: 1 },
              perPage: { type: "number", default: 25 },
            },
            required: [],
          },
        },
        {
          name: "create_deal",
          description: "Create a new deal.",
          parameters: {
            type: "object",
            properties: {
              name: { type: "string" },
              amount: { type: "number" },
              stageId: { type: "number", description: "Deal stage ID" },
              contactId: { type: "number" },
              closeDate: { type: "string", description: "YYYY-MM-DD" },
            },
            required: ["name"],
          },
        },
        {
          name: "list_accounts",
          description: "List company accounts.",
          parameters: {
            type: "object",
            properties: {
              page: { type: "number", default: 1 },
              perPage: { type: "number", default: 25 },
            },
            required: [],
          },
        },
        {
          name: "search",
          description: "Search contacts, deals or accounts by keyword.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string" },
              entity: {
                type: "string",
                enum: ["contact", "deal", "account"],
                default: "contact",
              },
            },
            required: ["query"],
          },
        },
      ],
    });
  }

  _host() {
    return `${(this.credentials?.subdomain || "").trim()}.myfreshworks.com`;
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: this._host(),
        port: 443,
        path: `/crm/sales/api${path}`,
        method,
        headers: {
          Authorization: `Token token=${this.credentials?.apiKey || ""}`,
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
            if (res.statusCode === 401) return reject(new Error("Invalid Freshsales API key."));
            if (res.statusCode >= 400)
              return reject(
                new Error(json.message || json.errors?.[0]?.message || `Freshsales error ${res.statusCode}`),
              );
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Freshsales API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Freshsales API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiKey) return { success: false, message: "API Key is required." };
      if (!this.credentials?.subdomain) return { success: false, message: "Account subdomain is required." };
      const d = await this._request("GET", "/contacts?page=1&per_page=1");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Freshsales connected: ${this._host()}. ${d.meta?.total_pages > 0 ? d.meta.total_count + " contacts" : "No contacts yet"}.`,
      };
    } catch (e) {
      return { success: false, message: `Freshsales: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Freshsales is not connected." };
    try {
      switch (toolName) {
        case "list_contacts": {
          const d = await this._request("GET", `/contacts?page=${args.page || 1}&per_page=${args.perPage || 25}`);
          return {
            success: true,
            total: d.meta?.total_count,
            contacts: (d.contacts || []).map((c) => ({
              id: c.id,
              name: `${c.first_name || ""} ${c.last_name || ""}`.trim(),
              email: c.email,
              phone: c.work_number || c.mobile_number,
              company: c.company?.name,
              score: c.contact_score,
            })),
          };
        }
        case "get_contact": {
          const d = await this._request("GET", `/contacts/${args.contactId}`);
          const c = d.contact;
          return {
            success: true,
            contact: {
              id: c.id,
              firstName: c.first_name,
              lastName: c.last_name,
              email: c.email,
              phone: c.work_number,
              company: c.company?.name,
              jobTitle: c.job_title,
              score: c.contact_score,
              tags: c.tags,
              createdAt: c.created_at,
            },
          };
        }
        case "create_contact": {
          const body = {
            contact: {
              first_name: args.firstName,
              last_name: args.lastName,
              email: args.email,
              work_number: args.phone,
              job_title: args.jobTitle,
            },
          };
          if (args.company) body.contact.company = { name: args.company };
          const d = await this._request("POST", "/contacts", body);
          return {
            success: true,
            contactId: d.contact?.id,
            email: d.contact?.email,
            message: `Contact ${args.email} created.`,
          };
        }
        case "update_contact": {
          const body = { contact: {} };
          if (args.firstName !== undefined) body.contact.first_name = args.firstName;
          if (args.lastName !== undefined) body.contact.last_name = args.lastName;
          if (args.phone !== undefined) body.contact.work_number = args.phone;
          if (args.jobTitle !== undefined) body.contact.job_title = args.jobTitle;
          await this._request("PUT", `/contacts/${args.contactId}`, body);
          return {
            success: true,
            message: `Contact ${args.contactId} updated.`,
          };
        }
        case "list_deals": {
          const d = await this._request("GET", `/deals?page=${args.page || 1}&per_page=${args.perPage || 25}`);
          return {
            success: true,
            total: d.meta?.total_count,
            deals: (d.deals || []).map((deal) => ({
              id: deal.id,
              name: deal.name,
              amount: deal.amount,
              stage: deal.deal_stage?.name,
              closeDate: deal.close_date,
              owner: deal.owner?.name,
            })),
          };
        }
        case "create_deal": {
          const body = {
            deal: {
              name: args.name,
              amount: args.amount,
              deal_stage_id: args.stageId,
              close_date: args.closeDate,
            },
          };
          if (args.contactId) body.deal.contact_id = args.contactId;
          const d = await this._request("POST", "/deals", body);
          return {
            success: true,
            dealId: d.deal?.id,
            name: d.deal?.name,
            message: `Deal "${args.name}" created.`,
          };
        }
        case "list_accounts": {
          const d = await this._request("GET", `/sales_accounts?page=${args.page || 1}&per_page=${args.perPage || 25}`);
          return {
            success: true,
            total: d.meta?.total_count,
            accounts: (d.sales_accounts || []).map((a) => ({
              id: a.id,
              name: a.name,
              website: a.website,
              industry: a.industry?.name,
              city: a.city,
            })),
          };
        }
        case "search": {
          const entity = args.entity || "contact";
          const d = await this._request("GET", `/search?q=${encodeURIComponent(args.query)}&include=${entity}s`);
          const results = d[`${entity}s`] || [];
          return {
            success: true,
            entity,
            query: args.query,
            count: results.length,
            results: results.map((r) => ({
              id: r.id,
              name: r.name || `${r.first_name || ""} ${r.last_name || ""}`.trim(),
              email: r.email,
            })),
          };
        }
        default:
          return { error: `Unknown Freshsales tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Freshsales error: ${e.message}` };
    }
  }
}

module.exports = FreshsalesConnector;
