// ============================================
// YOYAI Reddit Connector
// The front page of the internet
// Auth: OAuth 2.0 (Script App — personal use)
// API: https://www.reddit.com/dev/api
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class RedditConnector extends BaseConnector {
  constructor() {
    super("reddit", {
      name: "Reddit",
      category: "social",
      authType: "apikey",
      description: "Browse subreddits, post content, comment, vote and search via Reddit API.",
      requiredFields: [
        {
          key: "clientId",
          label: "Client ID",
          type: "text",
          placeholder: "abc123...",
          help: "reddit.com/prefs/apps → Create another app → Script → Client ID is shown under the app name",
        },
        {
          key: "clientSecret",
          label: "Client Secret",
          type: "password",
          placeholder: "xyz789...",
          help: "reddit.com/prefs/apps → Secret",
        },
        {
          key: "username",
          label: "Reddit Username",
          type: "text",
          placeholder: "your_username",
          help: "Your Reddit account username",
        },
        {
          key: "password",
          label: "Reddit Password",
          type: "password",
          placeholder: "your_password",
          help: "Your Reddit account password (used for script-type OAuth only — stored locally, never transmitted except to Reddit)",
        },
      ],
      tools: [
        {
          name: "get_hot",
          description: "Get hot posts from a subreddit.",
          parameters: {
            type: "object",
            properties: {
              subreddit: {
                type: "string",
                description: "Subreddit name without r/",
              },
              limit: { type: "number", default: 10 },
            },
            required: ["subreddit"],
          },
        },
        {
          name: "search",
          description: "Search Reddit posts.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string" },
              subreddit: {
                type: "string",
                description: "Limit to a subreddit (optional)",
              },
              sort: {
                type: "string",
                enum: ["relevance", "hot", "new", "top"],
                default: "relevance",
              },
              limit: { type: "number", default: 10 },
            },
            required: ["query"],
          },
        },
        {
          name: "submit_post",
          description: "Submit a post to a subreddit.",
          parameters: {
            type: "object",
            properties: {
              subreddit: { type: "string" },
              title: { type: "string" },
              text: { type: "string", description: "Self (text) post body" },
              url: {
                type: "string",
                description: "Link post URL (use either text or url)",
              },
            },
            required: ["subreddit", "title"],
          },
        },
        {
          name: "comment",
          description: "Comment on a post or reply to a comment.",
          parameters: {
            type: "object",
            properties: {
              parentId: {
                type: "string",
                description: "Fullname ID e.g. t3_xxx for post, t1_xxx for comment",
              },
              text: { type: "string" },
            },
            required: ["parentId", "text"],
          },
        },
        {
          name: "vote",
          description: "Upvote or downvote a post/comment.",
          parameters: {
            type: "object",
            properties: {
              id: { type: "string", description: "Fullname ID e.g. t3_xxx" },
              direction: {
                type: "number",
                enum: [1, 0, -1],
                description: "1=upvote, 0=remove vote, -1=downvote",
              },
            },
            required: ["id", "direction"],
          },
        },
        {
          name: "get_comments",
          description: "Get comments on a post.",
          parameters: {
            type: "object",
            properties: {
              postId: {
                type: "string",
                description: "Post ID (without t3_ prefix)",
              },
              limit: { type: "number", default: 20 },
            },
            required: ["postId"],
          },
        },
        {
          name: "get_profile",
          description: "Get your Reddit profile and karma.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "get_inbox",
          description: "Get unread messages and mentions.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 10 } },
            required: [],
          },
        },
      ],
    });
    this._accessToken = null;
    this._tokenExpiry = 0;
  }

  async _getToken() {
    if (this._accessToken && Date.now() < this._tokenExpiry) return this._accessToken;
    const c = this.credentials;
    const auth = Buffer.from(`${c.clientId}:${c.clientSecret}`).toString("base64");
    const post = `grant_type=password&username=${encodeURIComponent(c.username)}&password=${encodeURIComponent(c.password)}`;
    return new Promise((resolve, reject) => {
      const opts = {
        hostname: "www.reddit.com",
        port: 443,
        path: "/api/v1/access_token",
        method: "POST",
        headers: {
          Authorization: `Basic ${auth}`,
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": "YOY-AI/1.0 by YOYApp",
        },
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            const json = JSON.parse(data);
            if (json.error) return reject(new Error(`Reddit auth failed: ${json.error}`));
            this._accessToken = json.access_token;
            this._tokenExpiry = Date.now() + (json.expires_in - 60) * 1000;
            resolve(json.access_token);
          } catch (e) {
            reject(new Error("Invalid Reddit auth response"));
          }
        });
      });
      req.on("error", reject);
      // W53: no default http timeout — a stalled Reddit token endpoint hung
      // _getToken() and therefore EVERY Reddit tool forever.
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Reddit auth endpoint timeout"));
      });
      req.write(post);
      req.end();
    });
  }

  async _request(method, path, body = null) {
    const token = await this._getToken();
    return new Promise((resolve, reject) => {
      const post = body ? new URLSearchParams(body).toString() : "";
      const opts = {
        hostname: "oauth.reddit.com",
        port: 443,
        path: path,
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": "YOY-AI/1.0 by YOYApp",
        },
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            if (res.statusCode === 401) return reject(new Error("Reddit: access token expired. Re-authenticate."));
            if (res.statusCode === 403) return reject(new Error("Reddit: insufficient permissions for this action."));
            const json = JSON.parse(data);
            if (json.error) return reject(new Error(`Reddit API error: ${json.message || json.error}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Reddit API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Reddit API timeout"));
      });
      if (post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      const c = this.credentials;
      if (!c?.clientId || !c?.clientSecret)
        return {
          success: false,
          message: "Client ID and Client Secret are required.",
        };
      if (!c?.username || !c?.password)
        return {
          success: false,
          message: "Username and Password are required for script-type OAuth.",
        };
      const d = await this._request("GET", "/api/v1/me");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Reddit connected: u/${d.name} (${(d.link_karma || 0) + (d.comment_karma || 0)} karma)`,
      };
    } catch (e) {
      return { success: false, message: `Reddit: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Reddit is not connected." };
    try {
      switch (toolName) {
        case "get_hot": {
          const d = await this._request("GET", `/r/${args.subreddit}/hot?limit=${args.limit || 10}`);
          return {
            success: true,
            subreddit: args.subreddit,
            posts: (d.data?.children || []).map((c) => ({
              id: c.data.id,
              title: c.data.title,
              author: c.data.author,
              score: c.data.score,
              comments: c.data.num_comments,
              url: c.data.url,
              permalink: `https://reddit.com${c.data.permalink}`,
              nsfw: c.data.over_18,
            })),
          };
        }
        case "search": {
          let q = `/search?q=${encodeURIComponent(args.query)}&sort=${args.sort || "relevance"}&limit=${args.limit || 10}`;
          if (args.subreddit)
            q = `/r/${args.subreddit}/search?q=${encodeURIComponent(args.query)}&restrict_sr=1&sort=${args.sort || "relevance"}&limit=${args.limit || 10}`;
          const d = await this._request("GET", q);
          return {
            success: true,
            results: (d.data?.children || []).map((c) => ({
              id: c.data.id,
              title: c.data.title,
              author: c.data.author,
              score: c.data.score,
              subreddit: c.data.subreddit,
              permalink: `https://reddit.com${c.data.permalink}`,
            })),
          };
        }
        case "submit_post": {
          const body = {
            sr: args.subreddit,
            title: args.title,
            kind: args.url ? "link" : "self",
            resubmit: true,
          };
          if (args.url) body.url = args.url;
          if (args.text) body.text = args.text;
          const d = await this._request("POST", "/api/submit", body);
          return {
            success: true,
            url: d.json?.data?.url,
            id: d.json?.data?.id,
          };
        }
        case "comment": {
          const d = await this._request("POST", "/api/comment", {
            thing_id: args.parentId,
            text: args.text,
          });
          return {
            success: true,
            commentId: d.json?.data?.things?.[0]?.data?.name,
          };
        }
        case "vote": {
          await this._request("POST", "/api/vote", {
            id: args.id,
            dir: args.direction,
          });
          return {
            success: true,
            message: `Voted ${args.direction === 1 ? "up" : args.direction === -1 ? "down" : "removed"} on ${args.id}`,
          };
        }
        case "get_comments": {
          const d = await this._request("GET", `/comments/${args.postId}?limit=${args.limit || 20}`);
          const comments = d[1]?.data?.children || [];
          return {
            success: true,
            comments: comments.map((c) => ({
              id: c.data.id,
              author: c.data.author,
              body: c.data.body?.slice(0, 300),
              score: c.data.score,
              createdAt: c.data.created_utc ? new Date(c.data.created_utc * 1000).toISOString() : null,
            })),
          };
        }
        case "get_profile": {
          const d = await this._request("GET", "/api/v1/me");
          return {
            success: true,
            user: {
              id: d.id,
              name: d.name,
              linkKarma: d.link_karma,
              commentKarma: d.comment_karma,
              totalKarma: d.total_karma,
              created: d.created_utc ? new Date(d.created_utc * 1000).toISOString() : null,
              premium: d.is_gold,
            },
          };
        }
        case "get_inbox": {
          const d = await this._request("GET", `/message/unread?limit=${args.limit || 10}`);
          return {
            success: true,
            messages: (d.data?.children || []).map((m) => ({
              id: m.data.id,
              subject: m.data.subject,
              body: m.data.body?.slice(0, 300),
              author: m.data.author,
              created: m.data.created_utc ? new Date(m.data.created_utc * 1000).toISOString() : null,
            })),
          };
        }
        default:
          return { error: `Unknown Reddit tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Reddit error: ${e.message}` };
    }
  }
}

module.exports = RedditConnector;
