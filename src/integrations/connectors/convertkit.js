// ============================================
// YOYAI ConvertKit (Kit) Connector
// Email marketing platform for creators
// Auth: API Key + API Secret
// API: https://developers.kit.com/
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class ConvertKitConnector extends BaseConnector {
  constructor() {
    super("convertkit", {
      name: "ConvertKit (Kit)",
      category: "marketing",
      authType: "apikey",
      description: "Manage subscribers, sequences, broadcasts and tags in ConvertKit (now Kit) via REST API.",
      requiredFields: [
        {
          key: "apiKey",
          label: "API Key",
          type: "password",
          placeholder: "your-api-key",
          help: "app.kit.com → Settings → Advanced → API Key",
        },
        {
          key: "apiSecret",
          label: "API Secret",
          type: "password",
          placeholder: "your-api-secret",
          help: "app.kit.com → Settings → Advanced → API Secret (needed for subscriber writes)",
        },
      ],
      tools: [
        {
          name: "get_account",
          description: "Get account info and stats.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_subscribers",
          description: "List subscribers.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 50 },
              page: { type: "number", default: 1 },
            },
            required: [],
          },
        },
        {
          name: "get_subscriber",
          description: "Get a subscriber by ID.",
          parameters: {
            type: "object",
            properties: { subscriberId: { type: "number" } },
            required: ["subscriberId"],
          },
        },
        {
          name: "tag_subscriber",
          description: "Add a tag to a subscriber by email.",
          parameters: {
            type: "object",
            properties: {
              email: { type: "string" },
              tagId: { type: "number" },
            },
            required: ["email", "tagId"],
          },
        },
        {
          name: "list_forms",
          description: "List all forms.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "add_subscriber_to_form",
          description: "Subscribe an email to a form.",
          parameters: {
            type: "object",
            properties: {
              formId: { type: "number" },
              email: { type: "string" },
              firstName: { type: "string" },
            },
            required: ["formId", "email"],
          },
        },
        {
          name: "list_sequences",
          description: "List email sequences (courses).",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_tags",
          description: "List all tags.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "create_tag",
          description: "Create a new tag.",
          parameters: {
            type: "object",
            properties: { name: { type: "string" } },
            required: ["name"],
          },
        },
        {
          name: "list_broadcasts",
          description: "List broadcast emails.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 10 } },
            required: [],
          },
        },
        {
          name: "unsubscribe",
          description: "Unsubscribe an email address.",
          parameters: {
            type: "object",
            properties: { email: { type: "string" } },
            required: ["email"],
          },
        },
        {
          name: "create_broadcast",
          description: "Create a new broadcast email.",
          parameters: {
            type: "object",
            properties: {
              subject: { type: "string" },
              content: { type: "string" },
            },
            required: ["subject", "content"],
          },
        },
        {
          name: "add_subscriber_to_sequence",
          description: "Add a subscriber to an email sequence.",
          parameters: {
            type: "object",
            properties: {
              sequenceId: { type: "number" },
              email: { type: "string" },
            },
            required: ["sequenceId", "email"],
          },
        },
        {
          name: "remove_tag_from_subscriber",
          description: "Remove a tag from a subscriber.",
          parameters: {
            type: "object",
            properties: {
              subscriberId: { type: "number" },
              tagId: { type: "number" },
            },
            required: ["subscriberId", "tagId"],
          },
        },
        {
          name: "list_purchases",
          description: "List purchases/transactions.",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
  }

  _get(path) {
    return new Promise((resolve, reject) => {
      const url = `/v3${path}${path.includes("?") ? "&" : "?"}api_key=${encodeURIComponent(this.credentials?.apiKey || "")}`;
      const opts = {
        hostname: "api.convertkit.com",
        port: 443,
        path: url,
        method: "GET",
        headers: { Accept: "application/json", "User-Agent": "YOY-AI/1.0" },
      };
      const req = https.request(opts, (res) => {
        let d = "";
        res.on("data", (c) => (d += c));
        res.on("end", () => {
          try {
            const json = JSON.parse(d);
            if (res.statusCode === 401 || json.error)
              return reject(new Error(json.message || "Invalid ConvertKit API key"));
            if (res.statusCode >= 400) return reject(new Error(`ConvertKit error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid ConvertKit response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("ConvertKit timeout"));
      });
      req.end();
    });
  }

  // Single owner for the two JSON write transports. _put and _post were
  // byte-identical apart from the verb, so the request shape lives here once.
  _write(method, path, body) {
    return new Promise((resolve, reject) => {
      const payload = JSON.stringify({
        api_secret: this.credentials?.apiSecret || "",
        ...body,
      });
      const opts = {
        hostname: "api.convertkit.com",
        port: 443,
        path: `/v3${path}`,
        method,
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": "YOY-AI/1.0",
        },
      };
      const req = https.request(opts, (res) => {
        let d = "";
        res.on("data", (c) => (d += c));
        res.on("end", () => {
          try {
            const json = JSON.parse(d);
            if (json.error) return reject(new Error(json.message || json.error));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid ConvertKit response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("ConvertKit timeout"));
      });
      req.write(payload);
      req.end();
    });
  }

  _put(path, body) {
    return this._write("PUT", path, body);
  }

  _delete(path) {
    return new Promise((resolve, reject) => {
      const url = `/v3${path}${path.includes("?") ? "&" : "?"}api_key=${encodeURIComponent(this.credentials?.apiKey || "")}`;
      const opts = {
        hostname: "api.convertkit.com",
        port: 443,
        path: url,
        method: "DELETE",
        headers: { Accept: "application/json", "User-Agent": "YOY-AI/1.0" },
      };
      const req = https.request(opts, (res) => {
        let d = "";
        res.on("data", (c) => (d += c));
        res.on("end", () => {
          try {
            if (res.statusCode === 204) return resolve({});
            const json = JSON.parse(d);
            if (res.statusCode >= 400) return reject(new Error(json.message || `ConvertKit error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid ConvertKit response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("ConvertKit timeout"));
      });
      req.end();
    });
  }

  _post(path, body) {
    return this._write("POST", path, body);
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiKey) return { success: false, message: "API Key is required." };
      const d = await this._get("/account");
      this.connected = true;
      this.accountEmail = d.primary_email_address;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `ConvertKit connected: ${d.name} (${d.plan_type || "unknown plan"})`,
      };
    } catch (e) {
      return { success: false, message: `ConvertKit: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "ConvertKit is not connected." };
    try {
      switch (toolName) {
        case "get_account": {
          const d = await this._get("/account");
          return {
            success: true,
            account: {
              name: d.name,
              email: d.primary_email_address,
              plan: d.plan_type,
            },
          };
        }
        case "list_subscribers": {
          const d = await this._get(`/subscribers?count=${args.limit || 50}&page=${args.page || 1}`);
          return {
            success: true,
            total: d.total_subscribers,
            subscribers: (d.subscribers || []).map((s) => ({
              id: s.id,
              email: s.email_address,
              firstName: s.first_name,
              state: s.state,
              createdAt: s.created_at,
            })),
          };
        }
        case "get_subscriber": {
          const d = await this._get(`/subscribers/${args.subscriberId}`);
          return {
            success: true,
            subscriber: {
              id: d.subscriber?.id,
              email: d.subscriber?.email_address,
              firstName: d.subscriber?.first_name,
              state: d.subscriber?.state,
              tags: d.subscriber?.tags,
            },
          };
        }
        case "tag_subscriber": {
          const d = await this._post(`/tags/${args.tagId}/subscribe`, {
            email: args.email,
          });
          return {
            success: true,
            message: `Tag ${args.tagId} applied to ${args.email}.`,
            subscriber: d.subscription?.subscriber,
          };
        }
        case "list_forms": {
          const d = await this._get("/forms");
          return {
            success: true,
            forms: (d.forms || []).map((f) => ({
              id: f.id,
              name: f.name,
              type: f.type,
              subscriberCount: f.subscriber_count,
            })),
          };
        }
        case "add_subscriber_to_form": {
          const body = { email: args.email };
          if (args.firstName) body.first_name = args.firstName;
          const d = await this._post(`/forms/${args.formId}/subscribe`, body);
          return {
            success: true,
            message: `${args.email} subscribed to form ${args.formId}.`,
            subscriber: d.subscription,
          };
        }
        case "list_sequences": {
          const d = await this._get("/sequences");
          return {
            success: true,
            sequences: (d.courses || []).map((s) => ({
              id: s.id,
              name: s.name,
            })),
          };
        }
        case "list_tags": {
          const d = await this._get("/tags");
          return {
            success: true,
            tags: (d.tags || []).map((t) => ({
              id: t.id,
              name: t.name,
              created: t.created_at,
            })),
          };
        }
        case "create_tag": {
          const d = await this._post("/tags", { tag: { name: args.name } });
          return { success: true, tag: d[0] || d };
        }
        case "list_broadcasts": {
          const d = await this._get(`/broadcasts?per_page=${args.limit || 10}`);
          return {
            success: true,
            broadcasts: (d.broadcasts || []).map((b) => ({
              id: b.id,
              subject: b.subject,
              openRate: b.open_rate,
              clickRate: b.click_rate,
              sentAt: b.sent_at,
            })),
          };
        }
        case "unsubscribe": {
          const d = await this._put("/unsubscribe", { email: args.email });
          return {
            success: true,
            message: `${args.email} unsubscribed.`,
            subscriber: d.subscriber,
          };
        }
        case "create_broadcast": {
          const body = { subject: args.subject, content: args.content };
          if (args.description) body.description = args.description;
          const d = await this._post("/broadcasts", body);
          return {
            success: true,
            broadcast: { id: d.broadcast?.id, subject: d.broadcast?.subject },
            message: "Broadcast created.",
          };
        }
        case "add_subscriber_to_sequence": {
          const d = await this._post(`/sequences/${args.sequenceId}/subscribe`, { email: args.email });
          return {
            success: true,
            message: `${args.email} added to sequence ${args.sequenceId}.`,
            subscription: d.subscription,
          };
        }
        case "remove_tag_from_subscriber": {
          await this._delete(`/subscribers/${args.subscriberId}/tags/${args.tagId}`);
          return {
            success: true,
            message: `Tag ${args.tagId} removed from subscriber ${args.subscriberId}.`,
          };
        }
        case "list_purchases": {
          const d = await this._get("/purchases");
          return {
            success: true,
            purchases: (d.purchases || []).map((p) => ({
              id: p.id,
              productId: p.product_id,
              email: p.subscriber?.email_address,
              amount: p.subtotal,
              currency: p.currency,
              status: p.status,
              createdAt: p.created_at,
            })),
          };
        }
        default:
          return { error: `Unknown ConvertKit tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `ConvertKit error: ${e.message}` };
    }
  }
}

module.exports = ConvertKitConnector;
