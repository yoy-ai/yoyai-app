// ============================================
// YOYAI Chargebee Connector
// Subscription billing & revenue management
// Auth: API Key + Site Name
// API: https://apidocs.chargebee.com/docs/api
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class ChargebeeConnector extends BaseConnector {
  constructor() {
    super("chargebee", {
      name: "Chargebee",
      category: "finance",
      authType: "apikey",
      description: "Manage subscriptions, customers, invoices and revenue metrics in Chargebee.",
      requiredFields: [
        {
          key: "apiKey",
          label: "API Key",
          type: "password",
          placeholder: "live_xxx...",
          help: "Chargebee Dashboard → Settings → Configure Chargebee → API Keys → Create a Key",
        },
        {
          key: "siteName",
          label: "Site Name",
          type: "text",
          placeholder: "your-site",
          help: "The subdomain of your Chargebee URL: https://[site-name].chargebee.com",
        },
      ],
      tools: [
        {
          name: "list_subscriptions",
          description: "List subscriptions.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              status: {
                type: "string",
                enum: ["active", "cancelled", "paused", "in_trial", "non_renewing"],
                description: "Filter by status",
              },
            },
            required: [],
          },
        },
        {
          name: "get_subscription",
          description: "Get a subscription by ID.",
          parameters: {
            type: "object",
            properties: { subscriptionId: { type: "string" } },
            required: ["subscriptionId"],
          },
        },
        {
          name: "cancel_subscription",
          description: "Cancel a subscription.",
          parameters: {
            type: "object",
            properties: {
              subscriptionId: { type: "string" },
              endOfTerm: {
                type: "boolean",
                default: true,
                description: "Cancel at end of billing period (true) or immediately (false)",
              },
            },
            required: ["subscriptionId"],
          },
        },
        {
          name: "list_customers",
          description: "List customers.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 20 } },
            required: [],
          },
        },
        {
          name: "get_customer",
          description: "Get a customer by ID.",
          parameters: {
            type: "object",
            properties: { customerId: { type: "string" } },
            required: ["customerId"],
          },
        },
        {
          name: "list_invoices",
          description: "List invoices.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              status: {
                type: "string",
                enum: ["paid", "posted", "payment_due", "not_paid", "voided"],
              },
            },
            required: [],
          },
        },
        {
          name: "get_invoice",
          description: "Get an invoice by ID.",
          parameters: {
            type: "object",
            properties: { invoiceId: { type: "string" } },
            required: ["invoiceId"],
          },
        },
        {
          name: "get_mrr",
          description: "Get current Monthly Recurring Revenue (MRR).",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
  }

  _request(method, path, params = null) {
    return new Promise((resolve, reject) => {
      const site = this.credentials?.siteName || "";
      const key = this.credentials?.apiKey || "";
      let fullPath = `/api/v2${path}`;
      let post = "";
      if (method === "GET" && params) {
        const q = new URLSearchParams(params).toString();
        if (q) fullPath += `?${q}`;
      } else if (params) {
        post = new URLSearchParams(params).toString();
      }
      const auth = Buffer.from(`${key}:`).toString("base64");
      const opts = {
        hostname: `${site}.chargebee.com`,
        port: 443,
        path: fullPath,
        method,
        headers: {
          Authorization: `Basic ${auth}`,
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": "YOY-AI/1.0",
        },
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            const json = JSON.parse(data);
            if (res.statusCode === 401) return reject(new Error("Invalid Chargebee API key or site name."));
            if (res.statusCode >= 400) return reject(new Error(json.message || `Chargebee error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Chargebee API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Chargebee API timeout"));
      });
      if (post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiKey) return { success: false, message: "API Key is required." };
      if (!this.credentials?.siteName) return { success: false, message: "Site Name is required." };
      const d = await this._request("GET", "/customers", { limit: 1 });
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Chargebee connected to site: ${this.credentials.siteName}`,
      };
    } catch (e) {
      return { success: false, message: `Chargebee: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Chargebee is not connected." };
    try {
      switch (toolName) {
        case "list_subscriptions": {
          const p = { limit: args.limit || 20 };
          if (args.status) p["status[is]"] = args.status;
          const d = await this._request("GET", "/subscriptions", p);
          return {
            success: true,
            subscriptions: (d.list || []).map((e) => {
              const s = e.subscription;
              return {
                id: s.id,
                customerId: s.customer_id,
                status: s.status,
                planId: s.plan_id,
                mrr: (s.mrr || 0) / 100,
                currentTermEnd: s.current_term_end ? new Date(s.current_term_end * 1000).toISOString() : null,
              };
            }),
          };
        }
        case "get_subscription": {
          const d = await this._request("GET", `/subscriptions/${args.subscriptionId}`);
          const s = d.subscription;
          return {
            success: true,
            subscription: {
              id: s.id,
              customerId: s.customer_id,
              status: s.status,
              planId: s.plan_id,
              planAmount: (s.plan_amount || 0) / 100,
              mrr: (s.mrr || 0) / 100,
              currentTermEnd: s.current_term_end ? new Date(s.current_term_end * 1000).toISOString() : null,
            },
          };
        }
        case "cancel_subscription": {
          const params = {
            end_of_term: args.endOfTerm !== false ? "true" : "false",
          };
          const d = await this._request("POST", `/subscriptions/${args.subscriptionId}/cancel_for_items`, params);
          return {
            success: true,
            status: d.subscription?.status,
            message: `Subscription ${args.subscriptionId} cancelled.`,
          };
        }
        case "list_customers": {
          const d = await this._request("GET", "/customers", {
            limit: args.limit || 20,
          });
          return {
            success: true,
            customers: (d.list || []).map((e) => {
              const c = e.customer;
              return {
                id: c.id,
                email: c.email,
                firstName: c.first_name,
                lastName: c.last_name,
                createdAt: c.created_at ? new Date(c.created_at * 1000).toISOString() : null,
              };
            }),
          };
        }
        case "get_customer": {
          const d = await this._request("GET", `/customers/${args.customerId}`);
          const c = d.customer;
          return {
            success: true,
            customer: {
              id: c.id,
              email: c.email,
              firstName: c.first_name,
              lastName: c.last_name,
              balance: (c.promotional_credits || 0) / 100,
              createdAt: c.created_at ? new Date(c.created_at * 1000).toISOString() : null,
            },
          };
        }
        case "list_invoices": {
          const p = { limit: args.limit || 20 };
          if (args.status) p["status[is]"] = args.status;
          const d = await this._request("GET", "/invoices", p);
          return {
            success: true,
            invoices: (d.list || []).map((e) => {
              const i = e.invoice;
              return {
                id: i.id,
                customerId: i.customer_id,
                status: i.status,
                total: (i.total || 0) / 100,
                date: i.date ? new Date(i.date * 1000).toISOString() : null,
              };
            }),
          };
        }
        case "get_invoice": {
          const d = await this._request("GET", `/invoices/${args.invoiceId}`);
          const i = d.invoice;
          return {
            success: true,
            invoice: {
              id: i.id,
              customerId: i.customer_id,
              status: i.status,
              total: (i.total || 0) / 100,
              amountDue: (i.amount_due || 0) / 100,
              date: i.date ? new Date(i.date * 1000).toISOString() : null,
              lineItems: (i.line_items || []).map((l) => ({
                description: l.description,
                amount: (l.amount || 0) / 100,
              })),
            },
          };
        }
        case "get_mrr": {
          // Chargebee doesn't have a direct MRR endpoint in v2 — estimate from active subs
          const d = await this._request("GET", "/subscriptions", {
            limit: 100,
            "status[is]": "active",
          });
          const mrr = (d.list || []).reduce((sum, e) => sum + (e.subscription?.mrr || 0), 0) / 100;
          const arr = mrr * 12;
          return {
            success: true,
            activeSubscriptions: (d.list || []).length,
            estimatedMRR: mrr.toFixed(2),
            estimatedARR: arr.toFixed(2),
            currency: "USD",
            note: "Based on first 100 active subscriptions. For full MRR, use the Chargebee dashboard analytics.",
          };
        }
        default:
          return { error: `Unknown Chargebee tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Chargebee error: ${e.message}` };
    }
  }
}

module.exports = ChargebeeConnector;
