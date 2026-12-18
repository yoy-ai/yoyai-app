// ============================================
// YOYAI PayPal Connector
// Auth: Client ID + Secret (OAuth2)
// Tools: list_transactions, get_balance, send_payment, list_invoices
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class PayPalConnector extends BaseConnector {
  constructor() {
    super("paypal", {
      name: "PayPal",
      category: "finance",
      authType: "oauth2",
      description: "Manage transactions, check balance, send payments, and list invoices via PayPal API.",
      requiredFields: [
        {
          key: "clientId",
          label: "Client ID",
          type: "text",
          placeholder: "Ae...",
          help: "PayPal Developer Dashboard → App Client ID",
        },
        {
          key: "clientSecret",
          label: "Client Secret",
          type: "password",
          placeholder: "EIn...",
          help: "PayPal Developer Dashboard → App Secret",
        },
        {
          key: "sandbox",
          label: "Use Sandbox",
          type: "text",
          placeholder: "true or false",
          help: "Set to true for sandbox, false for live",
        },
      ],
      tools: [
        {
          name: "list_transactions",
          description: "List recent PayPal transactions.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of transactions to return", default: 20 },
            },
            required: [],
          },
        },
        {
          name: "get_balance",
          description: "Get PayPal account balance.",
          parameters: {
            type: "object",
            properties: {},
            required: [],
          },
        },
        {
          name: "send_payment",
          description: "Send a payment to another PayPal account.",
          parameters: {
            type: "object",
            properties: {
              to_email: { type: "string", description: "Recipient PayPal email" },
              amount: { type: "number", description: "Amount to send" },
              currency: { type: "string", description: "Currency code (e.g., AUD, USD)", default: "AUD" },
              note: { type: "string", description: "Optional note" },
            },
            required: ["to_email", "amount"],
          },
        },
        {
          name: "list_invoices",
          description: "List invoices from PayPal.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of invoices to return", default: 20 },
            },
            required: [],
          },
        },
      ],
    });
  }

  // Get OAuth2 access token
  async _getAccessToken() {
    const isSandbox = this.credentials.sandbox === "true" || this.credentials.sandbox === true;
    const host = isSandbox ? "api-m.sandbox.paypal.com" : "api-m.paypal.com";

    const credentials = Buffer.from(`${this.credentials.clientId}:${this.credentials.clientSecret}`).toString("base64");

    return new Promise((resolve, reject) => {
      const options = {
        hostname: host,
        path: "/v1/oauth2/token",
        method: "POST",
        headers: {
          Authorization: `Basic ${credentials}`,
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
      };

      const req = https.request(options, (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => {
          try {
            const json = JSON.parse(body);
            if (json.access_token) {
              resolve({ token: json.access_token, host });
            } else {
              reject(new Error(json.error_description || "Failed to get access token"));
            }
          } catch (e) {
            reject(new Error("Invalid PayPal token response"));
          }
        });
      });

      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("PayPal token request timeout"));
      });
      req.write("grant_type=client_credentials");
      req.end();
    });
  }

  // PayPal API helper
  _apiRequest(method, endpoint, data = null, token = null) {
    // biome-ignore lint/suspicious/noAsyncPromiseExecutor: requires await inside executor; refactor is a larger change — eslint-disable in place
    return new Promise(async (resolve, reject) => {
      let authToken = token;
      let host = "api-m.paypal.com";

      // Get token if not provided
      if (!authToken) {
        try {
          const tokenResult = await this._getAccessToken();
          authToken = tokenResult.token;
          host = tokenResult.host;
        } catch (e) {
          reject(e);
          return;
        }
      }

      const postData = data ? JSON.stringify(data) : "";

      const options = {
        hostname: host,
        path: `/v1/${endpoint}`,
        method: method,
        headers: {
          Authorization: `Bearer ${authToken}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
      };

      const req = https.request(options, (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => {
          try {
            const json = JSON.parse(body);
            if (res.statusCode >= 400) {
              reject(new Error(json.message || json.error || json.error_description || `HTTP ${res.statusCode}`));
            } else {
              resolve(json);
            }
          } catch (e) {
            reject(new Error("Invalid PayPal API response"));
          }
        });
      });

      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("PayPal API timeout"));
      });

      if (method !== "GET" && postData) req.write(postData);
      req.end();
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.clientId || !this.credentials?.clientSecret) {
        return { success: false, message: "PayPal client ID and secret are required." };
      }
      const balance = await this._apiRequest("GET", "reporting/balances");
      const b = balance.balances?.[0];
      return { success: true, message: `Connected! Balance: ${b?.available?.value} ${b?.available?.currency}` };
    } catch (e) {
      return { success: false, message: `PayPal connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.clientId || !this.credentials?.clientSecret) {
      return { error: "PayPal is not configured. Please add client ID and secret." };
    }

    try {
      switch (toolName) {
        case "list_transactions":
          return await this._listTransactions(args.limit || 20);
        case "get_balance":
          return await this._getBalance();
        case "send_payment":
          return await this._sendPayment(args);
        case "list_invoices":
          return await this._listInvoices(args.limit || 20);
        default:
          return { error: `Unknown PayPal tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `PayPal error: ${e.message}` };
    }
  }

  async _listTransactions(limit) {
    const isSandbox = this.credentials.sandbox === "true" || this.credentials.sandbox === true;
    const host = isSandbox ? "api-m.sandbox.paypal.com" : "api-m.paypal.com";

    // Get token first
    const tokenResult = await this._getAccessToken();
    const token = tokenResult.token;

    const data = await this._apiRequest(
      "GET",
      `reporting/transactions?start_date=2020-01-01T00:00:00Z&end_date=${new Date().toISOString()}&fields=all&page_size=${Math.min(limit, 100)}`,
      null,
      token,
    );
    const transactions = (data.transaction_details || []).map((t) => ({
      id: t.transaction_info?.transaction_id,
      date: t.transaction_info?.transaction_init_date,
      amount: `${t.transaction_info?.transaction_event_code} - ${t.transaction_info?.transaction_amount?.currency_code} ${t.transaction_info?.transaction_amount?.value}`,
      status: t.transaction_info?.transaction_status,
    }));
    return { success: true, transactions, total: transactions.length };
  }

  async _getBalance() {
    const balance = await this._apiRequest("GET", "reporting/balances");
    const balances =
      balance.balances?.map((b) => ({
        currency: b.currency,
        available: b.available?.value,
        pending: b.pending?.value,
      })) || [];
    return { success: true, balances };
  }

  async _sendPayment(args) {
    const payload = {
      sender_batch_header: {
        sender_batch_id: `batch_${Date.now()}`,
        email_subject: "You have received a payment",
        email_message: args.note || "Thank you for your payment!",
      },
      items: [
        {
          recipient_type: "EMAIL",
          amount: { value: args.amount, currency: args.currency || "AUD" },
          receiver: args.to_email,
          note: args.note || "Payment sent via YOYAI",
        },
      ],
    };
    const result = await this._apiRequest("POST", "payments/payouts", payload);
    return {
      success: true,
      payoutId: result.batch_header?.payout_batch_id,
      message: `Payment of ${args.amount} ${args.currency || "AUD"} sent to ${args.to_email}`,
    };
  }

  async _listInvoices(limit) {
    const data = await this._apiRequest("GET", `invoicing/invoices?count=${Math.min(limit, 100)}`);
    const invoices = (data.invoices || []).map((i) => ({
      id: i.id,
      number: i.number,
      status: i.status,
      total: i.total_amount?.value,
      currency: i.total_amount?.currency,
      due_date: i.due_date,
      email: i.billing_info?.[0]?.email,
    }));
    return { success: true, invoices, total: invoices.length };
  }
}

module.exports = PayPalConnector;
