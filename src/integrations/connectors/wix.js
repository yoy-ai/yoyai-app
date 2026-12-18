// ============================================
// YOYAI Wix Connector
// Website, blog, contacts, orders, bookings
// Auth: API Key + Site ID
// API: https://dev.wix.com/api/rest
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class WixConnector extends BaseConnector {
  constructor() {
    super("wix", {
      name: "Wix",
      category: "cms",
      authType: "apikey",
      description: "Manage your Wix site — blog posts, contacts, orders, bookings and site info.",
      requiredFields: [
        {
          key: "apiKey",
          label: "API Key",
          type: "password",
          placeholder: "IST.eyJraWQi...",
          help: "Wix Dashboard → Settings → Advanced → API Keys → Generate API Key. Select the APIs you need.",
        },
        {
          key: "siteId",
          label: "Site ID",
          type: "text",
          placeholder: "3xxxxx-xxxx-...",
          help: "Wix Dashboard → Settings → Advanced → API Keys → Site ID (UUID shown next to each site).",
        },
        {
          key: "accountId",
          label: "Account ID (optional)",
          type: "text",
          placeholder: "a1b2c3...",
          help: "Your Wix account ID. Found at manage.wix.com → profile. Required for some endpoints.",
        },
      ],
      tools: [
        {
          name: "get_site_info",
          description: "Get site properties — name, domain, description.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_blog_posts",
          description: "List published blog posts.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              sort: {
                type: "string",
                enum: ["publishedDate_desc", "publishedDate_asc"],
                default: "publishedDate_desc",
              },
            },
            required: [],
          },
        },
        {
          name: "get_blog_post",
          description: "Get a specific blog post by ID.",
          parameters: {
            type: "object",
            properties: { postId: { type: "string" } },
            required: ["postId"],
          },
        },
        {
          name: "list_contacts",
          description: "List CRM contacts.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 50 } },
            required: [],
          },
        },
        {
          name: "create_contact",
          description: "Create a new CRM contact.",
          parameters: {
            type: "object",
            properties: {
              firstName: { type: "string" },
              lastName: { type: "string" },
              email: { type: "string" },
              phone: { type: "string" },
            },
            required: ["email"],
          },
        },
        {
          name: "list_orders",
          description: "List ecommerce orders.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 20 } },
            required: [],
          },
        },
        {
          name: "list_bookings",
          description: "List service bookings.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 20 } },
            required: [],
          },
        },
        {
          name: "query_cms",
          description: "Query a Wix CMS collection.",
          parameters: {
            type: "object",
            properties: {
              collectionId: { type: "string" },
              limit: { type: "number", default: 20 },
              filter: {
                type: "object",
                description: 'Field filter e.g. {status: "active"}',
              },
            },
            required: ["collectionId"],
          },
        },
      ],
    });
  }

  _request(method, hostname, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname,
        port: 443,
        path,
        method,
        headers: {
          Authorization: this.credentials?.apiKey || "",
          "wix-site-id": this.credentials?.siteId || "",
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": "YOY-AI/1.0",
        },
      };
      if (this.credentials?.accountId) opts.headers["wix-account-id"] = this.credentials.accountId;
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            if (res.statusCode === 204) return resolve({});
            const json = JSON.parse(data);
            if (res.statusCode === 401) return reject(new Error("Invalid Wix API key."));
            if (res.statusCode === 403) return reject(new Error("Wix: Insufficient permissions for this endpoint."));
            if (res.statusCode >= 400)
              return reject(
                new Error(json.message || json.details?.applicationError?.description || `Wix error ${res.statusCode}`),
              );
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Wix API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Wix API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  _api(method, path, body = null) {
    return this._request(method, "www.wixapis.com", path, body);
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiKey) return { success: false, message: "API Key is required." };
      if (!this.credentials?.siteId) return { success: false, message: "Site ID is required." };
      const d = await this._api("GET", "/site-properties/v4/properties");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Wix connected: "${d.properties?.site?.displayName || "unnamed site"}"`,
      };
    } catch (e) {
      return { success: false, message: `Wix: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Wix is not connected." };
    try {
      switch (toolName) {
        case "get_site_info": {
          const d = await this._api("GET", "/site-properties/v4/properties");
          const s = d.properties?.site;
          return {
            success: true,
            site: {
              name: s?.displayName,
              description: s?.description,
              language: s?.locale?.languageCode,
              country: s?.locale?.country,
            },
          };
        }
        case "list_blog_posts": {
          const body = {
            paging: { limit: args.limit || 20 },
            sort: [
              {
                fieldName: "publishedDate",
                order: args.sort?.includes("asc") ? "ASC" : "DESC",
              },
            ],
          };
          const d = await this._api("POST", "/blog/v3/posts/query", body);
          return {
            success: true,
            posts: (d.posts || []).map((p) => ({
              id: p.id,
              title: p.title,
              slug: p.slug,
              status: p.status,
              publishedDate: p.publishedDate,
              excerpt: p.excerpt?.slice(0, 150),
            })),
          };
        }
        case "get_blog_post": {
          const d = await this._api("GET", `/blog/v3/posts/${args.postId}`);
          const p = d.post;
          return {
            success: true,
            post: {
              id: p.id,
              title: p.title,
              slug: p.slug,
              status: p.status,
              publishedDate: p.publishedDate,
              content: p.richContent?.nodes ? "[Rich content]" : p.excerpt,
              tags: p.tagIds,
            },
          };
        }
        case "list_contacts": {
          const body = { paging: { limit: args.limit || 50 } };
          const d = await this._api("POST", "/contacts/v4/contacts/query", body);
          return {
            success: true,
            contacts: (d.contacts || []).map((c) => ({
              id: c.id,
              name: c.info?.name ? `${c.info.name.first || ""} ${c.info.name.last || ""}`.trim() : "",
              emails: c.info?.emails?.items?.map((e) => e.email),
              phones: c.info?.phones?.items?.map((p) => p.phone),
            })),
          };
        }
        case "create_contact": {
          const body = {
            info: {
              name: { first: args.firstName || "", last: args.lastName || "" },
              emails: { items: [{ email: args.email, primary: true }] },
              phones: args.phone ? { items: [{ phone: args.phone }] } : undefined,
            },
          };
          const d = await this._api("POST", "/contacts/v4/contacts", body);
          return {
            success: true,
            contactId: d.contact?.id,
            message: `Contact ${args.email} created.`,
          };
        }
        case "list_orders": {
          const body = { query: { paging: { limit: args.limit || 20 } } };
          const d = await this._api("POST", "/ecom/v1/orders/search", body);
          return {
            success: true,
            orders: (d.orders || []).map((o) => ({
              id: o.id,
              status: o.status,
              total: o.priceSummary?.total?.formattedConvertedAmount,
              currency: o.currency,
              buyerEmail: o.buyerInfo?.email,
              created: o._createdDate,
            })),
          };
        }
        case "list_bookings": {
          const body = { query: { paging: { limit: args.limit || 20 } } };
          const d = await this._api("POST", "/bookings/v2/bookings/query", body);
          return {
            success: true,
            bookings: (d.bookings || []).map((b) => ({
              id: b.bookingId,
              status: b.status,
              service: b.bookedEntity?.title,
              contactId: b.contactDetails?.contactId,
              start: b.startDate,
              end: b.endDate,
            })),
          };
        }
        case "query_cms": {
          const body = {
            dataCollectionId: args.collectionId,
            query: {
              paging: { limit: args.limit || 20 },
              filter: args.filter ? JSON.stringify(args.filter) : undefined,
            },
          };
          const d = await this._api("POST", "/wix-data/v2/items/query", body);
          return {
            success: true,
            collection: args.collectionId,
            items: (d.dataItems || []).map((i) => ({ id: i.id, data: i.data })),
          };
        }
        default:
          return { error: `Unknown Wix tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Wix error: ${e.message}` };
    }
  }
}

module.exports = WixConnector;
