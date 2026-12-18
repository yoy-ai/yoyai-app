// ============================================
// YOYAI Buffer Connector
// Social media scheduling across all platforms
// Auth: Access Token (OAuth)
// API: https://buffer.com/developers/api
// Supports: Twitter/X, Facebook, Instagram, LinkedIn, Pinterest, TikTok
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class BufferConnector extends BaseConnector {
  constructor() {
    super("buffer", {
      name: "Buffer",
      category: "marketing",
      authType: "apikey",
      description:
        "Schedule and publish social media posts across Twitter/X, Facebook, Instagram, LinkedIn and more via the Buffer API.",
      requiredFields: [
        {
          key: "accessToken",
          label: "Access Token",
          type: "password",
          placeholder: "your-access-token",
          help: "buffer.com/developers → Create App → OAuth 2.0 → Authorize → copy access token. Or use the Buffer OAuth Playground.",
        },
      ],
      tools: [
        {
          name: "list_profiles",
          description: "List connected social media profiles.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "create_post",
          description: "Schedule or publish a post to one or more profiles.",
          parameters: {
            type: "object",
            properties: {
              text: { type: "string" },
              profileIds: {
                type: "array",
                items: { type: "string" },
                description: "Profile IDs from list_profiles",
              },
              scheduledAt: {
                type: "string",
                description: "ISO 8601 datetime to schedule. Omit to add to queue.",
              },
              media: {
                type: "object",
                description: "Optional: {link, picture, title, description}",
              },
            },
            required: ["text", "profileIds"],
          },
        },
        {
          name: "list_pending",
          description: "List pending/queued posts for a profile.",
          parameters: {
            type: "object",
            properties: {
              profileId: { type: "string" },
              limit: { type: "number", default: 10 },
            },
            required: ["profileId"],
          },
        },
        {
          name: "list_sent",
          description: "List sent posts for a profile.",
          parameters: {
            type: "object",
            properties: {
              profileId: { type: "string" },
              limit: { type: "number", default: 10 },
            },
            required: ["profileId"],
          },
        },
        {
          name: "delete_post",
          description: "Delete a queued post.",
          parameters: {
            type: "object",
            properties: { postId: { type: "string" } },
            required: ["postId"],
          },
        },
        {
          name: "get_analytics",
          description: "Get analytics summary for a profile.",
          parameters: {
            type: "object",
            properties: { profileId: { type: "string" } },
            required: ["profileId"],
          },
        },
        {
          name: "get_user",
          description: "Get the authenticated Buffer user.",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const token = this.credentials?.accessToken || "";
      const isPost = method !== "GET";
      let postData = "";
      let fullPath = `/1${path}`;

      if (method === "GET") {
        fullPath += `${path.includes("?") ? "&" : "?"}access_token=${encodeURIComponent(token)}`;
      } else {
        const params = { access_token: token, ...(body || {}) };
        // Flatten arrays for form encoding
        const parts = [];
        for (const [k, v] of Object.entries(params)) {
          if (Array.isArray(v)) {
            v.forEach((item, i) => {
              parts.push(`${encodeURIComponent(k)}%5B%5D=${encodeURIComponent(item)}`);
            });
          } else if (v !== null && v !== undefined) {
            parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(typeof v === "object" ? JSON.stringify(v) : v)}`);
          }
        }
        postData = parts.join("&");
      }

      const opts = {
        hostname: "api.bufferapp.com",
        port: 443,
        path: fullPath,
        method,
        headers: {
          Accept: "application/json",
          "User-Agent": "YOY-AI/1.0",
        },
      };
      if (isPost) {
        opts.headers["Content-Type"] = "application/x-www-form-urlencoded";
      }

      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            const json = JSON.parse(data);
            if (res.statusCode === 401 || json.code === 1002 || json.code === 1003)
              return reject(new Error("Invalid or expired Buffer access token."));
            if (res.statusCode >= 400 && !json.success)
              return reject(new Error(json.message || json.error || `Buffer error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Buffer API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Buffer API timeout"));
      });
      if (isPost && postData) req.write(postData);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessToken) return { success: false, message: "Access Token is required." };
      const d = await this._request("GET", "/user.json");
      this.connected = true;
      this.accountEmail = d.email;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Buffer connected as ${d.name || d.email} (${d.plan || "unknown plan"})`,
      };
    } catch (e) {
      return { success: false, message: `Buffer: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Buffer is not connected." };
    try {
      switch (toolName) {
        case "get_user": {
          const d = await this._request("GET", "/user.json");
          return {
            success: true,
            user: { id: d.id, name: d.name, email: d.email, plan: d.plan },
          };
        }
        case "list_profiles": {
          const d = await this._request("GET", "/profiles.json");
          return {
            success: true,
            profiles: (Array.isArray(d) ? d : []).map((p) => ({
              id: p.id,
              service: p.service,
              name: p.formatted_username || p.service_username,
              scheduleCount: p.schedules?.length || 0,
              timezone: p.timezone,
            })),
          };
        }
        case "create_post": {
          const body = { text: args.text, profile_ids: args.profileIds };
          if (args.scheduledAt) body.scheduled_at = args.scheduledAt;
          if (args.media?.link) body["media[link]"] = args.media.link;
          if (args.media?.picture) body["media[picture]"] = args.media.picture;
          if (args.media?.title) body["media[title]"] = args.media.title;
          if (args.media?.description) body["media[description]"] = args.media.description;
          const d = await this._request("POST", "/updates/create.json", body);
          return {
            success: d.success,
            message: d.success ? `Post queued for ${d.updates?.length || 0} profiles.` : d.message,
            updates: d.updates?.map((u) => ({
              id: u.id,
              status: u.status,
              scheduledAt: u.scheduled_at,
            })),
          };
        }
        case "list_pending": {
          const d = await this._request(
            "GET",
            `/profiles/${args.profileId}/updates/pending.json?count=${args.limit || 10}`,
          );
          return {
            success: true,
            posts: (d.updates || []).map((u) => ({
              id: u.id,
              text: u.text,
              scheduledAt: u.scheduled_at,
              status: u.status,
            })),
          };
        }
        case "list_sent": {
          const d = await this._request(
            "GET",
            `/profiles/${args.profileId}/updates/sent.json?count=${args.limit || 10}`,
          );
          return {
            success: true,
            posts: (d.updates || []).map((u) => ({
              id: u.id,
              text: u.text,
              sentAt: u.sent_at,
              statistics: u.statistics,
            })),
          };
        }
        case "delete_post": {
          const d = await this._request("POST", `/updates/${args.postId}/destroy.json`);
          return {
            success: d.success,
            message: d.success ? `Post ${args.postId} deleted.` : d.message,
          };
        }
        case "get_analytics": {
          const d = await this._request("GET", `/profiles/${args.profileId}/analytics/daily.json`);
          return { success: true, analytics: d };
        }
        default:
          return { error: `Unknown Buffer tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Buffer error: ${e.message}` };
    }
  }
}

module.exports = BufferConnector;
