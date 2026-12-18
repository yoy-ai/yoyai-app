// ============================================
// YOYAI Shopify Connector
// Auth: Admin API access token + shop domain
// Tools: list_products, list_orders, get_order, list_customers, create_product
// ============================================

const BaseConnector = require("../base-connector");

class ShopifyConnector extends BaseConnector {
  constructor() {
    super("shopify", {
      name: "Shopify",
      category: "ecommerce",
      authType: "token",
      description: "Manage products, orders, and customers in your Shopify store.",
      requiredFields: [
        {
          key: "shopDomain",
          label: "Shop Domain",
          type: "text",
          placeholder: "mystore.myshopify.com",
          help: "Your Shopify store domain (e.g., mystore.myshopify.com)",
        },
        {
          key: "accessToken",
          label: "Admin API Access Token",
          type: "password",
          placeholder: "shpat_xxx",
          help: "Shopify Admin API → Settings → Apps → Develop apps → Create app → Configure Admin API scopes → Reveal access token",
        },
      ],
      tools: [
        {
          name: "list_products",
          description: "List products in your Shopify store.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of products to return (max 250)", default: 50 },
            },
            required: [],
          },
        },
        {
          name: "list_orders",
          description: "List recent orders from your Shopify store.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of orders to return (max 250)", default: 50 },
              status: { type: "string", description: "Filter by status: any, open, closed, cancelled", default: "any" },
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
              order_id: { type: "string", description: "Order ID (e.g., 1234)" },
            },
            required: ["order_id"],
          },
        },
        {
          name: "list_customers",
          description: "List customers in your Shopify store.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of customers to return (max 250)", default: 50 },
            },
            required: [],
          },
        },
        {
          name: "create_product",
          description: "Create a new product in your Shopify store.",
          parameters: {
            type: "object",
            properties: {
              title: { type: "string", description: "Product title" },
              body_html: { type: "string", description: "Product description (HTML)", default: "" },
              vendor: { type: "string", description: "Product vendor", default: "" },
              product_type: { type: "string", description: "Product type", default: "" },
              variants: { type: "array", description: "Product variants with price, sku, inventory", default: [] },
            },
            required: ["title"],
          },
        },
      ],
    });
  }

  _apiRequest(method, endpoint, data = null) {
    const apiVersion = "2024-01";

    const options = {
      hostname: this.credentials.shopDomain,
      path: `/admin/api/${apiVersion}/${endpoint}`,
      method: method,
      headers: {
        "X-Shopify-Access-Token": this.credentials.accessToken,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
    };

    return this._requestJson(options, {
      payload: data ? JSON.stringify(data) : "",
      invalidMsg: "Invalid Shopify API response",
      timeoutMsg: "Shopify API timeout",
      errorOf: BaseConnector.errorOfEnvelope("errors", "error.message", "message"),
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.shopDomain || !this.credentials?.accessToken) {
        return { success: false, message: "Shopify shop domain and access token are required." };
      }
      const result = await this._apiRequest("GET", "shop.json");
      return { success: true, message: `Connected to ${result.shop.name}!` };
    } catch (e) {
      return { success: false, message: `Shopify connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.shopDomain || !this.credentials?.accessToken) {
      return { error: "Shopify is not configured. Please add your shop domain and access token." };
    }

    try {
      switch (toolName) {
        case "list_products":
          return await this._listProducts(args.limit || 50);
        case "list_orders":
          return await this._listOrders(args.limit || 50, args.status || "any");
        case "get_order":
          return await this._getOrder(args.order_id);
        case "list_customers":
          return await this._listCustomers(args.limit || 50);
        case "create_product":
          return await this._createProduct(args);
        default:
          return { error: `Unknown Shopify tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Shopify error: ${e.message}` };
    }
  }

  async _listProducts(limit) {
    const data = await this._apiRequest("GET", `products.json?limit=${Math.min(limit, 250)}`);
    const products = data.products.map((p) => ({
      id: p.id,
      title: p.title,
      product_type: p.product_type,
      vendor: p.vendor,
      status: p.status,
      variants_count: p.variants?.length || 0,
      created_at: p.created_at,
    }));
    return { success: true, products, total: products.length };
  }

  async _listOrders(limit, status) {
    const statusFilter = status !== "any" ? `status=${status}&` : "";
    const data = await this._apiRequest("GET", `orders.json?${statusFilter}limit=${Math.min(limit, 250)}`);
    const orders = data.orders.map((o) => ({
      id: o.id,
      order_number: o.order_number,
      email: o.email,
      total_price: o.total_price,
      currency: o.currency,
      status: o.fulfillment_status || "unfulfilled",
      created_at: o.created_at,
    }));
    return { success: true, orders, total: orders.length };
  }

  async _getOrder(orderId) {
    const data = await this._apiRequest("GET", `orders/${orderId}.json`);
    const o = data.order;
    return {
      success: true,
      order: {
        id: o.id,
        order_number: o.order_number,
        email: o.email,
        total_price: o.total_price,
        currency: o.currency,
        status: o.fulfillment_status,
        created_at: o.created_at,
        line_items: o.line_items.map((li) => ({
          title: li.title,
          quantity: li.quantity,
          price: li.price,
        })),
      },
    };
  }

  async _listCustomers(limit) {
    const data = await this._apiRequest("GET", `customers.json?limit=${Math.min(limit, 250)}`);
    const customers = data.customers.map((c) => ({
      id: c.id,
      email: c.email,
      first_name: c.first_name,
      last_name: c.last_name,
      orders_count: c.orders_count,
      total_spent: c.total_spent,
      created_at: c.created_at,
    }));
    return { success: true, customers, total: customers.length };
  }

  async _createProduct(args) {
    const productData = {
      product: {
        title: args.title,
        body_html: args.body_html || "",
        vendor: args.vendor || "",
        product_type: args.product_type || "",
      },
    };
    if (args.variants && args.variants.length > 0) {
      productData.product.variants = args.variants;
    }
    const data = await this._apiRequest("POST", "products.json", productData);
    const p = data.product;
    return {
      success: true,
      product: { id: p.id, title: p.title, status: p.status },
      message: `Product "${args.title}" created.`,
    };
  }
}

module.exports = ShopifyConnector;
