// ============================================
// YOYAI Loom Connector
// Async video messaging platform — 20M+ users
// Auth: API Key
// API: https://developers.loom.com/reference
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class LoomConnector extends BaseConnector {
  constructor() {
    super("loom", {
      name: "Loom",
      category: "content",
      authType: "apikey",
      description: "Access Loom videos, get share links, manage folders and retrieve transcripts via the Loom API.",
      requiredFields: [
        {
          key: "apiKey",
          label: "API Key",
          type: "password",
          placeholder: "your-api-key",
          help: "loom.com → Account Settings → Developer → API Key → Generate Key",
        },
      ],
      tools: [
        {
          name: "get_video",
          description: "Get details and share URL for a video.",
          parameters: {
            type: "object",
            properties: { videoId: { type: "string" } },
            required: ["videoId"],
          },
        },
        {
          name: "list_videos",
          description: "List recent videos in your library.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              folderId: { type: "string" },
            },
            required: [],
          },
        },
        {
          name: "get_transcript",
          description: "Get the transcript of a video.",
          parameters: {
            type: "object",
            properties: { videoId: { type: "string" } },
            required: ["videoId"],
          },
        },
        {
          name: "list_folders",
          description: "List video folders.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "create_folder",
          description: "Create a new video folder.",
          parameters: {
            type: "object",
            properties: { name: { type: "string" } },
            required: ["name"],
          },
        },
        {
          name: "delete_video",
          description: "Delete a video.",
          parameters: {
            type: "object",
            properties: { videoId: { type: "string" } },
            required: ["videoId"],
          },
        },
        {
          name: "get_embed_url",
          description: "Get the embed URL and thumbnail for a video.",
          parameters: {
            type: "object",
            properties: { videoId: { type: "string" } },
            required: ["videoId"],
          },
        },
        {
          name: "update_video",
          description: "Update a video title and/or description.",
          parameters: {
            type: "object",
            properties: {
              videoId: { type: "string" },
              title: { type: "string" },
              description: { type: "string" },
            },
            required: ["videoId"],
          },
        },
        {
          name: "share_video",
          description: "Share a video with an email address.",
          parameters: {
            type: "object",
            properties: {
              videoId: { type: "string" },
              email: { type: "string" },
            },
            required: ["videoId", "email"],
          },
        },
        {
          name: "get_video_analytics",
          description: "Get analytics data for a video.",
          parameters: {
            type: "object",
            properties: { videoId: { type: "string" } },
            required: ["videoId"],
          },
        },
        {
          name: "list_spaces",
          description: "List workspace spaces.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "move_video_to_folder",
          description: "Move a video to a folder.",
          parameters: {
            type: "object",
            properties: {
              videoId: { type: "string" },
              folderId: { type: "string" },
            },
            required: ["videoId", "folderId"],
          },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "api.loom.com",
        port: 443,
        path: `/v1${path}`,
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
            if (res.statusCode === 401 || res.statusCode === 403)
              return reject(new Error("Invalid or expired Loom API key."));
            if (res.statusCode === 404) return reject(new Error(`Loom resource not found: ${path}`));
            if (res.statusCode >= 400)
              return reject(new Error(json.error || json.message || `Loom error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Loom API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Loom API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiKey) return { success: false, message: "API Key is required." };
      const d = await this._request("GET", "/me");
      this.connected = true;
      this.accountEmail = d.email;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Loom connected as ${d.name || d.email}`,
      };
    } catch (e) {
      return { success: false, message: `Loom: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Loom is not connected." };
    try {
      switch (toolName) {
        case "get_video": {
          const d = await this._request("GET", `/videos/${args.videoId}`);
          return {
            success: true,
            video: {
              id: d.id,
              title: d.title,
              duration: d.duration,
              views: d.views,
              shareUrl: d.share_url,
              thumbnailUrl: d.thumbnail_url,
              createdAt: d.created_at,
              status: d.status,
            },
          };
        }
        case "list_videos": {
          let q = `?limit=${args.limit || 20}`;
          if (args.folderId) q += `&folder_id=${args.folderId}`;
          const d = await this._request("GET", `/videos${q}`);
          return {
            success: true,
            videos: (d.videos || d.results || []).map((v) => ({
              id: v.id,
              title: v.title,
              duration: v.duration,
              views: v.views,
              shareUrl: v.share_url,
              createdAt: v.created_at,
            })),
          };
        }
        case "get_transcript": {
          const d = await this._request("GET", `/videos/${args.videoId}/transcript`);
          return {
            success: true,
            videoId: args.videoId,
            transcript: (d.transcript || []).map((t) => ({
              start: t.start_time,
              end: t.end_time,
              text: t.text,
            })),
            fullText: (d.transcript || []).map((t) => t.text).join(" "),
          };
        }
        case "list_folders": {
          const d = await this._request("GET", "/folders");
          return {
            success: true,
            folders: (d.folders || d || []).map((f) => ({
              id: f.id,
              name: f.name,
              parent: f.parent_folder_id,
            })),
          };
        }
        case "create_folder": {
          const d = await this._request("POST", "/folders", {
            name: args.name,
          });
          return { success: true, folder: { id: d.id, name: d.name } };
        }
        case "delete_video": {
          await this._request("DELETE", `/videos/${args.videoId}`);
          return { success: true, message: `Video ${args.videoId} deleted.` };
        }
        case "get_embed_url": {
          const d = await this._request("GET", `/videos/${args.videoId}/embed`);
          return {
            success: true,
            embedUrl: d.embed_url || `https://www.loom.com/embed/${args.videoId}`,
            thumbnailUrl: d.thumbnail_url,
          };
        }
        case "update_video": {
          const body = {};
          if (args.title) body.title = args.title;
          if (args.description) body.description = args.description;
          const d = await this._request("PATCH", `/videos/${args.videoId}`, body);
          return {
            success: true,
            video: { id: d.id || args.videoId, title: d.title },
            message: "Video updated.",
          };
        }
        case "share_video": {
          await this._request("POST", `/videos/${args.videoId}/share`, {
            emails: [args.email],
          });
          return {
            success: true,
            message: `Video ${args.videoId} shared with ${args.email}.`,
          };
        }
        case "get_video_analytics": {
          const d = await this._request("GET", `/videos/${args.videoId}/analytics`);
          return {
            success: true,
            analytics: {
              videoId: args.videoId,
              views: d.views,
              uniqueViewers: d.unique_viewers,
              watchTimeSeconds: d.watch_time_seconds,
              completionRate: d.completion_rate,
            },
          };
        }
        case "list_spaces": {
          const d = await this._request("GET", "/spaces");
          return {
            success: true,
            spaces: (d.spaces || d || []).map((s) => ({
              id: s.id,
              name: s.name,
              type: s.type,
            })),
          };
        }
        case "move_video_to_folder": {
          await this._request("POST", `/videos/${args.videoId}/move`, {
            folder_id: args.folderId,
          });
          return {
            success: true,
            message: `Video ${args.videoId} moved to folder ${args.folderId}.`,
          };
        }
        default:
          return { error: `Unknown Loom tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Loom error: ${e.message}` };
    }
  }
}

module.exports = LoomConnector;
