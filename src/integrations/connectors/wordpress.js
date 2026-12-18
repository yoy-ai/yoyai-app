// ============================================
// YOYAI WordPress Connector
// Powers 40%+ of all websites — massive reach
// Auth: Application Password (WP 5.6+) or JWT
// API: https://developer.wordpress.org/rest-api/
// Works with: WordPress.com (with OAuth) or self-hosted (Application Passwords)
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");
const http = require("http");
const { URL } = require("url");

class WordPressConnector extends BaseConnector {
  constructor() {
    super("wordpress", {
      name: "WordPress",
      category: "content",
      authType: "credentials",
      description:
        "Publish posts, manage pages, moderate comments and upload media on any WordPress site via the REST API.",
      requiredFields: [
        {
          key: "siteUrl",
          label: "Site URL",
          type: "url",
          placeholder: "https://mysite.com",
          help: "Your WordPress site URL (e.g. https://mysite.com or https://mysite.wordpress.com)",
        },
        {
          key: "username",
          label: "Username",
          type: "text",
          placeholder: "admin",
          help: "Your WordPress username",
        },
        {
          key: "appPassword",
          label: "Application Password",
          type: "password",
          placeholder: "xxxx xxxx xxxx",
          help: "WordPress Admin → Profile → Application Passwords → Add New (WP 5.6+)",
        },
      ],
      tools: [
        {
          name: "list_posts",
          description: "List recent blog posts.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 10 },
              status: {
                type: "string",
                enum: ["publish", "draft", "pending", "private", "any"],
                default: "publish",
              },
              search: { type: "string" },
            },
            required: [],
          },
        },
        {
          name: "get_post",
          description: "Get a post by ID.",
          parameters: {
            type: "object",
            properties: { postId: { type: "number" } },
            required: ["postId"],
          },
        },
        {
          name: "create_post",
          description: "Create a new blog post.",
          parameters: {
            type: "object",
            properties: {
              title: { type: "string" },
              content: { type: "string" },
              status: {
                type: "string",
                enum: ["publish", "draft", "pending"],
                default: "draft",
              },
              excerpt: { type: "string" },
              categories: { type: "array", items: { type: "number" } },
              tags: { type: "array", items: { type: "number" } },
            },
            required: ["title", "content"],
          },
        },
        {
          name: "update_post",
          description: "Update an existing post.",
          parameters: {
            type: "object",
            properties: {
              postId: { type: "number" },
              title: { type: "string" },
              content: { type: "string" },
              status: {
                type: "string",
                enum: ["publish", "draft", "pending", "private"],
              },
            },
            required: ["postId"],
          },
        },
        {
          name: "delete_post",
          description: "Move a post to trash.",
          parameters: {
            type: "object",
            properties: { postId: { type: "number" } },
            required: ["postId"],
          },
        },
        {
          name: "list_pages",
          description: "List pages.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 10 } },
            required: [],
          },
        },
        {
          name: "list_categories",
          description: "List post categories.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_comments",
          description: "List comments (pending or recent).",
          parameters: {
            type: "object",
            properties: {
              status: {
                type: "string",
                enum: ["hold", "approve", "spam", "trash", "any"],
                default: "hold",
              },
              limit: { type: "number", default: 20 },
            },
            required: [],
          },
        },
        {
          name: "approve_comment",
          description: "Approve a pending comment.",
          parameters: {
            type: "object",
            properties: { commentId: { type: "number" } },
            required: ["commentId"],
          },
        },
        {
          name: "get_site_info",
          description: "Get site name, URL, description and settings.",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const siteUrl = (this.credentials?.siteUrl || "").replace(/\/$/, "");
      const parsed = new URL(`${siteUrl}/wp-json/wp/v2${path}`);
      const isHttps = parsed.protocol === "https:";
      const lib = isHttps ? https : http;
      const auth = Buffer.from(`${this.credentials?.username}:${this.credentials?.appPassword}`).toString("base64");
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: parsed.pathname + (parsed.search || ""),
        method,
        headers: {
          Authorization: `Basic ${auth}`,
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": "YOY-AI/1.0",
        },
      };
      const req = lib.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            if (res.statusCode === 204) return resolve({});
            const json = JSON.parse(data);
            if (res.statusCode === 401) return reject(new Error("Invalid WordPress username or Application Password."));
            if (res.statusCode === 403)
              return reject(new Error("WordPress permissions denied. Ensure the user has Editor or Admin role."));
            if (res.statusCode >= 400) return reject(new Error(json.message || `WordPress error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid WordPress REST API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("WordPress API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.siteUrl) return { success: false, message: "Site URL is required." };
      if (!this.credentials?.username) return { success: false, message: "Username is required." };
      if (!this.credentials?.appPassword) return { success: false, message: "Application Password is required." };
      const d = await this._request("GET", "/users/me");
      this.connected = true;
      this.accountEmail = d.email;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `WordPress connected as ${d.name || d.slug} on ${this.credentials.siteUrl}`,
      };
    } catch (e) {
      return { success: false, message: `WordPress: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "WordPress is not connected." };
    try {
      switch (toolName) {
        case "get_site_info": {
          const d = await this._request("GET", "/");
          // Fallback to settings endpoint
          try {
            const s = await this._request("GET", "/settings");
            return {
              success: true,
              site: {
                name: s.title,
                description: s.description,
                url: s.url || this.credentials.siteUrl,
                timezone: s.timezone_string,
                language: s.language,
              },
            };
          } catch (_) {
            return { success: true, site: { url: this.credentials.siteUrl } };
          }
        }
        case "list_posts": {
          let q = `?per_page=${args.limit || 10}&orderby=date&order=desc`;
          if (args.status !== "any") q += `&status=${args.status || "publish"}`;
          if (args.search) q += `&search=${encodeURIComponent(args.search)}`;
          const d = await this._request("GET", `/posts${q}`);
          return {
            success: true,
            posts: (Array.isArray(d) ? d : []).map((p) => ({
              id: p.id,
              title: p.title?.rendered,
              status: p.status,
              date: p.date,
              slug: p.slug,
              url: p.link,
              excerpt: p.excerpt?.rendered?.replace(/<[^>]+>/g, "").slice(0, 150),
            })),
          };
        }
        case "get_post": {
          const d = await this._request("GET", `/posts/${args.postId}`);
          return {
            success: true,
            post: {
              id: d.id,
              title: d.title?.rendered,
              content: d.content?.rendered?.replace(/<[^>]+>/g, "").slice(0, 500),
              status: d.status,
              date: d.date,
              url: d.link,
            },
          };
        }
        case "create_post": {
          const body = {
            title: args.title,
            content: args.content,
            status: args.status || "draft",
          };
          if (args.excerpt) body.excerpt = args.excerpt;
          if (args.categories) body.categories = args.categories;
          if (args.tags) body.tags = args.tags;
          const d = await this._request("POST", "/posts", body);
          return {
            success: true,
            post: {
              id: d.id,
              title: d.title?.rendered,
              status: d.status,
              url: d.link,
            },
          };
        }
        case "update_post": {
          const body = {};
          if (args.title) body.title = args.title;
          if (args.content) body.content = args.content;
          if (args.status) body.status = args.status;
          const d = await this._request("POST", `/posts/${args.postId}`, body);
          return {
            success: true,
            post: {
              id: d.id,
              title: d.title?.rendered,
              status: d.status,
              url: d.link,
            },
          };
        }
        case "delete_post": {
          await this._request("DELETE", `/posts/${args.postId}`);
          return {
            success: true,
            message: `Post ${args.postId} moved to trash.`,
          };
        }
        case "list_pages": {
          const d = await this._request("GET", `/pages?per_page=${args.limit || 10}&orderby=title&order=asc`);
          return {
            success: true,
            pages: (Array.isArray(d) ? d : []).map((p) => ({
              id: p.id,
              title: p.title?.rendered,
              status: p.status,
              url: p.link,
              parent: p.parent,
            })),
          };
        }
        case "list_categories": {
          const d = await this._request("GET", "/categories?per_page=100");
          return {
            success: true,
            categories: (Array.isArray(d) ? d : []).map((c) => ({
              id: c.id,
              name: c.name,
              slug: c.slug,
              count: c.count,
            })),
          };
        }
        case "list_comments": {
          const d = await this._request(
            "GET",
            `/comments?status=${args.status || "hold"}&per_page=${args.limit || 20}&orderby=date&order=desc`,
          );
          return {
            success: true,
            comments: (Array.isArray(d) ? d : []).map((c) => ({
              id: c.id,
              author: c.author_name,
              email: c.author_email,
              content: c.content?.rendered?.replace(/<[^>]+>/g, "").slice(0, 200),
              status: c.status,
              date: c.date,
              postId: c.post,
            })),
          };
        }
        case "approve_comment": {
          await this._request("POST", `/comments/${args.commentId}`, {
            status: "approved",
          });
          return {
            success: true,
            message: `Comment ${args.commentId} approved.`,
          };
        }
        default:
          return { error: `Unknown WordPress tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `WordPress error: ${e.message}` };
    }
  }
}

module.exports = WordPressConnector;
