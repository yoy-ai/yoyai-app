// ============================================
// YOYAI Pinterest Connector
// Visual discovery and product promotion
// Auth: OAuth 2.0 Access Token
// API: https://developers.pinterest.com/docs/api/v5
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class PinterestConnector extends BaseConnector {
  constructor() {
    super("pinterest", {
      name: "Pinterest",
      category: "social",
      authType: "apikey",
      description: "Create pins, manage boards, read analytics and search content on Pinterest.",
      requiredFields: [
        {
          key: "accessToken",
          label: "Access Token",
          type: "password",
          placeholder: "xxx...",
          help: "developers.pinterest.com → My Apps → Your App → Generate Access Token. Requires boards:read, boards:write, pins:read, pins:write, user_accounts:read scopes.",
        },
      ],
      tools: [
        {
          name: "get_me",
          description: "Get your Pinterest profile.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_boards",
          description: "List your Pinterest boards.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 20 } },
            required: [],
          },
        },
        {
          name: "create_board",
          description: "Create a new board.",
          parameters: {
            type: "object",
            properties: {
              name: { type: "string" },
              description: { type: "string" },
              privacy: {
                type: "string",
                enum: ["PUBLIC", "PROTECTED", "SECRET"],
                default: "PUBLIC",
              },
            },
            required: ["name"],
          },
        },
        {
          name: "list_pins",
          description: "List pins on a board.",
          parameters: {
            type: "object",
            properties: {
              boardId: { type: "string" },
              limit: { type: "number", default: 20 },
            },
            required: ["boardId"],
          },
        },
        {
          name: "get_pin",
          description: "Get details of a pin.",
          parameters: {
            type: "object",
            properties: { pinId: { type: "string" } },
            required: ["pinId"],
          },
        },
        {
          name: "create_pin",
          description: "Create a new pin on a board.",
          parameters: {
            type: "object",
            properties: {
              boardId: { type: "string" },
              title: { type: "string" },
              description: { type: "string" },
              imageUrl: { type: "string", description: "Direct image URL" },
              link: {
                type: "string",
                description: "Destination URL when pin is clicked",
              },
              altText: { type: "string" },
            },
            required: ["boardId", "imageUrl"],
          },
        },
        {
          name: "delete_pin",
          description: "Delete a pin.",
          parameters: {
            type: "object",
            properties: { pinId: { type: "string" } },
            required: ["pinId"],
          },
        },
        {
          name: "get_analytics",
          description: "Get account analytics (impressions, saves, clicks).",
          parameters: {
            type: "object",
            properties: {
              startDate: { type: "string", description: "YYYY-MM-DD" },
              endDate: { type: "string", description: "YYYY-MM-DD" },
              metrics: {
                type: "array",
                items: { type: "string" },
                default: ["IMPRESSION", "SAVE", "PIN_CLICK", "OUTBOUND_CLICK"],
              },
            },
            required: ["startDate", "endDate"],
          },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "api.pinterest.com",
        port: 443,
        path: `/v5${path}`,
        method,
        headers: {
          Authorization: `Bearer ${this.credentials?.accessToken || ""}`,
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
            if (res.statusCode === 401) return reject(new Error("Invalid Pinterest access token."));
            if (res.statusCode === 403)
              return reject(new Error("Pinterest: Insufficient permissions. Check your app scopes."));
            if (res.statusCode >= 400)
              return reject(new Error(json.message || json.error || `Pinterest error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Pinterest API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Pinterest API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessToken) return { success: false, message: "Access Token is required." };
      const d = await this._request("GET", "/user_account");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Pinterest connected: ${d.username} (${(d.follower_count || 0).toLocaleString()} followers)`,
      };
    } catch (e) {
      return { success: false, message: `Pinterest: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Pinterest is not connected." };
    try {
      switch (toolName) {
        case "get_me": {
          const d = await this._request("GET", "/user_account");
          return {
            success: true,
            profile: {
              username: d.username,
              accountType: d.account_type,
              followers: d.follower_count,
              following: d.following_count,
              pins: d.pin_count,
              boards: d.board_count,
              monthlyViews: d.monthly_views,
            },
          };
        }
        case "list_boards": {
          const d = await this._request("GET", `/boards?page_size=${args.limit || 20}`);
          return {
            success: true,
            boards: (d.items || []).map((b) => ({
              id: b.id,
              name: b.name,
              description: b.description,
              privacy: b.privacy,
              pinCount: b.pin_count,
            })),
          };
        }
        case "create_board": {
          const d = await this._request("POST", "/boards", {
            name: args.name,
            description: args.description || "",
            privacy: args.privacy || "PUBLIC",
          });
          return {
            success: true,
            board: { id: d.id, name: d.name, privacy: d.privacy },
          };
        }
        case "list_pins": {
          const d = await this._request("GET", `/boards/${args.boardId}/pins?page_size=${args.limit || 20}`);
          return {
            success: true,
            pins: (d.items || []).map((p) => ({
              id: p.id,
              title: p.title,
              description: p.description?.slice(0, 200),
              link: p.link,
              imageUrl: p.media?.images?.["600x"]?.url || p.media?.images?.originals?.url,
              saves: p.save_count,
              impressions: p.impression_count,
            })),
          };
        }
        case "get_pin": {
          const d = await this._request("GET", `/pins/${args.pinId}`);
          return {
            success: true,
            pin: {
              id: d.id,
              title: d.title,
              description: d.description,
              link: d.link,
              imageUrl: d.media?.images?.["600x"]?.url,
              boardId: d.board_id,
              saves: d.save_count,
              impressions: d.impression_count,
              createdAt: d.created_at,
            },
          };
        }
        case "create_pin": {
          const body = {
            board_id: args.boardId,
            title: args.title || "",
            description: args.description || "",
            alt_text: args.altText || "",
            media_source: { source_type: "image_url", url: args.imageUrl },
          };
          if (args.link) body.link = args.link;
          const d = await this._request("POST", "/pins", body);
          return {
            success: true,
            pin: { id: d.id, title: d.title, link: d.link },
            message: "Pin created.",
          };
        }
        case "delete_pin": {
          await this._request("DELETE", `/pins/${args.pinId}`);
          return { success: true, message: `Pin ${args.pinId} deleted.` };
        }
        case "get_analytics": {
          const m = (args.metrics || ["IMPRESSION", "SAVE", "PIN_CLICK", "OUTBOUND_CLICK"]).join(",");
          const d = await this._request(
            "GET",
            `/user_account/analytics?start_date=${args.startDate}&end_date=${args.endDate}&metric_types=${m}`,
          );
          const daily = d.all?.daily_metrics || [];
          const totals = daily.reduce((acc, day) => {
            Object.entries(day.metrics || {}).forEach(([k, v]) => {
              acc[k] = (acc[k] || 0) + v;
            });
            return acc;
          }, {});
          return {
            success: true,
            period: `${args.startDate} → ${args.endDate}`,
            totals,
          };
        }
        default:
          return { error: `Unknown Pinterest tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Pinterest error: ${e.message}` };
    }
  }
}

module.exports = PinterestConnector;
