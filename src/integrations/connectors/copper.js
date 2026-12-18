// ============================================
// YOYAI Copper CRM Connector
// Google Workspace-integrated CRM
// Auth: API Key + Email (Basic-style)
// API: https://developer.copper.com/
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

// Dispatch table: tool name -> cohesive handler method (keeps executeTool flat).
const COPPER_TOOL_HANDLERS = {
  list_leads: "_toolListLeads",
  create_lead: "_toolCreateLead",
  list_contacts: "_toolListContacts",
  get_contact: "_toolGetContact",
  create_contact: "_toolCreateContact",
  list_opportunities: "_toolListOpportunities",
  create_opportunity: "_toolCreateOpportunity",
  list_companies: "_toolListCompanies",
  add_activity: "_toolAddActivity",
};

class CopperConnector extends BaseConnector {
  constructor() {
    super("copper", {
      name: "Copper CRM",
      category: "crm",
      authType: "apikey",
      description:
        "Manage leads, contacts, opportunities and companies in Copper CRM — the Google Workspace-native CRM.",
      requiredFields: [
        {
          key: "apiKey",
          label: "API Key",
          type: "password",
          placeholder: "your-api-key",
          help: "Copper → Settings → Integrations → API Keys → Generate API Key",
        },
        {
          key: "email",
          label: "Your Email",
          type: "email",
          placeholder: "you@company.com",
          help: "Your Copper account email address (required alongside the API key)",
        },
      ],
      tools: [
        {
          name: "list_leads",
          description: "List leads.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              status: {
                type: "string",
                description: "Open, Unqualified, Won, Lost",
              },
            },
            required: [],
          },
        },
        {
          name: "create_lead",
          description: "Create a new lead.",
          parameters: {
            type: "object",
            properties: {
              name: { type: "string" },
              email: { type: "string" },
              phone: { type: "string" },
              company: { type: "string" },
              title: { type: "string" },
            },
            required: ["name"],
          },
        },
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
              companyName: { type: "string" },
              title: { type: "string" },
            },
            required: ["name"],
          },
        },
        {
          name: "list_opportunities",
          description: "List deals/opportunities.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              status: {
                type: "string",
                description: "Open, Won, Lost, Abandoned",
              },
            },
            required: [],
          },
        },
        {
          name: "create_opportunity",
          description: "Create a new deal.",
          parameters: {
            type: "object",
            properties: {
              name: { type: "string" },
              monetaryValue: { type: "number" },
              closeDate: {
                type: "string",
                description: "Unix timestamp or YYYY-MM-DD",
              },
              status: { type: "string", default: "Open" },
            },
            required: ["name"],
          },
        },
        {
          name: "list_companies",
          description: "List companies/accounts.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 20 } },
            required: [],
          },
        },
        {
          name: "add_activity",
          description: "Log an activity note on a lead or contact.",
          parameters: {
            type: "object",
            properties: {
              parentType: {
                type: "string",
                enum: ["lead", "person", "opportunity"],
              },
              parentId: { type: "number" },
              note: { type: "string" },
            },
            required: ["parentType", "parentId", "note"],
          },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "api.copper.com",
        port: 443,
        path: `/developer_api/v1${path}`,
        method,
        headers: {
          "X-PW-AccessToken": this.credentials?.apiKey || "",
          "X-PW-Application": "developer_api",
          "X-PW-UserEmail": this.credentials?.email || "",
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
            if (res.statusCode === 401) return reject(new Error("Invalid Copper API key or email."));
            if (res.statusCode >= 400) return reject(new Error(json.message || `Copper error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Copper API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Copper API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiKey) return { success: false, message: "API Key is required." };
      if (!this.credentials?.email) return { success: false, message: "Email is required." };
      const d = await this._request("GET", "/account");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Copper CRM connected (${d.name || "account"})`,
      };
    } catch (e) {
      return { success: false, message: `Copper: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Copper CRM is not connected." };
    const method = COPPER_TOOL_HANDLERS[toolName];
    if (!method) return { error: `Unknown Copper tool: ${toolName}` };
    try {
      return await this[method](args);
    } catch (e) {
      return { error: `Copper error: ${e.message}` };
    }
  }

  async _toolListLeads(args) {
    const body = { page_size: args.limit || 20 };
    if (args.status) body.status = args.status;
    const d = await this._request("POST", "/leads/search", body);
    return {
      success: true,
      leads: (Array.isArray(d) ? d : []).map((l) => ({
        id: l.id,
        name: l.name,
        email: l.email?.email,
        phone: l.phone_numbers?.[0]?.number,
        company: l.company_name,
        status: l.status,
      })),
    };
  }

  async _toolCreateLead(args) {
    const body = { name: args.name };
    if (args.email) body.email = { email: args.email, category: "work" };
    if (args.phone) body.phone_numbers = [{ number: args.phone, category: "work" }];
    if (args.company) body.company_name = args.company;
    if (args.title) body.title = args.title;
    const d = await this._request("POST", "/leads", body);
    return { success: true, lead: { id: d.id, name: d.name } };
  }

  async _toolListContacts(args) {
    const body = { page_size: args.limit || 20 };
    if (args.search) body.name = args.search;
    const d = await this._request("POST", "/people/search", body);
    return {
      success: true,
      contacts: (Array.isArray(d) ? d : []).map((c) => ({
        id: c.id,
        name: c.name,
        email: c.emails?.[0]?.email,
        phone: c.phone_numbers?.[0]?.number,
        company: c.company_name,
      })),
    };
  }

  async _toolGetContact(args) {
    const d = await this._request("GET", `/people/${args.contactId}`);
    return {
      success: true,
      contact: {
        id: d.id,
        name: d.name,
        emails: d.emails,
        phones: d.phone_numbers,
        company: d.company_name,
        title: d.title,
      },
    };
  }

  async _toolCreateContact(args) {
    const body = { name: args.name };
    if (args.email) body.emails = [{ email: args.email, category: "work" }];
    if (args.phone) body.phone_numbers = [{ number: args.phone, category: "work" }];
    if (args.companyName) body.company_name = args.companyName;
    if (args.title) body.title = args.title;
    const d = await this._request("POST", "/people", body);
    return { success: true, contact: { id: d.id, name: d.name } };
  }

  async _toolListOpportunities(args) {
    const body = { page_size: args.limit || 20 };
    if (args.status) body.status = args.status;
    const d = await this._request("POST", "/opportunities/search", body);
    return {
      success: true,
      opportunities: (Array.isArray(d) ? d : []).map((o) => ({
        id: o.id,
        name: o.name,
        status: o.status,
        value: o.monetary_value,
        closeDate: o.close_date,
      })),
    };
  }

  async _toolCreateOpportunity(args) {
    const body = { name: args.name, status: args.status || "Open" };
    if (args.monetaryValue) body.monetary_value = args.monetaryValue;
    if (args.closeDate)
      body.close_date =
        typeof args.closeDate === "string" && args.closeDate.includes("-")
          ? Math.floor(new Date(args.closeDate).getTime() / 1000)
          : args.closeDate;
    const d = await this._request("POST", "/opportunities", body);
    return {
      success: true,
      opportunity: { id: d.id, name: d.name, status: d.status },
    };
  }

  async _toolListCompanies(args) {
    const d = await this._request("POST", "/companies/search", {
      page_size: args.limit || 20,
    });
    return {
      success: true,
      companies: (Array.isArray(d) ? d : []).map((c) => ({
        id: c.id,
        name: c.name,
        domain: c.email_domain,
      })),
    };
  }

  async _toolAddActivity(args) {
    const typeMap = {
      lead: "lead",
      person: "person",
      opportunity: "opportunity",
    };
    const body = {
      parent: {
        id: args.parentId,
        type: typeMap[args.parentType] || args.parentType,
      },
      details: args.note,
    };
    const d = await this._request("POST", "/activities", body);
    return { success: true, activity: { id: d.id, note: d.details } };
  }
}

module.exports = CopperConnector;
