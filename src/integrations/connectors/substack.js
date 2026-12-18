// ============================================
// YOYAI Substack Connector
// Newsletter publishing for independent writers
// Auth: Cookie-based session (no official API yet)
// Uses Substack's internal API endpoints
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class SubstackConnector extends BaseConnector {
  constructor() {
    super("substack", {
      name: "Substack",
      category: "content",
      authType: "apikey",
      description:
        "Read posts, subscriber counts and stats from your Substack newsletter. Note: Substack has no official public API — uses internal endpoints that may change.",
      requiredFields: [
        {
          key: "publicationUrl",
          label: "Publication URL",
          type: "text",
          placeholder: "yourname.substack.com",
          help: "Your Substack subdomain e.g. mattnewton.substack.com",
        },
        {
          key: "cookie",
          label: "Session Cookie",
          type: "password",
          placeholder: "substack.sid=xxx...",
          help: 'Browser DevTools → Application → Cookies → substack.com → copy "substack.sid" cookie value. Required for private stats.',
        },
      ],
      tools: [
        {
          name: "list_posts",
          description: "List published posts.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 10 },
              type: {
                type: "string",
                enum: ["post", "podcast", "thread", "newsletter"],
                default: "post",
              },
            },
            required: [],
          },
        },
        {
          name: "get_post",
          description: "Get a post by slug.",
          parameters: {
            type: "object",
            properties: { slug: { type: "string" } },
            required: ["slug"],
          },
        },
        {
          name: "get_publication",
          description: "Get publication info (name, description, subscriber count).",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "search_posts",
          description: "Search posts by keyword.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string" },
              limit: { type: "number", default: 10 },
            },
            required: ["query"],
          },
        },
      ],
    });
  }

  _host() {
    const url = this.credentials?.publicationUrl || "";
    return url.replace(/^https?:\/\//, "").replace(/\/$/, "");
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: this._host(),
        port: 443,
        path,
        method,
        headers: {
          Cookie: `substack.sid=${this.credentials?.cookie || ""}`,
          "Content-Type": "application/json",
          "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) YOY-AI/1.0",
          Accept: "application/json",
        },
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            if (res.statusCode === 401)
              return reject(new Error("Substack: Not authenticated. Check your session cookie."));
            if (res.statusCode === 404)
              return reject(new Error("Substack publication not found. Check your publication URL."));
            if (res.statusCode >= 400) return reject(new Error(`Substack error ${res.statusCode}`));
            const json = JSON.parse(data);
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Substack API response — the internal API may have changed."));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Substack request timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.publicationUrl) return { success: false, message: "Publication URL is required." };
      const d = await this._request("GET", "/api/v1/publication");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Substack connected: "${d.name}" — ${(d.subscriber_count || 0).toLocaleString()} subscribers`,
      };
    } catch (e) {
      return { success: false, message: `Substack: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Substack is not connected." };
    try {
      switch (toolName) {
        case "list_posts": {
          const d = await this._request("GET", `/api/v1/posts?limit=${args.limit || 10}&type=${args.type || "post"}`);
          return {
            success: true,
            posts: (d || []).map((p) => ({
              id: p.id,
              title: p.title,
              slug: p.slug,
              subtitle: p.subtitle,
              publishedAt: p.post_date,
              audienceType: p.audience,
              paidSubscribersOnly: p.should_send_email_for_paid,
              totalViews: p.web_view_count,
              reactions: p.reactions?.["❤"] || 0,
              comments: p.comment_count,
            })),
          };
        }
        case "get_post": {
          const d = await this._request("GET", `/api/v1/posts/${args.slug}`);
          return {
            success: true,
            post: {
              id: d.id,
              title: d.title,
              subtitle: d.subtitle,
              slug: d.slug,
              publishedAt: d.post_date,
              bodyText: d.truncated_body_text?.slice(0, 500) || "[body text truncated]",
              totalViews: d.web_view_count,
              comments: d.comment_count,
              url: `https://${this._host()}/p/${d.slug}`,
            },
          };
        }
        case "get_publication": {
          const d = await this._request("GET", "/api/v1/publication");
          return {
            success: true,
            publication: {
              name: d.name,
              description: d.description?.slice(0, 300),
              subscribers: d.subscriber_count,
              url: d.custom_domain || `https://${this._host()}`,
              logo: d.logo_url,
              founder: d.author_name,
            },
          };
        }
        case "search_posts": {
          const q = encodeURIComponent(args.query);
          const d = await this._request("GET", `/api/v1/posts?query=${q}&limit=${args.limit || 10}`);
          return {
            success: true,
            results: (d || []).map((p) => ({
              id: p.id,
              title: p.title,
              slug: p.slug,
              publishedAt: p.post_date,
              url: `https://${this._host()}/p/${p.slug}`,
            })),
          };
        }
        default:
          return { error: `Unknown Substack tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Substack error: ${e.message}` };
    }
  }
}

module.exports = SubstackConnector;
