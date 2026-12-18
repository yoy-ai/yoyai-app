// ============================================
// YOYAI Webflow Connector
// The #1 no-code website builder with CMS
// Auth: API Token (site-scoped or workspace)
// API: https://developers.webflow.com/data/reference/rest-introduction
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

const _siteIdParams = () => ({
  type: "object",
  properties: { siteId: { type: "string" } },
  required: ["siteId"],
});

class WebflowConnector extends BaseConnector {
  constructor() {
    super("webflow", {
      name: "Webflow",
      category: "content",
      authType: "apikey",
      description: "Manage CMS collections, items and publish your Webflow site via the Webflow Data API.",
      requiredFields: [
        {
          key: "accessToken",
          label: "API Token",
          type: "password",
          placeholder: "your-api-token",
          help: "Webflow Dashboard → Workspace Settings → Integrations → API Access → Generate API Token (or Site Settings → Integrations → API Access)",
        },
      ],
      tools: [
        {
          name: "list_sites",
          description: "List all Webflow sites in your workspace.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "get_site",
          description: "Get details of a site.",
          parameters: _siteIdParams(),
        },
        {
          name: "publish_site",
          description: "Publish a Webflow site to all domains.",
          parameters: _siteIdParams(),
        },
        {
          name: "list_collections",
          description: "List CMS collections in a site.",
          parameters: _siteIdParams(),
        },
        {
          name: "list_items",
          description: "List items in a CMS collection.",
          parameters: {
            type: "object",
            properties: {
              collectionId: { type: "string" },
              limit: { type: "number", default: 20 },
            },
            required: ["collectionId"],
          },
        },
        {
          name: "get_item",
          description: "Get a CMS collection item.",
          parameters: {
            type: "object",
            properties: {
              collectionId: { type: "string" },
              itemId: { type: "string" },
            },
            required: ["collectionId", "itemId"],
          },
        },
        {
          name: "create_item",
          description: "Create a new CMS item.",
          parameters: {
            type: "object",
            properties: {
              collectionId: { type: "string" },
              fields: {
                type: "object",
                description: "Key-value pairs of field slug → value",
              },
              isDraft: { type: "boolean", default: true },
            },
            required: ["collectionId", "fields"],
          },
        },
        {
          name: "update_item",
          description: "Update an existing CMS item.",
          parameters: {
            type: "object",
            properties: {
              collectionId: { type: "string" },
              itemId: { type: "string" },
              fields: { type: "object" },
            },
            required: ["collectionId", "itemId", "fields"],
          },
        },
        {
          name: "delete_item",
          description: "Delete a CMS item.",
          parameters: {
            type: "object",
            properties: {
              collectionId: { type: "string" },
              itemId: { type: "string" },
            },
            required: ["collectionId", "itemId"],
          },
        },
        {
          name: "list_pages",
          description: "List all pages in a site.",
          parameters: _siteIdParams(),
        },
        {
          name: "get_page_content",
          description: "Get static content of a page.",
          parameters: {
            type: "object",
            properties: {
              siteId: { type: "string" },
              pageId: { type: "string" },
            },
            required: ["siteId", "pageId"],
          },
        },
        {
          name: "list_form_submissions",
          description: "List form submissions for a site form.",
          parameters: {
            type: "object",
            properties: {
              siteId: { type: "string" },
              formId: { type: "string" },
            },
            required: ["siteId", "formId"],
          },
        },
        {
          name: "list_orders",
          description: "List ecommerce orders for a site.",
          parameters: _siteIdParams(),
        },
        {
          name: "fulfill_order",
          description: "Mark an order as fulfilled.",
          parameters: {
            type: "object",
            properties: {
              siteId: { type: "string" },
              orderId: { type: "string" },
            },
            required: ["siteId", "orderId"],
          },
        },
        {
          name: "list_products",
          description: "List ecommerce products for a site.",
          parameters: _siteIdParams(),
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "api.webflow.com",
        port: 443,
        path: `/v2${path}`,
        method,
        headers: {
          Authorization: `Bearer ${this.credentials?.accessToken || ""}`,
          "accept-version": "1.0.0",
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
            if (res.statusCode === 401) return reject(new Error("Invalid or expired Webflow API token."));
            if (res.statusCode === 403)
              return reject(new Error("Insufficient Webflow permissions. Check token scope."));
            if (res.statusCode === 404) return reject(new Error(`Webflow resource not found: ${path}`));
            if (res.statusCode >= 400)
              return reject(new Error(json.message || json.err || `Webflow error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Webflow API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Webflow API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessToken) return { success: false, message: "API Token is required." };
      const d = await this._request("GET", "/token/authorized_by");
      this.connected = true;
      this.accountEmail = d.email;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Webflow connected as ${d.firstName || ""} ${d.lastName || ""} (${d.email})`.trim(),
      };
    } catch (e) {
      return { success: false, message: `Webflow: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Webflow is not connected." };
    try {
      switch (toolName) {
        case "list_sites": {
          const d = await this._request("GET", "/sites");
          return {
            success: true,
            sites: (d.sites || d || []).map((s) => ({
              id: s.id,
              name: s.name,
              shortName: s.shortName,
              publishedUrl: s.publishedUrl,
              previewUrl: s.previewUrl,
              lastPublished: s.lastPublished,
            })),
          };
        }
        case "get_site": {
          const d = await this._request("GET", `/sites/${args.siteId}`);
          return {
            success: true,
            site: {
              id: d.id,
              name: d.name,
              shortName: d.shortName,
              publishedUrl: d.publishedUrl,
              previewUrl: d.previewUrl,
              timezone: d.timezone,
            },
          };
        }
        case "publish_site": {
          const d = await this._request("POST", `/sites/${args.siteId}/publish`, { publishToWebflowSubdomain: true });
          return {
            success: true,
            message: `Site ${args.siteId} published.`,
            result: d,
          };
        }
        case "list_collections": {
          const d = await this._request("GET", `/sites/${args.siteId}/collections`);
          return {
            success: true,
            collections: (d.collections || d || []).map((c) => ({
              id: c.id,
              name: c.name,
              slug: c.slug,
              itemCount: c.itemCount,
            })),
          };
        }
        case "list_items": {
          const d = await this._request("GET", `/collections/${args.collectionId}/items?limit=${args.limit || 20}`);
          return {
            success: true,
            items: (d.items || []).map((i) => ({
              id: i.id,
              name: i.fieldData?.name || i.name,
              slug: i.fieldData?.slug || i.slug,
              isDraft: i.isDraft,
              isArchived: i.isArchived,
              lastUpdated: i.lastUpdated,
            })),
          };
        }
        case "get_item": {
          const d = await this._request("GET", `/collections/${args.collectionId}/items/${args.itemId}`);
          return {
            success: true,
            item: {
              id: d.id,
              ...d.fieldData,
              isDraft: d.isDraft,
              isArchived: d.isArchived,
            },
          };
        }
        case "create_item": {
          const body = {
            fieldData: args.fields,
            isDraft: args.isDraft !== false,
          };
          const d = await this._request("POST", `/collections/${args.collectionId}/items`, body);
          return {
            success: true,
            item: { id: d.id, name: d.fieldData?.name },
            message: `CMS item created.`,
          };
        }
        case "update_item": {
          const d = await this._request("PATCH", `/collections/${args.collectionId}/items/${args.itemId}`, {
            fieldData: args.fields,
          });
          return {
            success: true,
            item: { id: d.id, name: d.fieldData?.name },
            message: `Item ${args.itemId} updated.`,
          };
        }
        case "delete_item": {
          await this._request("DELETE", `/collections/${args.collectionId}/items/${args.itemId}`);
          return { success: true, message: `Item ${args.itemId} deleted.` };
        }
        case "list_pages": {
          const d = await this._request("GET", `/sites/${args.siteId}/pages`);
          return {
            success: true,
            pages: (d.pages || d || []).map((p) => ({
              id: p.id,
              title: p.title,
              slug: p.slug,
              draft: p.draft,
              archived: p.archived,
            })),
          };
        }
        case "get_page_content": {
          const d = await this._request("GET", `/sites/${args.siteId}/pages/${args.pageId}/content`);
          return { success: true, content: d };
        }
        case "list_form_submissions": {
          const d = await this._request("GET", `/sites/${args.siteId}/forms/${args.formId}/submissions`);
          return {
            success: true,
            submissions: (d.submissions || d || []).map((s) => ({
              id: s._id || s.id,
              data: s.data || s.fieldData,
              submittedOn: s.submittedOn || s.createdOn,
            })),
          };
        }
        case "list_orders": {
          const d = await this._request("GET", `/sites/${args.siteId}/orders`);
          return {
            success: true,
            orders: (d.orders || d || []).map((o) => ({
              id: o.orderId,
              status: o.status,
              total: o.totals?.total,
              customerEmail: o.customerInfo?.userEmail,
              createdOn: o.createdOn,
            })),
          };
        }
        case "fulfill_order": {
          const d = await this._request("POST", `/sites/${args.siteId}/orders/${args.orderId}/fulfill`, {});
          return {
            success: true,
            message: `Order ${args.orderId} marked as fulfilled.`,
            result: d,
          };
        }
        case "list_products": {
          const d = await this._request("GET", `/sites/${args.siteId}/products`);
          return {
            success: true,
            products: (d.items || d || []).map((p) => ({
              id: p.product?._id || p.id,
              name: p.product?.fieldData?.name || p.name,
              slug: p.product?.fieldData?.slug,
              price: p.skus?.[0]?.fieldData?.price?.value,
            })),
          };
        }
        default:
          return { error: `Unknown Webflow tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Webflow error: ${e.message}` };
    }
  }
}

module.exports = WebflowConnector;
