// ============================================
// YOYAI Zoho CRM Connector
// Full-featured CRM for SMB and enterprise
// Auth: OAuth 2.0 Access Token
// API: https://www.zoho.com/crm/developer/docs/api/v3/
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class ZohoCRMConnector extends BaseConnector {
  constructor() {
    super("zoho-crm", {
      name: "Zoho CRM",
      category: "crm",
      authType: "apikey",
      description:
        "Manage leads, contacts, deals and accounts in Zoho CRM. Create records, log notes and track pipeline via REST API.",
      requiredFields: [
        {
          key: "accessToken",
          label: "OAuth Access Token",
          type: "password",
          placeholder: "your-access-token",
          help: "Generate via Zoho API Console → Self Client → Generate Code → Exchange for Access Token. Scope: ZohoCRM.modules.ALL",
        },
        {
          key: "region",
          label: "Data Center Region",
          type: "text",
          placeholder: "com",
          help: "Your Zoho region: com (US), eu (Europe), in (India), com.au (Australia), jp (Japan)",
        },
      ],
      tools: [
        {
          name: "list_leads",
          description: "List leads from Zoho CRM.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              sortBy: { type: "string", default: "Modified_Time" },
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
              lastName: { type: "string" },
              firstName: { type: "string" },
              email: { type: "string" },
              phone: { type: "string" },
              company: { type: "string" },
              leadSource: { type: "string" },
            },
            required: ["lastName"],
          },
        },
        {
          name: "list_contacts",
          description: "List contacts.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 20 } },
            required: [],
          },
        },
        {
          name: "create_contact",
          description: "Create a new contact.",
          parameters: {
            type: "object",
            properties: {
              lastName: { type: "string" },
              firstName: { type: "string" },
              email: { type: "string" },
              phone: { type: "string" },
              accountName: { type: "string" },
              title: { type: "string" },
            },
            required: ["lastName"],
          },
        },
        {
          name: "list_deals",
          description: "List deals (opportunities).",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              stage: {
                type: "string",
                description: "e.g. Qualification, Proposal/Price Quote, Closed Won",
              },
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
              dealName: { type: "string" },
              accountName: { type: "string" },
              amount: { type: "number" },
              closeDate: { type: "string", description: "YYYY-MM-DD" },
              stage: { type: "string", default: "Qualification" },
            },
            required: ["dealName", "closeDate"],
          },
        },
        {
          name: "list_accounts",
          description: "List accounts/companies.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 20 } },
            required: [],
          },
        },
        {
          name: "search_records",
          description: "Search across any module by keyword.",
          parameters: {
            type: "object",
            properties: {
              module: {
                type: "string",
                enum: ["Leads", "Contacts", "Deals", "Accounts"],
                default: "Contacts",
              },
              criteria: {
                type: "string",
                description: "e.g. (Email:equals:john@example.com)",
              },
            },
            required: ["criteria"],
          },
        },
        {
          name: "add_note",
          description: "Add a note to any CRM record.",
          parameters: {
            type: "object",
            properties: {
              module: {
                type: "string",
                enum: ["Leads", "Contacts", "Deals", "Accounts"],
              },
              recordId: { type: "string" },
              title: { type: "string" },
              note: { type: "string" },
            },
            required: ["module", "recordId", "note"],
          },
        },
      ],
    });
  }

  _base() {
    const region = (this.credentials?.region || "com").replace(/^\./, "");
    return `www.zohoapis.${region}`;
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: this._base(),
        port: 443,
        path: `/crm/v3${path}`,
        method,
        headers: {
          Authorization: `Zoho-oauthtoken ${this.credentials?.accessToken || ""}`,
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
            if (res.statusCode === 401)
              return reject(new Error("Invalid or expired Zoho access token. Regenerate via Zoho API Console."));
            if (res.statusCode === 403)
              return reject(new Error("Insufficient Zoho CRM permissions. Check OAuth scope: ZohoCRM.modules.ALL"));
            if (res.statusCode >= 400)
              return reject(new Error(json.message || json.code || `Zoho error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Zoho CRM API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Zoho CRM API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessToken) return { success: false, message: "OAuth Access Token is required." };
      const d = await this._request("GET", "/users?type=CurrentUser");
      const user = d.users?.[0];
      this.connected = true;
      this.accountEmail = user?.email;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Zoho CRM connected as ${user?.full_name || user?.email} (${user?.role?.name || ""})`,
      };
    } catch (e) {
      return { success: false, message: `Zoho CRM: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Zoho CRM is not connected." };
    try {
      const _map = (records, fields) =>
        (Array.isArray(records) ? records : []).map((r) => {
          const out = { id: r.id };
          fields.forEach((f) => {
            if (r[f] !== undefined) out[f.toLowerCase().replace(/_/g, "")] = r[f];
          });
          return out;
        });
      switch (toolName) {
        case "list_leads": {
          const d = await this._request(
            "GET",
            `/Leads?per_page=${args.limit || 20}&sort_by=${args.sortBy || "Modified_Time"}&sort_order=desc`,
          );
          return {
            success: true,
            leads: _map(d.data || [], [
              "Last_Name",
              "First_Name",
              "Email",
              "Phone",
              "Company",
              "Lead_Status",
              "Lead_Source",
            ]),
          };
        }
        case "create_lead": {
          const data = { Last_Name: args.lastName };
          if (args.firstName) data.First_Name = args.firstName;
          if (args.email) data.Email = args.email;
          if (args.phone) data.Phone = args.phone;
          if (args.company) data.Company = args.company;
          if (args.leadSource) data.Lead_Source = args.leadSource;
          const d = await this._request("POST", "/Leads", { data: [data] });
          return {
            success: true,
            lead: { id: d.data?.[0]?.details?.id },
            message: `Lead "${args.lastName}" created.`,
          };
        }
        case "list_contacts": {
          const d = await this._request(
            "GET",
            `/Contacts?per_page=${args.limit || 20}&sort_by=Modified_Time&sort_order=desc`,
          );
          return {
            success: true,
            contacts: _map(d.data || [], ["Last_Name", "First_Name", "Email", "Phone", "Account_Name", "Title"]),
          };
        }
        case "create_contact": {
          const data = { Last_Name: args.lastName };
          if (args.firstName) data.First_Name = args.firstName;
          if (args.email) data.Email = args.email;
          if (args.phone) data.Phone = args.phone;
          if (args.accountName) data.Account_Name = args.accountName;
          if (args.title) data.Title = args.title;
          const d = await this._request("POST", "/Contacts", { data: [data] });
          return {
            success: true,
            contact: { id: d.data?.[0]?.details?.id },
            message: `Contact "${args.lastName}" created.`,
          };
        }
        case "list_deals": {
          let path = `/Deals?per_page=${args.limit || 20}&sort_by=Modified_Time&sort_order=desc`;
          if (args.stage) path += `&criteria=(Stage:equals:${encodeURIComponent(args.stage)})`;
          const d = await this._request("GET", path);
          return {
            success: true,
            deals: _map(d.data || [], ["Deal_Name", "Account_Name", "Amount", "Stage", "Closing_Date"]),
          };
        }
        case "create_deal": {
          const data = {
            Deal_Name: args.dealName,
            Stage: args.stage || "Qualification",
            Closing_Date: args.closeDate,
          };
          if (args.accountName) data.Account_Name = args.accountName;
          if (args.amount) data.Amount = args.amount;
          const d = await this._request("POST", "/Deals", { data: [data] });
          return {
            success: true,
            deal: { id: d.data?.[0]?.details?.id },
            message: `Deal "${args.dealName}" created.`,
          };
        }
        case "list_accounts": {
          const d = await this._request("GET", `/Accounts?per_page=${args.limit || 20}`);
          return {
            success: true,
            accounts: _map(d.data || [], ["Account_Name", "Phone", "Website", "Industry", "Annual_Revenue"]),
          };
        }
        case "search_records": {
          const d = await this._request(
            "GET",
            `/${args.module}/search?criteria=${encodeURIComponent(args.criteria)}&per_page=20`,
          );
          return {
            success: true,
            records: d.data || [],
            count: d.info?.count || 0,
          };
        }
        case "add_note": {
          const data = {
            Parent_Id: { id: args.recordId },
            se_module: args.module.slice(0, -1),
            Note_Title: args.title || "Note",
            Note_Content: args.note,
          };
          const d = await this._request("POST", "/Notes", { data: [data] });
          return { success: true, note: { id: d.data?.[0]?.details?.id } };
        }
        default:
          return { error: `Unknown Zoho CRM tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Zoho CRM error: ${e.message}` };
    }
  }
}

module.exports = ZohoCRMConnector;
