// ============================================
// YOYAI Square Connector
// Payments, POS & business platform
// Auth: Access Token
// API: https://developer.squareup.com/reference/square
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class SquareConnector extends BaseConnector {
  constructor() {
    super("square", {
      name: "Square",
      category: "ecommerce",
      authType: "apikey",
      description: "Manage payments, orders, customers, inventory and catalogue via the Square REST API.",
      requiredFields: [
        {
          key: "accessToken",
          label: "Access Token",
          type: "password",
          placeholder: "EAAAl...",
          help: "developer.squareup.com → Applications → Your App → Credentials → Production Access Token (or Sandbox token for testing)",
        },
        {
          key: "sandbox",
          label: "Sandbox Mode",
          type: "text",
          placeholder: "false",
          help: 'Set to "true" to use the sandbox environment for testing. Set to "false" for production.',
        },
      ],
      tools: [
        {
          name: "list_locations",
          description: "List business locations.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_payments",
          description: "List recent payments.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              locationId: { type: "string" },
            },
            required: [],
          },
        },
        {
          name: "get_payment",
          description: "Get details of a payment.",
          parameters: {
            type: "object",
            properties: { paymentId: { type: "string" } },
            required: ["paymentId"],
          },
        },
        {
          name: "list_orders",
          description: "Search recent orders.",
          parameters: {
            type: "object",
            properties: {
              locationId: { type: "string" },
              limit: { type: "number", default: 20 },
            },
            required: ["locationId"],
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
          name: "create_customer",
          description: "Create a new customer.",
          parameters: {
            type: "object",
            properties: {
              givenName: { type: "string" },
              familyName: { type: "string" },
              emailAddress: { type: "string" },
              phoneNumber: { type: "string" },
            },
            required: ["emailAddress"],
          },
        },
        {
          name: "list_catalog",
          description: "List products/items in the catalogue.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 20 } },
            required: [],
          },
        },
        {
          name: "get_inventory",
          description: "Get inventory counts for a catalog item.",
          parameters: {
            type: "object",
            properties: { catalogObjectId: { type: "string" } },
            required: ["catalogObjectId"],
          },
        },
      ],
    });
  }

  _host() {
    return this.credentials?.sandbox === "true" ? "connect.squareupsandbox.com" : "connect.squareup.com";
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: this._host(),
        port: 443,
        path: `/v2${path}`,
        method,
        headers: {
          Authorization: `Bearer ${this.credentials?.accessToken || ""}`,
          "Square-Version": "2024-02-22",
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
            if (res.statusCode === 401) return reject(new Error("Invalid Square access token."));
            if (res.statusCode >= 400)
              return reject(new Error(json.errors?.[0]?.detail || `Square error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Square API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Square API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessToken) return { success: false, message: "Access Token is required." };
      const d = await this._request("GET", "/locations");
      const count = d.locations?.length || 0;
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Square connected. ${count} location(s) found.`,
      };
    } catch (e) {
      return { success: false, message: `Square: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Square is not connected." };
    try {
      switch (toolName) {
        case "list_locations": {
          const d = await this._request("GET", "/locations");
          return {
            success: true,
            locations: (d.locations || []).map((l) => ({
              id: l.id,
              name: l.name,
              address: l.address?.address_line_1,
              currency: l.currency,
              status: l.status,
            })),
          };
        }
        case "list_payments": {
          let q = `?limit=${args.limit || 20}&sort_order=DESC`;
          if (args.locationId) q += `&location_id=${args.locationId}`;
          const d = await this._request("GET", `/payments${q}`);
          return {
            success: true,
            payments: (d.payments || []).map((p) => ({
              id: p.id,
              status: p.status,
              amount: p.amount_money?.amount,
              currency: p.amount_money?.currency,
              createdAt: p.created_at,
              sourceType: p.source_type,
            })),
          };
        }
        case "get_payment": {
          const d = await this._request("GET", `/payments/${args.paymentId}`);
          const p = d.payment;
          return {
            success: true,
            payment: {
              id: p.id,
              status: p.status,
              amount: p.amount_money?.amount,
              currency: p.amount_money?.currency,
              createdAt: p.created_at,
              tip: p.tip_money?.amount,
              cardBrand: p.card_details?.card?.card_brand,
              last4: p.card_details?.card?.last_4,
            },
          };
        }
        case "list_orders": {
          const body = {
            location_ids: [args.locationId],
            limit: args.limit || 20,
            sort: { sort_field: "CREATED_AT", sort_order: "DESC" },
          };
          const d = await this._request("POST", "/orders/search", body);
          return {
            success: true,
            orders: (d.orders || []).map((o) => ({
              id: o.id,
              state: o.state,
              total: o.total_money?.amount,
              currency: o.total_money?.currency,
              createdAt: o.created_at,
              itemCount: o.line_items?.length,
            })),
          };
        }
        case "list_customers": {
          const d = await this._request("GET", `/customers?limit=${args.limit || 20}&sort_order=DESC`);
          return {
            success: true,
            customers: (d.customers || []).map((c) => ({
              id: c.id,
              name: `${c.given_name || ""} ${c.family_name || ""}`.trim(),
              email: c.email_address,
              phone: c.phone_number,
              createdAt: c.created_at,
            })),
          };
        }
        case "get_customer": {
          const d = await this._request("GET", `/customers/${args.customerId}`);
          const c = d.customer;
          return {
            success: true,
            customer: {
              id: c.id,
              name: `${c.given_name || ""} ${c.family_name || ""}`.trim(),
              email: c.email_address,
              phone: c.phone_number,
              address: c.address,
              createdAt: c.created_at,
            },
          };
        }
        case "create_customer": {
          const body = { email_address: args.emailAddress };
          if (args.givenName) body.given_name = args.givenName;
          if (args.familyName) body.family_name = args.familyName;
          if (args.phoneNumber) body.phone_number = args.phoneNumber;
          const d = await this._request("POST", "/customers", body);
          return {
            success: true,
            customer: { id: d.customer?.id, email: d.customer?.email_address },
          };
        }
        case "list_catalog": {
          const d = await this._request("GET", `/catalog/list?limit=${args.limit || 20}&types=ITEM`);
          return {
            success: true,
            items: (d.objects || []).map((o) => ({
              id: o.id,
              name: o.item_data?.name,
              description: o.item_data?.description,
              variations: o.item_data?.variations?.length,
            })),
          };
        }
        case "get_inventory": {
          const d = await this._request("POST", "/inventory/counts/batch-retrieve", {
            catalog_object_ids: [args.catalogObjectId],
          });
          return {
            success: true,
            inventory: (d.counts || []).map((c) => ({
              objectId: c.catalog_object_id,
              quantity: c.quantity,
              state: c.state,
              locationId: c.location_id,
            })),
          };
        }
        default:
          return { error: `Unknown Square tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Square error: ${e.message}` };
    }
  }
}

module.exports = SquareConnector;
