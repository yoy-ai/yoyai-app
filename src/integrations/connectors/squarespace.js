// ============================================
// YOYAI Squarespace Connector
// Premium website builder with commerce
// Auth: API Key (v1)
// API: https://developers.squarespace.com/commerce-apis/overview
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class SquarespaceConnector extends BaseConnector {
  constructor() {
    super("squarespace", {
      name: "Squarespace",
      category: "ecommerce",
      authType: "apikey",
      description: "Manage Squarespace store orders, products, inventory and customer data via the Commerce API.",
      requiredFields: [
        {
          key: "apiKey",
          label: "API Key",
          type: "password",
          placeholder: "your-api-key",
          help: "Squarespace Home Menu → Settings → Developer Tools → API Keys → Generate Key. Select Commerce and Inventory permissions.",
        },
      ],
      tools: [
        {
          name: "list_orders",
          description: "List recent commerce orders.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              fulfillmentStatus: {
                type: "string",
                enum: ["PENDING", "FULFILLED", "CANCELED"],
                description: "Filter by status",
              },
            },
            required: [],
          },
        },
        {
          name: "get_order",
          description: "Get an order by ID.",
          parameters: {
            type: "object",
            properties: { orderId: { type: "string" } },
            required: ["orderId"],
          },
        },
        {
          name: "fulfill_order",
          description: "Mark an order as fulfilled.",
          parameters: {
            type: "object",
            properties: {
              orderId: { type: "string" },
              trackingNumber: { type: "string" },
              trackingUrl: { type: "string" },
              carrier: { type: "string" },
            },
            required: ["orderId"],
          },
        },
        {
          name: "list_products",
          description: "List store products.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 20 } },
            required: [],
          },
        },
        {
          name: "get_product",
          description: "Get product details including variants.",
          parameters: {
            type: "object",
            properties: { productId: { type: "string" } },
            required: ["productId"],
          },
        },
        {
          name: "get_inventory",
          description: "Get inventory levels for a product variant.",
          parameters: {
            type: "object",
            properties: {
              variantIds: { type: "array", items: { type: "string" } },
            },
            required: ["variantIds"],
          },
        },
        {
          name: "adjust_inventory",
          description: "Adjust stock quantity for a variant.",
          parameters: {
            type: "object",
            properties: {
              variantId: { type: "string" },
              quantity: {
                type: "number",
                description: "Absolute quantity to set",
              },
            },
            required: ["variantId", "quantity"],
          },
        },
        {
          name: "list_transactions",
          description: "List payment transactions.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 20 } },
            required: [],
          },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "api.squarespace.com",
        port: 443,
        path: `/1.0${path}`,
        method,
        headers: {
          Authorization: `Bearer ${this.credentials?.apiKey || ""}`,
          "Content-Type": "application/json",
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
            if (res.statusCode === 401) return reject(new Error("Invalid Squarespace API key."));
            if (res.statusCode === 403)
              return reject(
                new Error("Squarespace API key lacks required permissions. Check Commerce and Inventory scopes."),
              );
            if (res.statusCode >= 400)
              return reject(
                new Error(json.message || json.errors?.[0]?.message || `Squarespace error ${res.statusCode}`),
              );
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Squarespace API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Squarespace API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiKey) return { success: false, message: "API Key is required." };
      const d = await this._request("GET", "/commerce/orders?modifiedAfter=2020-01-01T00:00:00Z&cursor=&pageSize=1");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return { success: true, message: "Squarespace connected successfully." };
    } catch (e) {
      return { success: false, message: `Squarespace: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Squarespace is not connected." };
    try {
      switch (toolName) {
        case "list_orders": {
          let q = `?pageSize=${args.limit || 20}`;
          if (args.fulfillmentStatus) q += `&fulfillmentStatus=${args.fulfillmentStatus}`;
          const d = await this._request("GET", `/commerce/orders${q}`);
          return {
            success: true,
            orders: (d.result || []).map((o) => ({
              id: o.id,
              orderNumber: o.orderNumber,
              fulfillmentStatus: o.fulfillmentStatus,
              paymentStatus: o.paymentStatus,
              total: o.grandTotal?.value,
              currency: o.grandTotal?.currency,
              createdOn: o.createdOn,
              email: o.customerEmail,
            })),
          };
        }
        case "get_order": {
          const d = await this._request("GET", `/commerce/orders/${args.orderId}`);
          return {
            success: true,
            order: {
              id: d.id,
              orderNumber: d.orderNumber,
              fulfillmentStatus: d.fulfillmentStatus,
              paymentStatus: d.paymentStatus,
              total: d.grandTotal?.value,
              currency: d.grandTotal?.currency,
              email: d.customerEmail,
              shippingAddress: d.shippingAddress,
              lineItems: (d.lineItems || []).map((l) => ({
                productName: l.productName,
                quantity: l.quantity,
                unitPrice: l.unitPricePaid?.value,
              })),
            },
          };
        }
        case "fulfill_order": {
          const shipments = [{ tracking: {} }];
          if (args.trackingNumber) shipments[0].tracking.number = args.trackingNumber;
          if (args.trackingUrl) shipments[0].tracking.url = args.trackingUrl;
          if (args.carrier) shipments[0].tracking.carrier = args.carrier;
          await this._request("POST", `/commerce/orders/${args.orderId}/fulfillments`, { shipments });
          return {
            success: true,
            message: `Order ${args.orderId} marked as fulfilled.`,
          };
        }
        case "list_products": {
          const d = await this._request("GET", `/commerce/products?pageSize=${args.limit || 20}`);
          return {
            success: true,
            products: (d.products || []).map((p) => ({
              id: p.id,
              name: p.name,
              type: p.type,
              isVisible: p.isVisible,
              variants: p.variants?.length,
            })),
          };
        }
        case "get_product": {
          const d = await this._request("GET", `/commerce/products/${args.productId}`);
          return {
            success: true,
            product: {
              id: d.id,
              name: d.name,
              type: d.type,
              description: d.description?.replace(/<[^>]+>/g, "").slice(0, 300),
              variants: (d.variants || []).map((v) => ({
                id: v.id,
                sku: v.sku,
                price: v.priceMoney?.value,
              })),
            },
          };
        }
        case "get_inventory": {
          const d = await this._request("POST", "/commerce/inventory", {
            variantIds: args.variantIds,
          });
          return {
            success: true,
            inventory: (d.inventory || []).map((i) => ({
              variantId: i.variantId,
              quantity: i.quantity,
              unlimited: i.unlimited,
            })),
          };
        }
        case "adjust_inventory": {
          await this._request("POST", "/commerce/inventory/adjustments", {
            adjustments: [{ variantId: args.variantId, quantity: args.quantity }],
          });
          return {
            success: true,
            message: `Inventory for variant ${args.variantId} set to ${args.quantity}.`,
          };
        }
        case "list_transactions": {
          const d = await this._request("GET", `/commerce/transactions?pageSize=${args.limit || 20}`);
          return {
            success: true,
            transactions: (d.documents || []).map((t) => ({
              id: t.id,
              total: t.total?.value,
              currency: t.total?.currency,
              createdOn: t.createdOn,
              provider: t.paymentProvider,
            })),
          };
        }
        default:
          return { error: `Unknown Squarespace tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Squarespace error: ${e.message}` };
    }
  }
}

module.exports = SquarespaceConnector;
