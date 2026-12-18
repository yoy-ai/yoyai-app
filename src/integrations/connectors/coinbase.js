// ============================================
// YOYAI Coinbase Connector
// Crypto prices, portfolio, transactions + Commerce
// Auth: API Key + Secret (Advanced Trade)
// API: https://docs.cloud.coinbase.com/advanced-trade-api/docs
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");
const crypto = require("crypto");

class CoinbaseConnector extends BaseConnector {
  constructor() {
    super("coinbase", {
      name: "Coinbase",
      category: "finance",
      authType: "apikey",
      description: "Get crypto prices, portfolio balances, transaction history and manage Coinbase Commerce charges.",
      requiredFields: [
        {
          key: "apiKey",
          label: "API Key",
          type: "text",
          placeholder: "organizations/xxx/apiKeys/yyy",
          help: "Coinbase Advanced Trade → Settings → API Keys → Create New API Key. Scopes needed: wallet:accounts:read, wallet:transactions:read.",
        },
        {
          key: "apiSecret",
          label: "API Secret (PEM)",
          type: "password",
          placeholder: "-----BEGIN EC PRIVATE KEY-----\n...",
          help: "The private key shown when creating the API key. Paste the full PEM including BEGIN/END lines.",
        },
        {
          key: "commerceApiKey",
          label: "Commerce API Key (optional)",
          type: "password",
          placeholder: "xxx...",
          help: "From commerce.coinbase.com → Settings → API Keys. Only needed for charge management.",
        },
      ],
      tools: [
        {
          name: "get_price",
          description: "Get current price of a crypto asset.",
          parameters: {
            type: "object",
            properties: {
              symbol: { type: "string", description: "e.g. BTC, ETH, SOL" },
              currency: { type: "string", default: "USD" },
            },
            required: ["symbol"],
          },
        },
        {
          name: "get_prices",
          description: "Get prices for multiple assets at once.",
          parameters: {
            type: "object",
            properties: {
              symbols: {
                type: "array",
                items: { type: "string" },
                description: 'e.g. ["BTC","ETH","SOL"]',
              },
              currency: { type: "string", default: "USD" },
            },
            required: ["symbols"],
          },
        },
        {
          name: "list_accounts",
          description: "List all Coinbase portfolio accounts.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "get_account",
          description: "Get balance for a specific account.",
          parameters: {
            type: "object",
            properties: { accountId: { type: "string" } },
            required: ["accountId"],
          },
        },
        {
          name: "list_transactions",
          description: "List recent transactions for an account.",
          parameters: {
            type: "object",
            properties: {
              accountId: { type: "string" },
              limit: { type: "number", default: 25 },
            },
            required: ["accountId"],
          },
        },
        {
          name: "get_exchange_rate",
          description: "Get exchange rates for a base currency.",
          parameters: {
            type: "object",
            properties: { currency: { type: "string", default: "USD" } },
            required: [],
          },
        },
        {
          name: "list_charges",
          description: "List Coinbase Commerce payment charges.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 25 } },
            required: [],
          },
        },
        {
          name: "create_charge",
          description: "Create a Coinbase Commerce payment charge.",
          parameters: {
            type: "object",
            properties: {
              name: { type: "string" },
              description: { type: "string" },
              amount: { type: "number" },
              currency: { type: "string", default: "USD" },
              metadata: { type: "object" },
            },
            required: ["name", "amount"],
          },
        },
      ],
    });
  }

  // Public endpoints — no auth needed
  _publicRequest(path) {
    return new Promise((resolve, reject) => {
      const opts = {
        hostname: "api.coinbase.com",
        port: 443,
        path,
        method: "GET",
        headers: { Accept: "application/json", "User-Agent": "YOY-AI/1.0" },
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            resolve(JSON.parse(data));
          } catch (e) {
            reject(new Error("Invalid Coinbase API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(10000, () => {
        req.destroy();
        reject(new Error("Coinbase API timeout"));
      });
      req.end();
    });
  }

  _sign(method, path, body) {
    const ts = Math.floor(Date.now() / 1000).toString();
    const message = ts + method.toUpperCase() + path + (body || "");
    const pem = (this.credentials?.apiSecret || "").replace(/\\n/g, "\n");
    const sign = crypto.createSign("SHA256");
    sign.update(message);
    const signature = sign.sign(pem, "hex");
    return { ts, signature };
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const postBody = body ? JSON.stringify(body) : "";
      let hdrs;
      try {
        const { ts, signature } = this._sign(method, path, postBody);
        hdrs = {
          "CB-ACCESS-KEY": this.credentials?.apiKey || "",
          "CB-ACCESS-SIGN": signature,
          "CB-ACCESS-TIMESTAMP": ts,
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": "YOY-AI/1.0",
        };
      } catch (e) {
        return reject(new Error(`Signing failed: ${e.message}. Check API Secret PEM format.`));
      }
      const opts = {
        hostname: "api.coinbase.com",
        port: 443,
        path,
        method,
        headers: hdrs,
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            const json = JSON.parse(data);
            if (res.statusCode === 401) return reject(new Error("Invalid Coinbase API key or secret."));
            if (res.statusCode >= 400)
              return reject(new Error(json.preview?.message || json.message || `Coinbase error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Coinbase API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Coinbase API timeout"));
      });
      if (method !== "GET" && postBody) req.write(postBody);
      req.end();
    });
  }

  _commerce(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "api.commerce.coinbase.com",
        port: 443,
        path,
        method,
        headers: {
          "X-CC-Api-Key": this.credentials?.commerceApiKey || "",
          "X-CC-Version": "2018-03-22",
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
            const json = JSON.parse(data);
            if (res.statusCode >= 400)
              return reject(new Error(json.error?.message || `Commerce error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Coinbase Commerce response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Coinbase Commerce timeout"));
      });
      if (post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      // Use public price API to test — no auth required for basic validation
      const d = await this._publicRequest("/v2/prices/BTC-USD/spot");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      const price = d.data?.amount;
      return {
        success: true,
        message: `Coinbase connected. BTC spot price: $${parseFloat(price).toLocaleString()} USD`,
      };
    } catch (e) {
      return { success: false, message: `Coinbase: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Coinbase is not connected." };
    try {
      switch (toolName) {
        case "get_price": {
          const sym = (args.symbol || "BTC").toUpperCase();
          const cur = (args.currency || "USD").toUpperCase();
          const d = await this._publicRequest(`/v2/prices/${sym}-${cur}/spot`);
          return {
            success: true,
            symbol: sym,
            currency: cur,
            price: parseFloat(d.data?.amount),
            formatted: `$${parseFloat(d.data?.amount).toLocaleString()} ${cur}`,
          };
        }
        case "get_prices": {
          const cur = (args.currency || "USD").toUpperCase();
          const results = {};
          for (const sym of args.symbols || []) {
            try {
              const d = await this._publicRequest(`/v2/prices/${sym.toUpperCase()}-${cur}/spot`);
              results[sym.toUpperCase()] = parseFloat(d.data?.amount);
            } catch {
              results[sym.toUpperCase()] = null;
            }
          }
          return { success: true, currency: cur, prices: results };
        }
        case "list_accounts": {
          const d = await this._request("GET", "/v2/accounts?limit=100");
          return {
            success: true,
            accounts: (d.data || [])
              .filter((a) => parseFloat(a.balance?.amount || 0) > 0 || a.primary)
              .map((a) => ({
                id: a.id,
                name: a.name,
                currency: a.balance?.currency,
                balance: parseFloat(a.balance?.amount || 0),
                nativeBalance: a.native_balance?.amount,
              })),
          };
        }
        case "get_account": {
          const d = await this._request("GET", `/v2/accounts/${args.accountId}`);
          const a = d.data;
          return {
            success: true,
            account: {
              id: a.id,
              name: a.name,
              currency: a.balance?.currency,
              balance: parseFloat(a.balance?.amount || 0),
              nativeBalance: a.native_balance?.amount,
              type: a.type,
              isPrimary: a.primary,
            },
          };
        }
        case "list_transactions": {
          const d = await this._request("GET", `/v2/accounts/${args.accountId}/transactions?limit=${args.limit || 25}`);
          return {
            success: true,
            transactions: (d.data || []).map((t) => ({
              id: t.id,
              type: t.type,
              status: t.status,
              amount: t.amount?.amount,
              currency: t.amount?.currency,
              nativeAmount: t.native_amount?.amount,
              description: t.details?.title,
              createdAt: t.created_at,
            })),
          };
        }
        case "get_exchange_rate": {
          const cur = (args.currency || "USD").toUpperCase();
          const d = await this._publicRequest(`/v2/exchange-rates?currency=${cur}`);
          const rates = d.data?.rates || {};
          const top = ["BTC", "ETH", "SOL", "USDT", "BNB", "XRP", "ADA", "DOT"].reduce((obj, k) => {
            if (rates[k]) obj[k] = parseFloat(rates[k]);
            return obj;
          }, {});
          return { success: true, base: cur, rates: top };
        }
        case "list_charges": {
          if (!this.credentials?.commerceApiKey) return { error: "Commerce API Key is required for this tool." };
          const d = await this._commerce("GET", `/charges?limit=${args.limit || 25}`);
          return {
            success: true,
            charges: (d.data || []).map((c) => ({
              id: c.id,
              code: c.code,
              name: c.name,
              amount: c.pricing?.local?.amount,
              currency: c.pricing?.local?.currency,
              status: c.timeline?.slice(-1)[0]?.status,
              createdAt: c.created_at,
            })),
          };
        }
        case "create_charge": {
          if (!this.credentials?.commerceApiKey) return { error: "Commerce API Key is required for this tool." };
          const body = {
            name: args.name,
            description: args.description || args.name,
            pricing_type: "fixed_price",
            local_price: {
              amount: String(args.amount),
              currency: args.currency || "USD",
            },
            metadata: args.metadata,
          };
          const d = await this._commerce("POST", "/charges", body);
          return {
            success: true,
            chargeId: d.data?.id,
            code: d.data?.code,
            hostedUrl: d.data?.hosted_url,
            amount: `${args.amount} ${args.currency || "USD"}`,
          };
        }
        default:
          return { error: `Unknown Coinbase tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Coinbase error: ${e.message}` };
    }
  }
}

module.exports = CoinbaseConnector;
