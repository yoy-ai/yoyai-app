// ============================================
// YOYAI YouTube Connector
// 2B+ users — #2 search engine, #1 video platform
// Auth: OAuth Access Token
// API: https://developers.google.com/youtube/v3
// ============================================

const BaseConnector = require("../base-connector");

// Transport-shaped config for the shared BaseConnector._requestBearerJson owner.
const YOUTUBE_API = {
  hostname: "www.googleapis.com",
  pathPrefix: "/youtube/v3",
  errorPrefix: "YouTube error ",
  unauthorizedMsg: "Invalid or expired YouTube access token.",
  forbiddenMsg: "YouTube API quota exceeded or insufficient permissions.",
  invalidMsg: "Invalid YouTube API response",
  timeoutMsg: "YouTube API timeout",
};

class YouTubeConnector extends BaseConnector {
  constructor() {
    super("youtube", {
      name: "YouTube",
      category: "content",
      authType: "apikey",
      description:
        "Manage your YouTube channel: list videos, get analytics, update metadata, manage playlists and respond to comments.",
      requiredFields: [
        {
          key: "accessToken",
          label: "OAuth Access Token",
          type: "password",
          placeholder: "ya29...",
          help: "Generate via Google OAuth Playground with scopes: https://www.googleapis.com/auth/youtube and https://www.googleapis.com/auth/youtube.readonly",
        },
      ],
      tools: [
        {
          name: "get_channel",
          description: "Get your YouTube channel info and stats.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_videos",
          description: "List videos on your channel.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              order: {
                type: "string",
                enum: ["date", "viewCount", "rating", "title"],
                default: "date",
              },
            },
            required: [],
          },
        },
        {
          name: "get_video",
          description: "Get detailed stats and metadata for a video.",
          parameters: {
            type: "object",
            properties: { videoId: { type: "string" } },
            required: ["videoId"],
          },
        },
        {
          name: "update_video",
          description: "Update a video title, description or tags.",
          parameters: {
            type: "object",
            properties: {
              videoId: { type: "string" },
              title: { type: "string" },
              description: { type: "string" },
              tags: { type: "array", items: { type: "string" } },
              categoryId: { type: "string" },
            },
            required: ["videoId"],
          },
        },
        {
          name: "list_playlists",
          description: "List your playlists.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 20 } },
            required: [],
          },
        },
        {
          name: "list_comments",
          description: "List top-level comments on a video.",
          parameters: {
            type: "object",
            properties: {
              videoId: { type: "string" },
              limit: { type: "number", default: 20 },
              order: {
                type: "string",
                enum: ["time", "relevance"],
                default: "relevance",
              },
            },
            required: ["videoId"],
          },
        },
        {
          name: "reply_to_comment",
          description: "Reply to a comment on your video.",
          parameters: {
            type: "object",
            properties: {
              parentId: {
                type: "string",
                description: "Comment ID to reply to",
              },
              text: { type: "string" },
            },
            required: ["parentId", "text"],
          },
        },
        {
          name: "search_videos",
          description: "Search YouTube for videos.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string" },
              limit: { type: "number", default: 10 },
              channelId: {
                type: "string",
                description: "Restrict to a specific channel",
              },
            },
            required: ["query"],
          },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return this._requestBearerJson(YOUTUBE_API, method, path, body);
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessToken) return { success: false, message: "OAuth Access Token is required." };
      const d = await this._request("GET", "/channels?part=snippet,statistics&mine=true");
      const ch = d.items?.[0];
      if (!ch)
        return {
          success: false,
          message: "No YouTube channel found for this account.",
        };
      this.connected = true;
      this.channelId = ch.id;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `YouTube connected: "${ch.snippet?.title}" (${ch.statistics?.subscriberCount || 0} subscribers)`,
      };
    } catch (e) {
      return { success: false, message: `YouTube: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "YouTube is not connected." };
    try {
      switch (toolName) {
        case "get_channel": {
          const d = await this._request("GET", "/channels?part=snippet,statistics,brandingSettings&mine=true");
          const c = d.items?.[0];
          return {
            success: true,
            channel: {
              id: c.id,
              title: c.snippet?.title,
              description: c.snippet?.description?.slice(0, 300),
              customUrl: c.snippet?.customUrl,
              subscribers: c.statistics?.subscriberCount,
              views: c.statistics?.viewCount,
              videos: c.statistics?.videoCount,
              country: c.snippet?.country,
            },
          };
        }
        case "list_videos": {
          // Get uploads playlist first
          const ch = await this._request("GET", "/channels?part=contentDetails&mine=true");
          const uploadsId = ch.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
          if (!uploadsId) return { error: "Could not find uploads playlist." };
          const pl = await this._request(
            "GET",
            `/playlistItems?part=snippet&playlistId=${uploadsId}&maxResults=${args.limit || 20}`,
          );
          const videoIds = (pl.items || [])
            .map((i) => i.snippet?.resourceId?.videoId)
            .filter(Boolean)
            .join(",");
          if (!videoIds) return { success: true, videos: [] };
          const vd = await this._request("GET", `/videos?part=snippet,statistics&id=${videoIds}`);
          return {
            success: true,
            videos: (vd.items || []).map((v) => ({
              id: v.id,
              title: v.snippet?.title,
              publishedAt: v.snippet?.publishedAt,
              views: v.statistics?.viewCount,
              likes: v.statistics?.likeCount,
              comments: v.statistics?.commentCount,
              url: `https://youtu.be/${v.id}`,
            })),
          };
        }
        case "get_video": {
          const d = await this._request("GET", `/videos?part=snippet,statistics,contentDetails&id=${args.videoId}`);
          const v = d.items?.[0];
          if (!v) return { error: `Video ${args.videoId} not found.` };
          return {
            success: true,
            video: {
              id: v.id,
              title: v.snippet?.title,
              description: v.snippet?.description?.slice(0, 500),
              tags: v.snippet?.tags,
              publishedAt: v.snippet?.publishedAt,
              duration: v.contentDetails?.duration,
              views: v.statistics?.viewCount,
              likes: v.statistics?.likeCount,
              comments: v.statistics?.commentCount,
              url: `https://youtu.be/${v.id}`,
            },
          };
        }
        case "update_video": {
          const d = await this._request("GET", `/videos?part=snippet&id=${args.videoId}`);
          const existing = d.items?.[0]?.snippet || {};
          const snippet = {
            ...existing,
            title: args.title || existing.title,
            description: args.description !== undefined ? args.description : existing.description,
          };
          if (args.tags) snippet.tags = args.tags;
          if (args.categoryId) snippet.categoryId = args.categoryId;
          const result = await this._request("PUT", "/videos?part=snippet", {
            id: args.videoId,
            snippet,
          });
          return {
            success: true,
            video: { id: result.id, title: result.snippet?.title },
          };
        }
        case "list_playlists": {
          const d = await this._request(
            "GET",
            `/playlists?part=snippet,contentDetails&mine=true&maxResults=${args.limit || 20}`,
          );
          return {
            success: true,
            playlists: (d.items || []).map((p) => ({
              id: p.id,
              title: p.snippet?.title,
              itemCount: p.contentDetails?.itemCount,
              publishedAt: p.snippet?.publishedAt,
            })),
          };
        }
        case "list_comments": {
          const d = await this._request(
            "GET",
            `/commentThreads?part=snippet&videoId=${args.videoId}&maxResults=${args.limit || 20}&order=${args.order || "relevance"}`,
          );
          return {
            success: true,
            comments: (d.items || []).map((c) => ({
              id: c.id,
              author: c.snippet?.topLevelComment?.snippet?.authorDisplayName,
              text: c.snippet?.topLevelComment?.snippet?.textDisplay,
              likes: c.snippet?.topLevelComment?.snippet?.likeCount,
              publishedAt: c.snippet?.topLevelComment?.snippet?.publishedAt,
              replyCount: c.snippet?.totalReplyCount,
            })),
          };
        }
        case "reply_to_comment": {
          const d = await this._request("POST", "/comments?part=snippet", {
            snippet: { parentId: args.parentId, textOriginal: args.text },
          });
          return {
            success: true,
            comment: { id: d.id, text: d.snippet?.textDisplay },
          };
        }
        case "search_videos": {
          let q = `/search?part=snippet&q=${encodeURIComponent(args.query)}&type=video&maxResults=${args.limit || 10}`;
          if (args.channelId) q += `&channelId=${args.channelId}`;
          const d = await this._request("GET", q);
          return {
            success: true,
            videos: (d.items || []).map((v) => ({
              id: v.id?.videoId,
              title: v.snippet?.title,
              channel: v.snippet?.channelTitle,
              publishedAt: v.snippet?.publishedAt,
              description: v.snippet?.description?.slice(0, 150),
              url: `https://youtu.be/${v.id?.videoId}`,
            })),
          };
        }
        default:
          return { error: `Unknown YouTube tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `YouTube error: ${e.message}` };
    }
  }
}

module.exports = YouTubeConnector;
