// ============================================
// YOYAI FreshBooks Connector
// Invoicing, time tracking & expense management
// Auth: OAuth2 Access Token
// API: https://api.freshbooks.com
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class FreshBooksConnector extends BaseConnector {
  constructor() {
    super("freshbooks", {
      name: "FreshBooks",
      category: "finance",
      authType: "oauth2",
      description: "Manage invoices, clients, expenses and payments via the FreshBooks REST API.",
      requiredFields: [
        {
          key: "accessToken",
          label: "OAuth2 Access Token",
          type: "password",
          placeholder: "eyJhbGci...",
          help: "my.freshbooks.com → Settings → Developer Portal → OAuth2 App → Access Token",
        },
        {
          key: "accountId",
          label: "Account ID",
          type: "text",
          placeholder: "ABC123xyz",
          help: "Your FreshBooks account ID (visible in the URL when logged in: my.freshbooks.com/service/auth/ABC123xyz/dashboard)",
        },
      ],
      tools: [
        {
          name: "list_invoices",
          description: "List invoices.",
          parameters: {
            type: "object",
            properties: {
              page: { type: "number", default: 1 },
              perPage: { type: "number", default: 20 },
              status: { type: "string" },
            },
            required: [],
          },
        },
        {
          name: "get_invoice",
          description: "Get details of a specific invoice.",
          parameters: {
            type: "object",
            properties: { invoiceId: { type: "string" } },
            required: ["invoiceId"],
          },
        },
        {
          name: "create_invoice",
          description: "Create a new invoice.",
          parameters: {
            type: "object",
            properties: {
              clientId: { type: "string" },
              lines: { type: "array" },
              notes: { type: "string" },
              dueDate: { type: "string" },
            },
            required: ["clientId"],
          },
        },
        {
          name: "update_invoice",
          description: "Update an existing invoice.",
          parameters: {
            type: "object",
            properties: {
              invoiceId: { type: "string" },
              status: { type: "string" },
              notes: { type: "string" },
            },
            required: ["invoiceId"],
          },
        },
        {
          name: "list_clients",
          description: "List clients.",
          parameters: {
            type: "object",
            properties: {
              page: { type: "number", default: 1 },
              perPage: { type: "number", default: 20 },
            },
            required: [],
          },
        },
        {
          name: "get_client",
          description: "Get a specific client.",
          parameters: {
            type: "object",
            properties: { clientId: { type: "string" } },
            required: ["clientId"],
          },
        },
        {
          name: "list_expenses",
          description: "List expenses.",
          parameters: {
            type: "object",
            properties: {
              page: { type: "number", default: 1 },
              perPage: { type: "number", default: 20 },
            },
            required: [],
          },
        },
        {
          name: "get_account",
          description: "Get account information.",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
    this.baseUrl = "api.freshbooks.com";
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: this.baseUrl,
        port: 443,
        path,
        method,
        headers: {
          Authorization: `Bearer ${this.credentials?.accessToken || ""}`,
          "Content-Type": "application/json",
          "Api-Version": "alpha",
          "User-Agent": "YOY-AI/1.0",
        },
      };
      if (post) opts.headers["Content-Length"] = Buffer.byteLength(post);
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            if (res.statusCode === 204) return resolve({});
            const json = JSON.parse(data);
            if (res.statusCode === 401) return reject(new Error("Invalid FreshBooks access token."));
            if (res.statusCode >= 400)
              return reject(new Error(json.error_description || json.message || `FreshBooks error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid FreshBooks API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("FreshBooks API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessToken) return { success: false, message: "OAuth2 Access Token is required." };
      if (!this.credentials?.accountId) return { success: false, message: "Account ID is required." };
      const d = await this._request(
        "GET",
        `/accounting/account/${this.credentials.accountId}/invoices/invoices?per_page=1`,
      );
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      const total = d.response?.result?.total || 0;
      return {
        success: true,
        message: `FreshBooks connected. ${total} invoice(s) found.`,
      };
    } catch (e) {
      return { success: false, message: `FreshBooks: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "FreshBooks is not connected." };
    const acct = this.credentials.accountId;
    try {
      switch (toolName) {
        case "list_invoices": {
          let q = `?per_page=${args.perPage || 20}&page=${args.page || 1}`;
          if (args.status) q += `&search[status]=${args.status}`;
          const d = await this._request("GET", `/accounting/account/${acct}/invoices/invoices${q}`);
          const invoices = (d.response?.result?.invoices || []).map((i) => ({
            id: i.id,
            invoiceNumber: i.invoice_number,
            clientId: i.customerid,
            status: i.display_status,
            amount: i.amount?.amount,
            currency: i.amount?.code,
            dueDate: i.due_date,
            createdAt: i.create_date,
          }));
          return { success: true, total: d.response?.result?.total, invoices };
        }
        case "get_invoice": {
          const d = await this._request("GET", `/accounting/account/${acct}/invoices/invoices/${args.invoiceId}`);
          const i = d.response?.result?.invoice;
          return {
            success: true,
            invoice: {
              id: i.id,
              invoiceNumber: i.invoice_number,
              clientId: i.customerid,
              status: i.display_status,
              amount: i.amount?.amount,
              currency: i.amount?.code,
              dueDate: i.due_date,
              notes: i.notes,
              lines: i.lines,
            },
          };
        }
        case "create_invoice": {
          const payload = {
            invoice: {
              customerid: args.clientId,
              lines: (args.lines || []).map((l) => ({
                name: l.name,
                qty: l.qty || 1,
                unit_cost: { amount: l.amount || 0, code: "USD" },
              })),
              notes: args.notes || "",
            },
          };
          if (args.dueDate) payload.invoice.due_date = args.dueDate;
          const d = await this._request("POST", `/accounting/account/${acct}/invoices/invoices`, payload);
          const i = d.response?.result?.invoice;
          return {
            success: true,
            invoiceId: i?.id,
            invoiceNumber: i?.invoice_number,
            status: i?.display_status,
          };
        }
        case "update_invoice": {
          const payload = { invoice: {} };
          if (args.status) payload.invoice.status = args.status;
          if (args.notes) payload.invoice.notes = args.notes;
          const d = await this._request(
            "PUT",
            `/accounting/account/${acct}/invoices/invoices/${args.invoiceId}`,
            payload,
          );
          const i = d.response?.result?.invoice;
          return { success: true, invoiceId: i?.id, status: i?.display_status };
        }
        case "list_clients": {
          const q = `?per_page=${args.perPage || 20}&page=${args.page || 1}`;
          const d = await this._request("GET", `/accounting/account/${acct}/users/clients${q}`);
          const clients = (d.response?.result?.clients || []).map((c) => ({
            id: c.id,
            name: `${c.fname || ""} ${c.lname || ""}`.trim() || c.organization,
            email: c.email,
            organization: c.organization,
          }));
          return { success: true, total: d.response?.result?.total, clients };
        }
        case "get_client": {
          const d = await this._request("GET", `/accounting/account/${acct}/users/clients/${args.clientId}`);
          const c = d.response?.result?.client;
          return {
            success: true,
            client: {
              id: c.id,
              firstName: c.fname,
              lastName: c.lname,
              email: c.email,
              organization: c.organization,
              phone: c.home_phone,
              currency: c.currency_code,
            },
          };
        }
        case "list_expenses": {
          const q = `?per_page=${args.perPage || 20}&page=${args.page || 1}`;
          const d = await this._request("GET", `/accounting/account/${acct}/expenses/expenses${q}`);
          const expenses = (d.response?.result?.expenses || []).map((e) => ({
            id: e.id,
            amount: e.amount?.amount,
            currency: e.amount?.code,
            vendor: e.vendor,
            notes: e.notes,
            date: e.date,
          }));
          return { success: true, total: d.response?.result?.total, expenses };
        }
        case "get_account": {
          const d = await this._request("GET", `/auth/api/v1/users/me`);
          const biz = d.response?.business_memberships?.[0]?.business;
          return {
            success: true,
            account: {
              name: biz?.name,
              id: biz?.id,
              accountId: acct,
              phone: biz?.phone,
            },
          };
        }
        default:
          return { error: `Unknown FreshBooks tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `FreshBooks error: ${e.message}` };
    }
  }
}

module.exports = FreshBooksConnector;
