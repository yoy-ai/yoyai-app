// ============================================
// YOYAI WooCommerce Connector
// Auth: Consumer key + consumer secret (query params)
// Tools: list_products, list_orders, get_order, create_product, list_customers
// ============================================

const BaseConnector = require("../base-connector");

class WooCommerceConnector extends BaseConnector {
  constructor() {
    super("woocommerce", {
      name: "WooCommerce",
      category: "ecommerce",
      authType: "apikey",
      description: "Manage products, orders, and customers in WooCommerce stores.",
      requiredFields: [
        {
          key: "storeUrl",
          label: "Store URL",
          type: "text",
          placeholder: "https://store.com",
          help: "Your WooCommerce store URL",
        },
        {
          key: "consumerKey",
          label: "Consumer Key",
          type: "text",
          placeholder: "ck_xxx...",
          help: "WooCommerce → Settings → Advanced → REST API → Add Key",
        },
        {
          key: "consumerSecret",
          label: "Consumer Secret",
          type: "password",
          placeholder: "cs_xxx...",
          help: "WooCommerce REST API Consumer Secret",
        },
      ],
      tools: [
        {
          name: "list_products",
          description: "List products in the WooCommerce store.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of products to return", default: 10 },
            },
            required: [],
          },
        },
        {
          name: "list_orders",
          description: "List orders in the WooCommerce store.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of orders to return", default: 10 },
            },
            required: [],
          },
        },
        {
          name: "get_order",
          description: "Get details of a specific order by ID.",
          parameters: {
            type: "object",
            properties: {
              order_id: { type: "number", description: "Order ID to retrieve" },
            },
            required: ["order_id"],
          },
        },
        {
          name: "create_product",
          description: "Create a new product in the store.",
          parameters: {
            type: "object",
            properties: {
              name: { type: "string", description: "Product name" },
              description: { type: "string", description: "Product description" },
              regular_price: { type: "string", description: "Regular price" },
              stock_quantity: { type: "number", description: "Stock quantity", default: 0 },
            },
            required: ["name", "regular_price"],
          },
        },
        {
          name: "list_customers",
          description: "List customers in the WooCommerce store.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of customers to return", default: 10 },
            },
            required: [],
          },
        },
      ],
    });
  }

  _apiRequest(method, endpoint, data = null) {
    const storeUrl = this.credentials.storeUrl.replace(/\/$/, "");
    const consumerKey = this.credentials.consumerKey;
    const consumerSecret = this.credentials.consumerSecret;
    const queryParams = `consumer_key=${consumerKey}&consumer_secret=${consumerSecret}`;
    const fullPath =
      `/wp-json/wc/v3/${endpoint}`.replace("//", "/") + (endpoint.includes("?") ? "&" : "?") + queryParams;

    const options = {
      hostname: new URL(storeUrl).hostname,
      path: fullPath,
      method,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
    };

    return this._requestJson(options, {
      payload: data ? JSON.stringify(data) : "",
      invalidMsg: "Invalid WooCommerce response",
      timeoutMsg: "WooCommerce API timeout",
      errorOf: BaseConnector.errorOfEnvelope("message", "error.message", "code"),
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.storeUrl || !this.credentials?.consumerKey || !this.credentials?.consumerSecret) {
        return { success: false, message: "Store URL, Consumer Key, and Consumer Secret are required." };
      }
      const result = await this._apiRequest("GET", "system_status");
      return { success: true, message: `Connected! Store: ${result.environment?.site_title || "WooCommerce"}` };
    } catch (e) {
      return { success: false, message: `WooCommerce connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.storeUrl || !this.credentials?.consumerKey || !this.credentials?.consumerSecret) {
      return { error: "WooCommerce is not configured. Please add your store credentials." };
    }

    try {
      switch (toolName) {
        case "list_products":
          return await this._listProducts(args.limit || 10);
        case "list_orders":
          return await this._listOrders(args.limit || 10);
        case "get_order":
          return await this._getOrder(args.order_id);
        case "create_product":
          return await this._createProduct(args);
        case "list_customers":
          return await this._listCustomers(args.limit || 10);
        default:
          return { error: `Unknown WooCommerce tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `WooCommerce error: ${e.message}` };
    }
  }

  async _listProducts(limit) {
    const data = await this._apiRequest("GET", `products?per_page=${Math.min(limit, 100)}`);
    const products = data.map((p) => ({
      id: p.id,
      name: p.name,
      price: p.price,
      stock: p.stock_quantity,
      status: p.status,
      created: p.date_created,
    }));
    return { success: true, products, total: products.length };
  }

  async _listOrders(limit) {
    const data = await this._apiRequest("GET", `orders?per_page=${Math.min(limit, 100)}`);
    const orders = data.map((o) => ({
      id: o.id,
      number: o.number,
      status: o.status,
      total: o.total,
      customer: o.billing?.email,
      date: o.date_created,
    }));
    return { success: true, orders, total: orders.length };
  }

  async _getOrder(orderId) {
    const data = await this._apiRequest("GET", `orders/${orderId}`);
    return {
      success: true,
      order: {
        id: data.id,
        number: data.number,
        status: data.status,
        total: data.total,
        customer: data.billing,
        line_items: data.line_items,
        date: data.date_created,
      },
    };
  }

  async _createProduct(args) {
    const data = {
      name: args.name,
      description: args.description || "",
      regular_price: args.regular_price,
      stock_quantity: args.stock_quantity || 0,
      manage_stock: true,
      status: "publish",
    };
    const result = await this._apiRequest("POST", "products", data);
    return { success: true, product_id: result.id, message: `Product "${args.name}" created.` };
  }

  async _listCustomers(limit) {
    const data = await this._apiRequest("GET", `customers?per_page=${Math.min(limit, 100)}`);
    const customers = data.map((c) => ({
      id: c.id,
      email: c.email,
      first_name: c.first_name,
      last_name: c.last_name,
      orders_count: c.orders_count,
      date_registered: c.date_created,
    }));
    return { success: true, customers, total: customers.length };
  }
}

module.exports = WooCommerceConnector;
