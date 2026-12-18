// ============================================
// YOYAI Twitter / X Connector
// Auth: OAuth 2.0 Bearer Token (App-only) + OAuth 1.0a for write ops
// API: Twitter API v2
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class TwitterConnector extends BaseConnector {
  constructor() {
    super("twitter", {
      name: "Twitter / X",
      category: "social",
      authType: "apikey",
      description: "Post tweets, read timelines, search, manage DMs and analytics via Twitter API v2.",
      requiredFields: [
        {
          key: "bearerToken",
          label: "Bearer Token",
          type: "password",
          placeholder: "AAAA...",
          help: "developer.twitter.com → Your App → Keys & Tokens → Bearer Token",
        },
        {
          key: "apiKey",
          label: "API Key (Consumer)",
          type: "text",
          placeholder: "abc...",
          help: "Required for write operations (post tweets, like, retweet)",
        },
        {
          key: "apiSecret",
          label: "API Secret",
          type: "password",
          placeholder: "xyz...",
          help: "Your app's API Secret (Consumer Secret)",
        },
        {
          key: "accessToken",
          label: "Access Token",
          type: "text",
          placeholder: "12345-abc",
          help: "User Access Token from developer.twitter.com",
        },
        {
          key: "accessTokenSecret",
          label: "Access Token Secret",
          type: "password",
          placeholder: "xyz...",
          help: "User Access Token Secret",
        },
      ],
      tools: [
        {
          name: "get_me",
          description: "Get your Twitter profile.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "post_tweet",
          description: "Post a tweet.",
          parameters: {
            type: "object",
            properties: {
              text: { type: "string" },
              replyToId: {
                type: "string",
                description: "Tweet ID to reply to",
              },
            },
            required: ["text"],
          },
        },
        {
          name: "delete_tweet",
          description: "Delete a tweet by ID.",
          parameters: {
            type: "object",
            properties: { tweetId: { type: "string" } },
            required: ["tweetId"],
          },
        },
        {
          name: "like_tweet",
          description: "Like a tweet.",
          parameters: {
            type: "object",
            properties: { tweetId: { type: "string" } },
            required: ["tweetId"],
          },
        },
        {
          name: "retweet",
          description: "Retweet a tweet.",
          parameters: {
            type: "object",
            properties: { tweetId: { type: "string" } },
            required: ["tweetId"],
          },
        },
        {
          name: "search_tweets",
          description: "Search recent tweets (last 7 days, free tier).",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string" },
              maxResults: { type: "number", default: 10 },
            },
            required: ["query"],
          },
        },
        {
          name: "get_timeline",
          description: "Get home timeline (recent tweets from people you follow).",
          parameters: {
            type: "object",
            properties: { maxResults: { type: "number", default: 10 } },
            required: [],
          },
        },
        {
          name: "get_user_tweets",
          description: "Get tweets from a specific user.",
          parameters: {
            type: "object",
            properties: {
              username: { type: "string" },
              maxResults: { type: "number", default: 10 },
            },
            required: ["username"],
          },
        },
        {
          name: "get_user",
          description: "Get a Twitter user profile by user ID.",
          parameters: {
            type: "object",
            properties: { user_id: { type: "string" } },
            required: ["user_id"],
          },
        },
        {
          name: "get_user_by_username",
          description: "Get a Twitter user profile by username.",
          parameters: {
            type: "object",
            properties: { username: { type: "string" } },
            required: ["username"],
          },
        },
        {
          name: "list_followers",
          description: "List followers of a user (up to 50).",
          parameters: {
            type: "object",
            properties: { user_id: { type: "string" } },
            required: ["user_id"],
          },
        },
        {
          name: "list_following",
          description: "List accounts a user is following (up to 50).",
          parameters: {
            type: "object",
            properties: { user_id: { type: "string" } },
            required: ["user_id"],
          },
        },
        {
          name: "get_likes",
          description: "Get tweets liked by a user (up to 50).",
          parameters: {
            type: "object",
            properties: { user_id: { type: "string" } },
            required: ["user_id"],
          },
        },
      ],
    });
  }

  _bearerRequest(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "api.twitter.com",
        port: 443,
        path: `/2${path}`,
        method,
        headers: {
          Authorization: `Bearer ${this.credentials?.bearerToken || ""}`,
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
            if (res.statusCode === 401) return reject(new Error("Invalid Twitter Bearer Token."));
            if (res.statusCode === 403)
              return reject(new Error("Twitter API access forbidden. Check app permissions and plan."));
            if (res.statusCode === 429) return reject(new Error("Twitter rate limit exceeded. Try again later."));
            if (json.errors?.length)
              return reject(new Error(json.errors[0].message || json.errors[0].detail || "Twitter API error"));
            if (res.statusCode >= 400)
              return reject(new Error(`Twitter error ${res.statusCode}: ${JSON.stringify(json)}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Twitter API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Twitter API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  // OAuth 1.0a signature for write operations
  _oauth1Header(method, url, params = {}) {
    const crypto = require("crypto");
    const c = this.credentials;
    const nonce = crypto.randomBytes(16).toString("hex");
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const oauthParams = {
      oauth_consumer_key: c.apiKey,
      oauth_nonce: nonce,
      oauth_signature_method: "HMAC-SHA1",
      oauth_timestamp: timestamp,
      oauth_token: c.accessToken,
      oauth_version: "1.0",
    };
    const all = { ...params, ...oauthParams };
    const base = Object.keys(all)
      .sort()
      .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(all[k])}`)
      .join("&");
    const sigBase = `${method}&${encodeURIComponent(url)}&${encodeURIComponent(base)}`;
    const sigKey = `${encodeURIComponent(c.apiSecret)}&${encodeURIComponent(c.accessTokenSecret)}`;
    const sig = crypto.createHmac("sha1", sigKey).update(sigBase).digest("base64");
    oauthParams.oauth_signature = sig;
    const header =
      "OAuth " +
      Object.keys(oauthParams)
        .map((k) => `${encodeURIComponent(k)}="${encodeURIComponent(oauthParams[k])}"`)
        .join(", ");
    return header;
  }

  _oauth1Request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const url = `https://api.twitter.com/2${path}`;
      const post = body ? JSON.stringify(body) : "";
      const auth = this._oauth1Header(method, url);
      const opts = {
        hostname: "api.twitter.com",
        port: 443,
        path: `/2${path}`,
        method,
        headers: {
          Authorization: auth,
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
            if (json.errors?.length) return reject(new Error(json.errors[0].message || json.errors[0].detail));
            if (res.statusCode >= 400)
              return reject(new Error(`Twitter error ${res.statusCode}: ${JSON.stringify(json).slice(0, 200)}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Twitter API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Twitter API timeout"));
      });
      if (post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.bearerToken) return { success: false, message: "Bearer Token is required." };
      const d = await this._bearerRequest("GET", "/users/me?user.fields=name,username,public_metrics");
      this.connected = true;
      this._myId = d.data?.id;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Twitter/X connected: @${d.data?.username} (${d.data?.public_metrics?.followers_count?.toLocaleString() || 0} followers)`,
      };
    } catch (e) {
      return { success: false, message: `Twitter/X: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Twitter/X is not connected." };
    try {
      switch (toolName) {
        case "get_me": {
          const d = await this._bearerRequest(
            "GET",
            "/users/me?user.fields=name,username,description,public_metrics,profile_image_url",
          );
          const u = d.data;
          return {
            success: true,
            user: {
              id: u.id,
              username: u.username,
              name: u.name,
              bio: u.description,
              followers: u.public_metrics?.followers_count,
              following: u.public_metrics?.following_count,
              tweets: u.public_metrics?.tweet_count,
            },
          };
        }
        case "post_tweet": {
          const body = { text: args.text };
          if (args.replyToId) body.reply = { in_reply_to_tweet_id: args.replyToId };
          const d = await this._oauth1Request("POST", "/tweets", body);
          return {
            success: true,
            tweetId: d.data?.id,
            text: d.data?.text,
            url: `https://twitter.com/i/web/status/${d.data?.id}`,
          };
        }
        case "delete_tweet": {
          const d = await this._oauth1Request("DELETE", `/tweets/${args.tweetId}`);
          return { success: true, deleted: d.data?.deleted };
        }
        case "like_tweet": {
          const userId = this._myId || (await this._bearerRequest("GET", "/users/me")).data?.id;
          const d = await this._oauth1Request("POST", `/users/${userId}/likes`, { tweet_id: args.tweetId });
          return { success: true, liked: d.data?.liked };
        }
        case "retweet": {
          const userId = this._myId || (await this._bearerRequest("GET", "/users/me")).data?.id;
          const d = await this._oauth1Request("POST", `/users/${userId}/retweets`, { tweet_id: args.tweetId });
          return { success: true, retweeted: d.data?.retweeted };
        }
        case "search_tweets": {
          const q = encodeURIComponent(args.query);
          const d = await this._bearerRequest(
            "GET",
            `/tweets/search/recent?query=${q}&max_results=${Math.min(args.maxResults || 10, 100)}&tweet.fields=created_at,public_metrics,author_id`,
          );
          return {
            success: true,
            tweets: (d.data || []).map((t) => ({
              id: t.id,
              text: t.text,
              likes: t.public_metrics?.like_count,
              retweets: t.public_metrics?.retweet_count,
              createdAt: t.created_at,
            })),
            total: d.meta?.result_count,
          };
        }
        case "get_timeline": {
          const userId = this._myId || (await this._bearerRequest("GET", "/users/me")).data?.id;
          const d = await this._bearerRequest(
            "GET",
            `/users/${userId}/timelines/reverse_chronological?max_results=${Math.min(args.maxResults || 10, 100)}&tweet.fields=created_at,public_metrics`,
          );
          return {
            success: true,
            tweets: (d.data || []).map((t) => ({
              id: t.id,
              text: t.text.slice(0, 200),
              likes: t.public_metrics?.like_count,
              createdAt: t.created_at,
            })),
          };
        }
        case "get_user_tweets": {
          const uRes = await this._bearerRequest("GET", `/users/by/username/${args.username}`);
          const uid = uRes.data?.id;
          if (!uid) return { error: `User @${args.username} not found.` };
          const d = await this._bearerRequest(
            "GET",
            `/users/${uid}/tweets?max_results=${Math.min(args.maxResults || 10, 100)}&tweet.fields=created_at,public_metrics`,
          );
          return {
            success: true,
            username: args.username,
            tweets: (d.data || []).map((t) => ({
              id: t.id,
              text: t.text.slice(0, 280),
              likes: t.public_metrics?.like_count,
              retweets: t.public_metrics?.retweet_count,
              createdAt: t.created_at,
            })),
          };
        }
        case "get_user": {
          const d = await this._bearerRequest("GET", `/users/${args.user_id}?user.fields=description,public_metrics`);
          const u = d.data || {};
          return {
            success: true,
            user: {
              id: u.id,
              name: u.name,
              username: u.username,
              description: u.description,
              followers: u.public_metrics?.followers_count,
              following: u.public_metrics?.following_count,
              tweets: u.public_metrics?.tweet_count,
            },
          };
        }
        case "get_user_by_username": {
          const d = await this._bearerRequest(
            "GET",
            `/users/by/username/${args.username}?user.fields=description,public_metrics`,
          );
          const u = d.data || {};
          return {
            success: true,
            user: {
              id: u.id,
              name: u.name,
              username: u.username,
              description: u.description,
              followers: u.public_metrics?.followers_count,
              following: u.public_metrics?.following_count,
              tweets: u.public_metrics?.tweet_count,
            },
          };
        }
        case "list_followers": {
          const d = await this._bearerRequest(
            "GET",
            `/users/${args.user_id}/followers?max_results=50&user.fields=name,username,public_metrics`,
          );
          return {
            success: true,
            followers: (d.data || []).map((u) => ({
              id: u.id,
              name: u.name,
              username: u.username,
              followers: u.public_metrics?.followers_count,
            })),
            total: d.meta?.result_count,
          };
        }
        case "list_following": {
          const d = await this._bearerRequest(
            "GET",
            `/users/${args.user_id}/following?max_results=50&user.fields=name,username,public_metrics`,
          );
          return {
            success: true,
            following: (d.data || []).map((u) => ({
              id: u.id,
              name: u.name,
              username: u.username,
              followers: u.public_metrics?.followers_count,
            })),
            total: d.meta?.result_count,
          };
        }
        case "get_likes": {
          const d = await this._bearerRequest(
            "GET",
            `/users/${args.user_id}/liked_tweets?max_results=50&tweet.fields=created_at,public_metrics`,
          );
          return {
            success: true,
            liked_tweets: (d.data || []).map((t) => ({
              id: t.id,
              text: t.text?.slice(0, 280),
              likes: t.public_metrics?.like_count,
              retweets: t.public_metrics?.retweet_count,
              createdAt: t.created_at,
            })),
            total: d.meta?.result_count,
          };
        }
        default:
          return { error: `Unknown Twitter tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Twitter error: ${e.message}` };
    }
  }
}

module.exports = TwitterConnector;
