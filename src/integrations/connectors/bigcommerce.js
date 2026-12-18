// ============================================
// YOYAI BigCommerce Connector
// Enterprise-grade e-commerce platform
// Auth: API Key (X-Auth-Token) + Store Hash
// API: https://developer.bigcommerce.com/api-docs
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class BigCommerceConnector extends BaseConnector {
  constructor() {
    super("bigcommerce", {
      name: "BigCommerce",
      category: "ecommerce",
      authType: "apikey",
      description: "Manage orders, products and customers on your BigCommerce store via REST API.",
      requiredFields: [
        {
          key: "accessToken",
          label: "API Access Token",
          type: "password",
          placeholder: "your-api-token",
          help: "BigCommerce Admin → Advanced Settings → API Accounts → Create API Account → copy Access Token",
        },
        {
          key: "storeHash",
          label: "Store Hash",
          type: "text",
          placeholder: "abc123xyz",
          help: "Your BigCommerce store hash is in the URL: store.mybigcommerce.com/manage/ or your-store-url has hash in API path",
        },
      ],
      tools: [
        {
          name: "get_store",
          description: "Get store info (name, URL, currency).",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_orders",
          description: "List recent orders.",
          parameters: {
            type: "object",
            properties: {
              status: {
                type: "string",
                description: "e.g. Awaiting Payment, Shipped, Completed, Cancelled",
                default: "Awaiting Fulfillment",
              },
              limit: { type: "number", default: 20 },
            },
            required: [],
          },
        },
        {
          name: "get_order",
          description: "Get details of an order.",
          parameters: {
            type: "object",
            properties: { orderId: { type: "number" } },
            required: ["orderId"],
          },
        },
        {
          name: "list_products",
          description: "List products in the store.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              keyword: { type: "string" },
            },
            required: [],
          },
        },
        {
          name: "get_product",
          description: "Get product details.",
          parameters: {
            type: "object",
            properties: { productId: { type: "number" } },
            required: ["productId"],
          },
        },
        {
          name: "update_product",
          description: "Update a product (price, stock, name).",
          parameters: {
            type: "object",
            properties: {
              productId: { type: "number" },
              name: { type: "string" },
              price: { type: "number" },
              salePrice: { type: "number" },
              inventoryLevel: { type: "number" },
              isVisible: { type: "boolean" },
            },
            required: ["productId"],
          },
        },
        {
          name: "list_customers",
          description: "List customers.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              keyword: { type: "string" },
            },
            required: [],
          },
        },
        {
          name: "get_customer",
          description: "Get a customer by ID.",
          parameters: {
            type: "object",
            properties: { customerId: { type: "number" } },
            required: ["customerId"],
          },
        },
        {
          name: "list_categories",
          description: "List product categories.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "get_inventory",
          description: "Get inventory levels for a product.",
          parameters: {
            type: "object",
            properties: { productId: { type: "number" } },
            required: ["productId"],
          },
        },
      ],
    });
  }

  _request(method, apiVersion, path, body = null) {
    return new Promise((resolve, reject) => {
      const hash = this.credentials?.storeHash;
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "api.bigcommerce.com",
        port: 443,
        path: `/stores/${hash}/${apiVersion}${path}`,
        method,
        headers: {
          "X-Auth-Token": this.credentials?.accessToken || "",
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
            if (res.statusCode === 401 || res.statusCode === 403)
              return reject(new Error("Invalid BigCommerce API token."));
            if (res.statusCode === 404) return reject(new Error(`BigCommerce resource not found: ${path}`));
            if (res.statusCode >= 400) {
              const msg = json.title || json.errors?.[0] || `BigCommerce error ${res.statusCode}`;
              return reject(new Error(msg));
            }
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid BigCommerce API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("BigCommerce API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessToken) return { success: false, message: "API Access Token is required." };
      if (!this.credentials?.storeHash) return { success: false, message: "Store Hash is required." };
      const d = await this._request("GET", "v2", "/store");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `BigCommerce connected to "${d.name}" (${d.domain})`,
      };
    } catch (e) {
      return { success: false, message: `BigCommerce: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "BigCommerce is not connected." };
    try {
      switch (toolName) {
        case "get_store": {
          const d = await this._request("GET", "v2", "/store");
          return {
            success: true,
            store: {
              name: d.name,
              domain: d.domain,
              currency: d.currency,
              logo: d.logo?.url,
              plan: d.plan_name,
              timezone: d.timezone?.name,
            },
          };
        }
        case "list_orders": {
          const q = args.status
            ? `?status_id=${encodeURIComponent(args.status)}&limit=${args.limit || 20}`
            : `?limit=${args.limit || 20}`;
          const d = await this._request("GET", "v2", `/orders${q}`);
          return {
            success: true,
            orders: (Array.isArray(d) ? d : []).map((o) => ({
              id: o.id,
              status: o.status,
              customer: `${o.billing_address?.first_name || ""} ${o.billing_address?.last_name || ""}`.trim(),
              total: o.total_inc_tax,
              currency: o.currency_code,
              items: o.items_total,
              date: o.date_created,
            })),
          };
        }
        case "get_order": {
          const d = await this._request("GET", "v2", `/orders/${args.orderId}`);
          const products = await this._request("GET", "v2", `/orders/${args.orderId}/products`);
          return {
            success: true,
            order: {
              id: d.id,
              status: d.status,
              total: d.total_inc_tax,
              customer: `${d.billing_address?.first_name || ""} ${d.billing_address?.last_name || ""}`.trim(),
              email: d.billing_address?.email,
              items: (Array.isArray(products) ? products : []).map((p) => ({
                name: p.name,
                sku: p.sku,
                quantity: p.quantity,
                price: p.price_inc_tax,
              })),
            },
          };
        }
        case "list_products": {
          let q = `?limit=${args.limit || 20}`;
          if (args.keyword) q += `&keyword=${encodeURIComponent(args.keyword)}`;
          const d = await this._request("GET", "v3", `/catalog/products${q}`);
          return {
            success: true,
            products: (d.data || []).map((p) => ({
              id: p.id,
              name: p.name,
              sku: p.sku,
              price: p.price,
              salePrice: p.sale_price,
              inventory: p.inventory_level,
              visible: p.is_visible,
              type: p.type,
            })),
          };
        }
        case "get_product": {
          const d = await this._request("GET", "v3", `/catalog/products/${args.productId}?include=images,variants`);
          return {
            success: true,
            product: {
              id: d.data?.id,
              name: d.data?.name,
              sku: d.data?.sku,
              price: d.data?.price,
              inventory: d.data?.inventory_level,
              description: d.data?.description?.replace(/<[^>]+>/g, "").slice(0, 300),
              variants: (d.data?.variants || []).map((v) => ({
                id: v.id,
                sku: v.sku,
                price: v.price,
                inventory: v.inventory_level,
              })),
            },
          };
        }
        case "update_product": {
          const body = {};
          if (args.name !== undefined) body.name = args.name;
          if (args.price !== undefined) body.price = args.price;
          if (args.salePrice !== undefined) body.sale_price = args.salePrice;
          if (args.inventoryLevel !== undefined) body.inventory_level = args.inventoryLevel;
          if (args.isVisible !== undefined) body.is_visible = args.isVisible;
          const d = await this._request("PUT", "v3", `/catalog/products/${args.productId}`, body);
          return {
            success: true,
            product: {
              id: d.data?.id,
              name: d.data?.name,
              price: d.data?.price,
            },
            message: `Product ${args.productId} updated.`,
          };
        }
        case "list_customers": {
          let q = `?limit=${args.limit || 20}`;
          if (args.keyword) q += `&keyword=${encodeURIComponent(args.keyword)}`;
          const d = await this._request("GET", "v3", `/customers${q}`);
          return {
            success: true,
            customers: (d.data || []).map((c) => ({
              id: c.id,
              name: `${c.first_name} ${c.last_name}`,
              email: c.email,
              ordersCount: c.orders_count,
              totalSpent: c.total_spent,
            })),
          };
        }
        case "get_customer": {
          const d = await this._request("GET", "v3", `/customers?id:in=${args.customerId}`);
          const c = d.data?.[0];
          if (!c) return { error: `Customer ${args.customerId} not found.` };
          return {
            success: true,
            customer: {
              id: c.id,
              name: `${c.first_name} ${c.last_name}`,
              email: c.email,
              phone: c.phone,
              ordersCount: c.orders_count,
              totalSpent: c.total_spent,
            },
          };
        }
        case "list_categories": {
          const d = await this._request("GET", "v3", "/catalog/categories?limit=100");
          return {
            success: true,
            categories: (d.data || []).map((c) => ({
              id: c.id,
              name: c.name,
              parentId: c.parent_id,
              url: c.url?.path,
            })),
          };
        }
        case "get_inventory": {
          const d = await this._request("GET", "v3", `/catalog/products/${args.productId}/variants`);
          return {
            success: true,
            inventory: {
              productId: args.productId,
              variants: (d.data || []).map((v) => ({
                id: v.id,
                sku: v.sku,
                inventory: v.inventory_level,
                lowStock: v.inventory_warning_level,
              })),
            },
          };
        }
        default:
          return { error: `Unknown BigCommerce tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `BigCommerce error: ${e.message}` };
    }
  }
}

module.exports = BigCommerceConnector;
