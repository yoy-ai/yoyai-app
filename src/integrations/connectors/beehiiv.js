// ============================================
// YOYAI Beehiiv Connector
// Newsletter platform for serious creators
// Auth: API Key
// API: https://developers.beehiiv.com/docs/v2
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class BeehiivConnector extends BaseConnector {
  constructor() {
    super("beehiiv", {
      name: "Beehiiv",
      category: "content",
      authType: "apikey",
      description:
        "Manage newsletter subscribers, posts and stats in Beehiiv — the platform built for creator newsletters.",
      requiredFields: [
        {
          key: "apiKey",
          label: "API Key",
          type: "password",
          placeholder: "your-api-key",
          help: "beehiiv.com → Settings → API → Generate new API key",
        },
        {
          key: "publicationId",
          label: "Publication ID",
          type: "text",
          placeholder: "pub_abc123",
          help: "beehiiv.com → Settings → API → Publication ID (starts with pub_)",
        },
      ],
      tools: [
        {
          name: "get_publication",
          description: "Get publication info and subscriber count.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_subscribers",
          description: "List subscribers.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              status: {
                type: "string",
                enum: ["active", "inactive", "all"],
                default: "active",
              },
            },
            required: [],
          },
        },
        {
          name: "get_subscriber",
          description: "Get a subscriber by email.",
          parameters: {
            type: "object",
            properties: { email: { type: "string" } },
            required: ["email"],
          },
        },
        {
          name: "create_subscriber",
          description: "Add a new subscriber.",
          parameters: {
            type: "object",
            properties: {
              email: { type: "string" },
              firstName: { type: "string" },
              lastName: { type: "string" },
              utmSource: { type: "string" },
              customFields: { type: "array", items: { type: "object" } },
            },
            required: ["email"],
          },
        },
        {
          name: "delete_subscriber",
          description: "Unsubscribe/delete a subscriber.",
          parameters: {
            type: "object",
            properties: { subscriberId: { type: "string" } },
            required: ["subscriberId"],
          },
        },
        {
          name: "list_posts",
          description: "List newsletter posts.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 10 },
              status: {
                type: "string",
                enum: ["draft", "confirmed", "archived", "all"],
                default: "confirmed",
              },
            },
            required: [],
          },
        },
        {
          name: "get_post",
          description: "Get details of a post.",
          parameters: {
            type: "object",
            properties: { postId: { type: "string" } },
            required: ["postId"],
          },
        },
        {
          name: "get_stats",
          description: "Get publication performance stats.",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "api.beehiiv.com",
        port: 443,
        path: `/v2${path}`,
        method,
        headers: {
          Authorization: `Bearer ${this.credentials?.apiKey || ""}`,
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
            if (res.statusCode === 401) return reject(new Error("Invalid Beehiiv API key."));
            if (res.statusCode >= 400)
              return reject(new Error(json.message || json.errors?.[0]?.message || `Beehiiv error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Beehiiv API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Beehiiv API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  _pub() {
    return this.credentials?.publicationId || "";
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiKey) return { success: false, message: "API Key is required." };
      if (!this.credentials?.publicationId) return { success: false, message: "Publication ID is required." };
      const d = await this._request("GET", `/publications/${this._pub()}`);
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Beehiiv connected: "${d.data?.name}" (${d.data?.stats?.total_active_subscriptions || 0} active subscribers)`,
      };
    } catch (e) {
      return { success: false, message: `Beehiiv: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Beehiiv is not connected." };
    const pub = this._pub();
    try {
      switch (toolName) {
        case "get_publication": {
          const d = await this._request("GET", `/publications/${pub}`);
          const p = d.data;
          return {
            success: true,
            publication: {
              id: p.id,
              name: p.name,
              activeSubscribers: p.stats?.total_active_subscriptions,
              totalSubscribers: p.stats?.total_subscriptions,
              website: p.web_url,
            },
          };
        }
        case "list_subscribers": {
          const status = args.status === "all" ? "" : `&status=${args.status || "active"}`;
          const d = await this._request("GET", `/publications/${pub}/subscriptions?limit=${args.limit || 20}${status}`);
          return {
            success: true,
            subscribers: (d.data || []).map((s) => ({
              id: s.id,
              email: s.email,
              status: s.status,
              createdAt: s.created_at,
            })),
          };
        }
        case "get_subscriber": {
          const d = await this._request(
            "GET",
            `/publications/${pub}/subscriptions/by_email/${encodeURIComponent(args.email)}`,
          );
          const s = d.data;
          return {
            success: true,
            subscriber: {
              id: s.id,
              email: s.email,
              status: s.status,
              createdAt: s.created_at,
              utmSource: s.utm_source,
            },
          };
        }
        case "create_subscriber": {
          const body = {
            email: args.email,
            reactivate_existing: true,
            send_welcome_email: true,
          };
          if (args.firstName) body.first_name = args.firstName;
          if (args.lastName) body.last_name = args.lastName;
          if (args.utmSource) body.utm_source = args.utmSource;
          if (args.customFields) body.custom_fields = args.customFields;
          const d = await this._request("POST", `/publications/${pub}/subscriptions`, body);
          return {
            success: true,
            subscriber: {
              id: d.data?.id,
              email: d.data?.email,
              status: d.data?.status,
            },
          };
        }
        case "delete_subscriber": {
          await this._request("DELETE", `/publications/${pub}/subscriptions/${args.subscriberId}`);
          return {
            success: true,
            message: `Subscriber ${args.subscriberId} removed.`,
          };
        }
        case "list_posts": {
          const q = args.status !== "all" ? `&status=${args.status || "confirmed"}` : "";
          const d = await this._request("GET", `/publications/${pub}/posts?limit=${args.limit || 10}${q}`);
          return {
            success: true,
            posts: (d.data || []).map((p) => ({
              id: p.id,
              title: p.subject || p.title,
              status: p.status,
              publishedAt: p.publish_at,
              recipients: p.stats?.recipients,
              openRate: p.stats?.open_rate,
              clickRate: p.stats?.click_rate,
              webUrl: p.web_url,
            })),
          };
        }
        case "get_post": {
          const d = await this._request("GET", `/publications/${pub}/posts/${args.postId}`);
          const p = d.data;
          return {
            success: true,
            post: {
              id: p.id,
              title: p.subject || p.title,
              status: p.status,
              publishedAt: p.publish_at,
              recipients: p.stats?.recipients,
              openRate: p.stats?.open_rate,
              clickRate: p.stats?.click_rate,
              webUrl: p.web_url,
            },
          };
        }
        case "get_stats": {
          const d = await this._request("GET", `/publications/${pub}`);
          const s = d.data?.stats;
          return {
            success: true,
            stats: {
              activeSubscribers: s?.total_active_subscriptions,
              total: s?.total_subscriptions,
              avgOpenRate: s?.average_open_rate,
              avgClickRate: s?.average_click_rate,
            },
          };
        }
        default:
          return { error: `Unknown Beehiiv tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Beehiiv error: ${e.message}` };
    }
  }
}

module.exports = BeehiivConnector;
