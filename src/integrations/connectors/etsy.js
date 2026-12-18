// ============================================
// YOYAI Etsy Connector
// Global marketplace for handmade & vintage
// Auth: API Key (keystring) for reads, OAuth access token for writes
// API: https://developers.etsy.com/documentation/
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class EtsyConnector extends BaseConnector {
  constructor() {
    super("etsy", {
      name: "Etsy",
      category: "ecommerce",
      authType: "apikey",
      description: "Manage your Etsy shop: view orders, update listings, track inventory and monitor shop stats.",
      requiredFields: [
        {
          key: "apiKey",
          label: "API Key (keystring)",
          type: "password",
          placeholder: "your-keystring",
          help: "developer.etsy.com → Create App → copy keystring. Read-only access. For write access, also provide an OAuth access token.",
        },
        {
          key: "accessToken",
          label: "OAuth Access Token (for writes)",
          type: "password",
          placeholder: "optional-for-writes",
          help: "Optional. Generate via Etsy OAuth flow for write access (listings, prices, inventory). Leave blank for read-only.",
        },
        {
          key: "shopId",
          label: "Shop ID or Name",
          type: "text",
          placeholder: "MyEtsyShop",
          help: "Your Etsy shop name from your URL: etsy.com/shop/YOUR-SHOP-NAME",
        },
      ],
      tools: [
        {
          name: "get_shop",
          description: "Get your Etsy shop info.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_listings",
          description: "List active product listings.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 25 },
              state: {
                type: "string",
                enum: ["active", "inactive", "draft", "all"],
                default: "active",
              },
            },
            required: [],
          },
        },
        {
          name: "get_listing",
          description: "Get details of a listing.",
          parameters: {
            type: "object",
            properties: { listingId: { type: "number" } },
            required: ["listingId"],
          },
        },
        {
          name: "update_listing",
          description: "Update a listing title, price, or quantity.",
          parameters: {
            type: "object",
            properties: {
              listingId: { type: "number" },
              title: { type: "string" },
              price: { type: "number" },
              quantity: { type: "number" },
              state: { type: "string", enum: ["active", "inactive", "draft"] },
            },
            required: ["listingId"],
          },
        },
        {
          name: "list_orders",
          description: "List recent orders (receipts).",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              status: {
                type: "string",
                description: "paid, completed, open, cancelled",
              },
            },
            required: [],
          },
        },
        {
          name: "get_order",
          description: "Get details of an order.",
          parameters: {
            type: "object",
            properties: { receiptId: { type: "number" } },
            required: ["receiptId"],
          },
        },
        {
          name: "list_reviews",
          description: "Get shop reviews.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 10 } },
            required: [],
          },
        },
        {
          name: "get_stats",
          description: "Get shop transaction stats.",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const apiKey = this.credentials?.apiKey || "";
      const token = this.credentials?.accessToken;
      const post = body ? JSON.stringify(body) : "";
      const authHeader = token ? `Bearer ${token}` : null;
      const headers = {
        "x-api-key": apiKey,
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "YOY-AI/1.0",
      };
      if (authHeader) headers.Authorization = authHeader;
      const opts = {
        hostname: "openapi.etsy.com",
        port: 443,
        path: `/v3${path}`,
        method,
        headers,
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            if (res.statusCode === 204) return resolve({});
            const json = JSON.parse(data);
            if (res.statusCode === 401) return reject(new Error("Invalid Etsy API key or expired access token."));
            if (res.statusCode === 403)
              return reject(new Error("Etsy access denied. Write operations require an OAuth access token."));
            if (res.statusCode === 404) return reject(new Error(`Etsy resource not found: ${path}`));
            if (res.statusCode >= 400)
              return reject(new Error(json.error || json.error_description || `Etsy error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Etsy API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Etsy API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiKey) return { success: false, message: "API Key is required." };
      if (!this.credentials?.shopId) return { success: false, message: "Shop ID or name is required." };
      const d = await this._request("GET", `/application/shops/${encodeURIComponent(this.credentials.shopId)}`);
      this.connected = true;
      this.shopId = d.shop_id;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Etsy connected to shop "${d.shop_name}" (${d.transaction_sold_count || 0} sales)`,
      };
    } catch (e) {
      return { success: false, message: `Etsy: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Etsy is not connected." };
    const shopId = this.shopId || this.credentials.shopId;
    try {
      switch (toolName) {
        case "get_shop": {
          const d = await this._request("GET", `/application/shops/${encodeURIComponent(shopId)}`);
          return {
            success: true,
            shop: {
              id: d.shop_id,
              name: d.shop_name,
              title: d.title,
              sales: d.transaction_sold_count,
              url: d.url,
              currency: d.currency_code,
            },
          };
        }
        case "list_listings": {
          const state = args.state || "active";
          const d = await this._request(
            "GET",
            `/application/shops/${encodeURIComponent(shopId)}/listings/${state}?limit=${args.limit || 25}`,
          );
          return {
            success: true,
            listings: (d.results || []).map((l) => ({
              id: l.listing_id,
              title: l.title,
              price: l.price?.amount / (l.price?.divisor || 100),
              currency: l.price?.currency_code,
              quantity: l.quantity,
              views: l.views,
              state: l.state,
            })),
          };
        }
        case "get_listing": {
          const d = await this._request("GET", `/application/listings/${args.listingId}`);
          return {
            success: true,
            listing: {
              id: d.listing_id,
              title: d.title,
              description: d.description?.slice(0, 400),
              price: d.price?.amount / (d.price?.divisor || 100),
              currency: d.price?.currency_code,
              quantity: d.quantity,
              views: d.views,
              tags: d.tags,
              materials: d.materials,
            },
          };
        }
        case "update_listing": {
          if (!this.credentials?.accessToken)
            return {
              error: "OAuth Access Token required for write operations.",
            };
          const body = {};
          if (args.title) body.title = args.title;
          if (args.price) body.price = args.price;
          if (args.quantity) body.quantity = args.quantity;
          if (args.state) body.state = args.state;
          const d = await this._request("PUT", `/application/listings/${args.listingId}`, body);
          return {
            success: true,
            listing: { id: d.listing_id, title: d.title, state: d.state },
            message: `Listing ${args.listingId} updated.`,
          };
        }
        case "list_orders": {
          let q = `?limit=${args.limit || 20}`;
          if (args.status) q += `&was_paid=${args.status === "paid" ? "true" : "false"}`;
          const d = await this._request("GET", `/application/shops/${encodeURIComponent(shopId)}/receipts${q}`);
          return {
            success: true,
            orders: (d.results || []).map((r) => ({
              id: r.receipt_id,
              buyer: r.buyer_email,
              total: r.total_price?.amount / (r.total_price?.divisor || 100),
              currency: r.total_price?.currency_code,
              status: r.status,
              createdAt: new Date(r.create_timestamp * 1000).toISOString(),
              shipDate: r.expected_ship_date ? new Date(r.expected_ship_date * 1000).toISOString() : null,
            })),
          };
        }
        case "get_order": {
          const d = await this._request(
            "GET",
            `/application/shops/${encodeURIComponent(shopId)}/receipts/${args.receiptId}`,
          );
          return {
            success: true,
            order: {
              id: d.receipt_id,
              buyer: d.buyer_email,
              total: d.total_price?.amount / (d.total_price?.divisor || 100),
              currency: d.total_price?.currency_code,
              address: `${d.first_line || ""} ${d.city || ""} ${d.state || ""}`.trim(),
              transactions: (d.transactions || []).map((t) => ({
                title: t.title,
                quantity: t.quantity,
                price: t.price?.amount / (t.price?.divisor || 100),
              })),
            },
          };
        }
        case "list_reviews": {
          const d = await this._request(
            "GET",
            `/application/shops/${encodeURIComponent(shopId)}/reviews?limit=${args.limit || 10}`,
          );
          return {
            success: true,
            reviews: (d.results || []).map((r) => ({
              id: r.shop_review_id,
              rating: r.rating,
              review: r.review?.slice(0, 200),
              createdAt: new Date(r.create_timestamp * 1000).toISOString(),
            })),
          };
        }
        case "get_stats": {
          const listings = await this._request(
            "GET",
            `/application/shops/${encodeURIComponent(shopId)}/listings/active?limit=1`,
          );
          const shop = await this._request("GET", `/application/shops/${encodeURIComponent(shopId)}`);
          return {
            success: true,
            stats: {
              totalSales: shop.transaction_sold_count,
              activeListings: listings.count,
              currency: shop.currency_code,
            },
          };
        }
        default:
          return { error: `Unknown Etsy tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Etsy error: ${e.message}` };
    }
  }
}

module.exports = EtsyConnector;
