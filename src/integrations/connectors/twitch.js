// ============================================
// YOYAI Twitch Connector
// Streaming, clips, channel management
// Auth: Client Credentials + App Access Token
// API: https://dev.twitch.tv/docs/api
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class TwitchConnector extends BaseConnector {
  constructor() {
    super("twitch", {
      name: "Twitch",
      category: "content",
      authType: "apikey",
      description: "Get stream status, clips, top games, channel info and viewer data from Twitch.",
      requiredFields: [
        {
          key: "clientId",
          label: "Client ID",
          type: "text",
          placeholder: "abc123...",
          help: "dev.twitch.tv → Your Console → Applications → Create/Select App → Client ID",
        },
        {
          key: "clientSecret",
          label: "Client Secret",
          type: "password",
          placeholder: "xyz789...",
          help: "dev.twitch.tv → Your Console → Applications → Manage → Client Secret (generate new)",
        },
      ],
      tools: [
        {
          name: "get_stream",
          description: "Check if a channel is live and get stream info.",
          parameters: {
            type: "object",
            properties: { username: { type: "string" } },
            required: ["username"],
          },
        },
        {
          name: "get_channel",
          description: "Get channel information (title, category, followers).",
          parameters: {
            type: "object",
            properties: { username: { type: "string" } },
            required: ["username"],
          },
        },
        {
          name: "search_channels",
          description: "Search for channels by keyword.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string" },
              limit: { type: "number", default: 10 },
            },
            required: ["query"],
          },
        },
        {
          name: "get_top_games",
          description: "Get the most-watched game categories on Twitch.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 10 } },
            required: [],
          },
        },
        {
          name: "search_categories",
          description: "Search game/category names.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string" },
              limit: { type: "number", default: 10 },
            },
            required: ["query"],
          },
        },
        {
          name: "get_clips",
          description: "Get top clips for a channel.",
          parameters: {
            type: "object",
            properties: {
              username: { type: "string" },
              limit: { type: "number", default: 10 },
            },
            required: ["username"],
          },
        },
        {
          name: "get_top_streams",
          description: "Get current top live streams.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 10 },
              gameId: { type: "string", description: "Filter by game ID" },
            },
            required: [],
          },
        },
        {
          name: "get_videos",
          description: "Get VODs (past broadcasts) for a channel.",
          parameters: {
            type: "object",
            properties: {
              username: { type: "string" },
              limit: { type: "number", default: 10 },
            },
            required: ["username"],
          },
        },
      ],
    });
    this._appToken = null;
    this._tokenExp = 0;
  }

  async _getAppToken() {
    if (this._appToken && Date.now() < this._tokenExp) return this._appToken;
    const c = this.credentials;
    const post = `client_id=${encodeURIComponent(c.clientId)}&client_secret=${encodeURIComponent(c.clientSecret)}&grant_type=client_credentials`;
    return new Promise((resolve, reject) => {
      const opts = {
        hostname: "id.twitch.tv",
        port: 443,
        path: "/oauth2/token",
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            const json = JSON.parse(data);
            if (json.status === 400) return reject(new Error(`Twitch auth: ${json.message}`));
            this._appToken = json.access_token;
            this._tokenExp = Date.now() + (json.expires_in - 300) * 1000;
            resolve(json.access_token);
          } catch (e) {
            reject(new Error("Invalid Twitch auth response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Twitch auth timeout"));
      });
      req.write(post);
      req.end();
    });
  }

  async _request(path) {
    const token = await this._getAppToken();
    return new Promise((resolve, reject) => {
      const opts = {
        hostname: "api.twitch.tv",
        port: 443,
        path: `/helix${path}`,
        method: "GET",
        headers: {
          "Client-Id": this.credentials.clientId,
          Authorization: `Bearer ${token}`,
          "User-Agent": "YOY-AI/1.0",
        },
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            const json = JSON.parse(data);
            if (json.status === 401) return reject(new Error("Invalid Twitch credentials."));
            if (json.status >= 400) return reject(new Error(json.message || `Twitch error ${json.status}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Twitch API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Twitch API timeout"));
      });
      req.end();
    });
  }

  async _getUserId(username) {
    const d = await this._request(`/users?login=${encodeURIComponent(username)}`);
    const user = d.data?.[0];
    if (!user) throw new Error(`Twitch user "${username}" not found.`);
    return user;
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.clientId || !this.credentials?.clientSecret)
        return {
          success: false,
          message: "Client ID and Client Secret are required.",
        };
      await this._getAppToken();
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: "Twitch connected (App Access Token obtained).",
      };
    } catch (e) {
      return { success: false, message: `Twitch: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Twitch is not connected." };
    try {
      switch (toolName) {
        case "get_stream": {
          const user = await this._getUserId(args.username);
          const d = await this._request(`/streams?user_id=${user.id}`);
          const stream = d.data?.[0];
          if (!stream)
            return {
              success: true,
              isLive: false,
              username: args.username,
              message: `${args.username} is currently offline.`,
            };
          return {
            success: true,
            isLive: true,
            username: args.username,
            title: stream.title,
            game: stream.game_name,
            viewers: stream.viewer_count,
            startedAt: stream.started_at,
            thumbnailUrl: stream.thumbnail_url?.replace("{width}", "640").replace("{height}", "360"),
          };
        }
        case "get_channel": {
          const user = await this._getUserId(args.username);
          const ch = await this._request(`/channels?broadcaster_id=${user.id}`);
          const c = ch.data?.[0];
          return {
            success: true,
            channel: {
              id: user.id,
              username: user.login,
              displayName: user.display_name,
              description: user.description?.slice(0, 300),
              followers: user.follower_count,
              profileImage: user.profile_image_url,
              title: c?.title,
              game: c?.game_name,
              language: c?.broadcaster_language,
            },
          };
        }
        case "search_channels": {
          const d = await this._request(
            `/search/channels?query=${encodeURIComponent(args.query)}&first=${args.limit || 10}`,
          );
          return {
            success: true,
            channels: (d.data || []).map((c) => ({
              id: c.id,
              name: c.display_name,
              isLive: c.is_live,
              game: c.game_name,
              title: c.title,
            })),
          };
        }
        case "get_top_games": {
          const d = await this._request(`/games/top?first=${args.limit || 10}`);
          return {
            success: true,
            games: (d.data || []).map((g) => ({ id: g.id, name: g.name })),
          };
        }
        case "search_categories": {
          const d = await this._request(
            `/search/categories?query=${encodeURIComponent(args.query)}&first=${args.limit || 10}`,
          );
          return {
            success: true,
            categories: (d.data || []).map((c) => ({ id: c.id, name: c.name })),
          };
        }
        case "get_clips": {
          const user = await this._getUserId(args.username);
          const d = await this._request(`/clips?broadcaster_id=${user.id}&first=${args.limit || 10}`);
          return {
            success: true,
            username: args.username,
            clips: (d.data || []).map((c) => ({
              id: c.id,
              title: c.title,
              views: c.view_count,
              createdAt: c.created_at,
              url: c.url,
              thumbnailUrl: c.thumbnail_url,
              duration: c.duration,
            })),
          };
        }
        case "get_top_streams": {
          let q = `/streams?first=${args.limit || 10}`;
          if (args.gameId) q += `&game_id=${args.gameId}`;
          const d = await this._request(q);
          return {
            success: true,
            streams: (d.data || []).map((s) => ({
              username: s.user_name,
              title: s.title,
              game: s.game_name,
              viewers: s.viewer_count,
              language: s.language,
              startedAt: s.started_at,
            })),
          };
        }
        case "get_videos": {
          const user = await this._getUserId(args.username);
          const d = await this._request(`/videos?user_id=${user.id}&first=${args.limit || 10}&type=archive`);
          return {
            success: true,
            username: args.username,
            videos: (d.data || []).map((v) => ({
              id: v.id,
              title: v.title,
              views: v.view_count,
              duration: v.duration,
              createdAt: v.created_at,
              url: v.url,
              thumbnailUrl: v.thumbnail_url?.replace("%{width}", "320").replace("%{height}", "180"),
            })),
          };
        }
        default:
          return { error: `Unknown Twitch tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Twitch error: ${e.message}` };
    }
  }
}

module.exports = TwitchConnector;
