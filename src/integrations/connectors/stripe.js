// ============================================
// YOYAI Stripe Connector
// Auth: API Key (secret key)
// Tools: list_customers, list_payments, create_invoice, check_balance
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class StripeConnector extends BaseConnector {
  constructor() {
    super("stripe", {
      name: "Stripe",
      category: "finance",
      authType: "apikey",
      description: "Manage payments, customers, invoices, and check account balance via Stripe.",
      requiredFields: [
        {
          key: "apiKey",
          label: "Secret API Key",
          type: "password",
          placeholder: "sk_live_...",
          help: "Stripe Dashboard → Developers → API Keys → Secret key",
        },
      ],
      tools: [
        {
          name: "list_customers",
          description: "List recent Stripe customers. Returns name, email, and ID.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of customers to return (max 100)", default: 10 },
            },
            required: [],
          },
        },
        {
          name: "list_payments",
          description: "List recent payment intents/charges. Shows amount, status, customer.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of payments to return (max 100)", default: 10 },
            },
            required: [],
          },
        },
        {
          name: "get_balance",
          description: "Get current Stripe account balance (available and pending funds).",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "create_customer",
          description: "Create a new customer in Stripe.",
          parameters: {
            type: "object",
            properties: {
              email: { type: "string", description: "Customer email" },
              name: { type: "string", description: "Customer name" },
              description: { type: "string", description: "Optional notes about this customer" },
            },
            required: ["email", "name"],
          },
        },
        {
          name: "create_invoice",
          description: "Create and send an invoice to a customer.",
          parameters: {
            type: "object",
            properties: {
              customer_id: { type: "string", description: "Stripe customer ID (cus_xxx)" },
              amount: { type: "number", description: "Amount in cents (e.g., 5000 = $50.00)" },
              description: { type: "string", description: "Line item description" },
              currency: { type: "string", description: "Currency code (e.g., aud, usd)", default: "aud" },
            },
            required: ["customer_id", "amount", "description"],
          },
        },
      ],
    });
  }

  // Stripe API helper
  _stripeRequest(method, endpoint, data = null) {
    return new Promise((resolve, reject) => {
      const postData = data ? new URLSearchParams(data).toString() : "";

      const options = {
        hostname: "api.stripe.com",
        path: `/v1/${endpoint}`,
        method: method,
        headers: {
          Authorization: `Bearer ${this.credentials.apiKey}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
      };

      if (method === "GET" && postData) {
        options.path += "?" + postData;
      }

      const req = https.request(options, (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => {
          try {
            const json = JSON.parse(body);
            if (json.error) {
              reject(new Error(json.error.message));
            } else {
              resolve(json);
            }
          } catch (e) {
            reject(new Error("Invalid Stripe response"));
          }
        });
      });

      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Stripe API timeout"));
      });

      if (method !== "GET" && postData) req.write(postData);
      req.end();
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.apiKey) {
        return { success: false, message: "Stripe API key is required." };
      }
      const balance = await this._stripeRequest("GET", "balance");
      const available = balance.available?.[0];
      const currency = available?.currency?.toUpperCase() || "AUD";
      const amount = available ? (available.amount / 100).toFixed(2) : "0.00";
      return { success: true, message: `Connected! Balance: ${currency} $${amount}` };
    } catch (e) {
      return { success: false, message: `Stripe connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.apiKey) {
      return { error: "Stripe is not configured. Please add your API key." };
    }

    try {
      switch (toolName) {
        case "list_customers":
          return await this._listCustomers(args.limit || 10);
        case "list_payments":
          return await this._listPayments(args.limit || 10);
        case "get_balance":
          return await this._getBalance();
        case "create_customer":
          return await this._createCustomer(args);
        case "create_invoice":
          return await this._createInvoice(args);
        default:
          return { error: `Unknown Stripe tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Stripe error: ${e.message}` };
    }
  }

  async _listCustomers(limit) {
    const data = await this._stripeRequest("GET", "customers", { limit: Math.min(limit, 100) });
    const customers = data.data.map((c) => ({
      id: c.id,
      name: c.name,
      email: c.email,
      created: new Date(c.created * 1000).toLocaleDateString(),
    }));
    return { success: true, customers, total: data.data.length };
  }

  async _listPayments(limit) {
    const data = await this._stripeRequest("GET", "payment_intents", { limit: Math.min(limit, 100) });
    const payments = data.data.map((p) => ({
      id: p.id,
      amount: `$${(p.amount / 100).toFixed(2)} ${p.currency.toUpperCase()}`,
      status: p.status,
      customer: p.customer,
      created: new Date(p.created * 1000).toLocaleDateString(),
    }));
    return { success: true, payments, total: data.data.length };
  }

  async _getBalance() {
    const balance = await this._stripeRequest("GET", "balance");
    const result = { available: [], pending: [] };
    for (const b of balance.available || []) {
      result.available.push({ currency: b.currency.toUpperCase(), amount: `$${(b.amount / 100).toFixed(2)}` });
    }
    for (const b of balance.pending || []) {
      result.pending.push({ currency: b.currency.toUpperCase(), amount: `$${(b.amount / 100).toFixed(2)}` });
    }
    return { success: true, balance: result };
  }

  async _createCustomer(args) {
    const data = { email: args.email, name: args.name };
    if (args.description) data.description = args.description;
    const customer = await this._stripeRequest("POST", "customers", data);
    return {
      success: true,
      customer: { id: customer.id, name: customer.name, email: customer.email },
      message: `Customer "${args.name}" created.`,
    };
  }

  async _createInvoice(args) {
    // Step 1: Create invoice item
    await this._stripeRequest("POST", "invoiceitems", {
      customer: args.customer_id,
      amount: args.amount,
      currency: args.currency || "aud",
      description: args.description,
    });
    // Step 2: Create invoice
    const invoice = await this._stripeRequest("POST", "invoices", {
      customer: args.customer_id,
      auto_advance: "true", // auto-finalize
    });
    // Step 3: Send invoice
    const sent = await this._stripeRequest("POST", `invoices/${invoice.id}/send`);
    return {
      success: true,
      invoice: { id: sent.id, number: sent.number, total: `$${(sent.total / 100).toFixed(2)}`, status: sent.status },
      message: `Invoice ${sent.number} created and sent.`,
    };
  }
}

module.exports = StripeConnector;
