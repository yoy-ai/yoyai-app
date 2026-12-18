// ============================================
// YOYAI Instagram Connector
// Auth: Long-lived User Access Token (Meta Graph API)
// API: graph.facebook.com/v20.0 + Instagram Graph API
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

const API_VERSION = "v20.0";

class InstagramConnector extends BaseConnector {
  constructor() {
    super("instagram", {
      name: "Instagram",
      category: "social",
      authType: "apikey",
      description:
        "Read posts, publish content, view insights and manage comments on Instagram Business/Creator accounts.",
      requiredFields: [
        {
          key: "accessToken",
          label: "Access Token",
          type: "password",
          placeholder: "EAABs...",
          help: "Meta Developer → Your App → User Access Token. Must have instagram_basic, instagram_content_publish scopes. Use Graph API Explorer to generate.",
        },
        {
          key: "igUserId",
          label: "Instagram User ID",
          type: "text",
          placeholder: "17841400..",
          help: "Your Instagram Business/Creator account ID. Get from: GET /me?fields=instagram_business_account after linking your Facebook Page.",
        },
      ],
      tools: [
        {
          name: "get_profile",
          description: "Get Instagram profile info and follower count.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_media",
          description: "List recent posts with likes and comments counts.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 12 } },
            required: [],
          },
        },
        {
          name: "get_post",
          description: "Get details of a post.",
          parameters: {
            type: "object",
            properties: { mediaId: { type: "string" } },
            required: ["mediaId"],
          },
        },
        {
          name: "get_insights",
          description: "Get account-level insights (impressions, reach, follower growth).",
          parameters: {
            type: "object",
            properties: {
              period: {
                type: "string",
                enum: ["day", "week", "days_28", "month"],
                default: "week",
              },
            },
            required: [],
          },
        },
        {
          name: "get_post_insights",
          description: "Get insights for a specific post (reach, impressions, engagement).",
          parameters: {
            type: "object",
            properties: { mediaId: { type: "string" } },
            required: ["mediaId"],
          },
        },
        {
          name: "list_comments",
          description: "List comments on a post.",
          parameters: {
            type: "object",
            properties: {
              mediaId: { type: "string" },
              limit: { type: "number", default: 20 },
            },
            required: ["mediaId"],
          },
        },
        {
          name: "reply_to_comment",
          description: "Reply to a comment.",
          parameters: {
            type: "object",
            properties: {
              commentId: { type: "string" },
              message: { type: "string" },
            },
            required: ["commentId", "message"],
          },
        },
        {
          name: "publish_photo",
          description: "Publish a photo by URL (two-step: create container → publish).",
          parameters: {
            type: "object",
            properties: {
              imageUrl: { type: "string" },
              caption: { type: "string" },
            },
            required: ["imageUrl"],
          },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const sep = path.includes("?") ? "&" : "?";
      const fullPath = path.includes("access_token=")
        ? path
        : `${path}${sep}access_token=${encodeURIComponent(this.credentials?.accessToken || "")}`;
      const opts = {
        hostname: "graph.facebook.com",
        port: 443,
        path: `/${API_VERSION}/${fullPath}`,
        method,
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "YOY-AI/1.0",
        },
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            const json = JSON.parse(data);
            if (json.error?.code === 190) return reject(new Error("Invalid or expired Instagram access token."));
            if (json.error) return reject(new Error(json.error.message || `Instagram API error ${json.error.code}`));
            if (res.statusCode >= 400) return reject(new Error(`Instagram error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Instagram API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Instagram API timeout"));
      });
      if (method === "POST" && post) req.write(post);
      req.end();
    });
  }

  _igId() {
    return this.credentials?.igUserId || "";
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessToken) return { success: false, message: "Access Token is required." };
      if (!this.credentials?.igUserId) return { success: false, message: "Instagram User ID is required." };
      const d = await this._request(
        "GET",
        `${this._igId()}?fields=name,username,followers_count,media_count,biography`,
      );
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Instagram connected: @${d.username} (${(d.followers_count || 0).toLocaleString()} followers)`,
      };
    } catch (e) {
      return { success: false, message: `Instagram: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Instagram is not connected." };
    const id = this._igId();
    try {
      switch (toolName) {
        case "get_profile": {
          const d = await this._request(
            "GET",
            `${id}?fields=name,username,biography,followers_count,follows_count,media_count,profile_picture_url,website`,
          );
          return {
            success: true,
            profile: {
              name: d.name,
              username: d.username,
              bio: d.biography,
              followers: d.followers_count,
              following: d.follows_count,
              posts: d.media_count,
              website: d.website,
            },
          };
        }
        case "list_media": {
          const d = await this._request(
            "GET",
            `${id}/media?fields=id,caption,media_type,timestamp,like_count,comments_count,permalink&limit=${args.limit || 12}`,
          );
          return {
            success: true,
            posts: (d.data || []).map((p) => ({
              id: p.id,
              type: p.media_type,
              caption: (p.caption || "").slice(0, 200),
              likes: p.like_count,
              comments: p.comments_count,
              permalink: p.permalink,
              timestamp: p.timestamp,
            })),
          };
        }
        case "get_post": {
          const d = await this._request(
            "GET",
            `${args.mediaId}?fields=id,caption,media_type,timestamp,like_count,comments_count,permalink,media_url`,
          );
          return {
            success: true,
            post: {
              id: d.id,
              type: d.media_type,
              caption: d.caption,
              likes: d.like_count,
              comments: d.comments_count,
              permalink: d.permalink,
              mediaUrl: d.media_url,
              timestamp: d.timestamp,
            },
          };
        }
        case "get_insights": {
          const metrics = "impressions,reach,profile_views,follower_count";
          const d = await this._request("GET", `${id}/insights?metric=${metrics}&period=${args.period || "week"}`);
          const out = {};
          (d.data || []).forEach((m) => {
            out[m.name] = m.values?.slice(-1)[0]?.value || 0;
          });
          return {
            success: true,
            period: args.period || "week",
            insights: out,
          };
        }
        case "get_post_insights": {
          const d = await this._request(
            "GET",
            `${args.mediaId}/insights?metric=impressions,reach,likes,comments,shares,saved`,
          );
          const out = {};
          (d.data || []).forEach((m) => {
            out[m.name] = m.values?.[0]?.value || 0;
          });
          return { success: true, mediaId: args.mediaId, insights: out };
        }
        case "list_comments": {
          const d = await this._request(
            "GET",
            `${args.mediaId}/comments?fields=id,text,username,timestamp&limit=${args.limit || 20}`,
          );
          return {
            success: true,
            comments: (d.data || []).map((c) => ({
              id: c.id,
              username: c.username,
              text: c.text,
              timestamp: c.timestamp,
            })),
          };
        }
        case "reply_to_comment": {
          const d = await this._request(
            "POST",
            `${args.commentId}/replies?message=${encodeURIComponent(args.message)}`,
          );
          return { success: true, replyId: d.id };
        }
        case "publish_photo": {
          // Step 1: create container
          const container = await this._request(
            "POST",
            `${id}/media?image_url=${encodeURIComponent(args.imageUrl)}&caption=${encodeURIComponent(args.caption || "")}`,
          );
          if (!container.id) return { error: "Failed to create media container." };
          // Step 2: publish
          await new Promise((r) => setTimeout(r, 5000)); // wait for container processing
          const pub = await this._request("POST", `${id}/media_publish?creation_id=${container.id}`);
          return {
            success: true,
            mediaId: pub.id,
            message: "Photo published to Instagram.",
          };
        }
        default:
          return { error: `Unknown Instagram tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Instagram error: ${e.message}` };
    }
  }
}

module.exports = InstagramConnector;
