// ============================================
// YOYAI Sentry Connector
// Error monitoring & performance tracking
// Auth: Auth Token (sentry.io → Settings → Auth Tokens)
// API: https://docs.sentry.io/api/
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class SentryConnector extends BaseConnector {
  constructor() {
    super("sentry", {
      name: "Sentry",
      category: "developer",
      authType: "apikey",
      description: "Monitor errors, exceptions and performance issues across your apps via Sentry REST API.",
      requiredFields: [
        {
          key: "authToken",
          label: "Auth Token",
          type: "password",
          placeholder: "sntrys_...",
          help: "sentry.io → Settings → Auth Tokens → Create New Token (scopes: project:read, event:read, org:read)",
        },
        {
          key: "orgSlug",
          label: "Organisation Slug",
          type: "text",
          placeholder: "my-org",
          help: "Found in your Sentry org URL: sentry.io/organizations/YOUR-SLUG/",
        },
        {
          key: "baseUrl",
          label: "Self-hosted URL (optional)",
          type: "url",
          placeholder: "https://sentry.io",
          help: "Leave blank for sentry.io. Enter your self-hosted Sentry URL if applicable.",
        },
      ],
      tools: [
        {
          name: "list_projects",
          description: "List all Sentry projects.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_issues",
          description: "List recent issues/errors in a project.",
          parameters: {
            type: "object",
            properties: {
              projectSlug: { type: "string" },
              query: { type: "string", default: "is:unresolved" },
              limit: { type: "number", default: 25 },
            },
            required: ["projectSlug"],
          },
        },
        {
          name: "get_issue",
          description: "Get full details of a specific Sentry issue.",
          parameters: {
            type: "object",
            properties: { issueId: { type: "string" } },
            required: ["issueId"],
          },
        },
        {
          name: "resolve_issue",
          description: "Mark a Sentry issue as resolved.",
          parameters: {
            type: "object",
            properties: { issueId: { type: "string" } },
            required: ["issueId"],
          },
        },
        {
          name: "ignore_issue",
          description: "Ignore/mute a Sentry issue.",
          parameters: {
            type: "object",
            properties: { issueId: { type: "string" } },
            required: ["issueId"],
          },
        },
        {
          name: "list_events",
          description: "List individual error events for an issue.",
          parameters: {
            type: "object",
            properties: {
              issueId: { type: "string" },
              limit: { type: "number", default: 10 },
            },
            required: ["issueId"],
          },
        },
        {
          name: "get_stats",
          description: "Get error count statistics for a project.",
          parameters: {
            type: "object",
            properties: {
              projectSlug: { type: "string" },
              resolution: {
                type: "string",
                enum: ["10s", "1h", "1d"],
                default: "1d",
              },
            },
            required: ["projectSlug"],
          },
        },
        {
          name: "list_releases",
          description: "List releases for a project.",
          parameters: {
            type: "object",
            properties: {
              projectSlug: { type: "string" },
              limit: { type: "number", default: 10 },
            },
            required: ["projectSlug"],
          },
        },
      ],
    });
  }

  _base() {
    return (this.credentials?.baseUrl || "https://sentry.io").replace(/\/$/, "");
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const base = this._base();
      const url = new URL(`${base}/api/0${path}`);
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: url.hostname,
        port: url.port || 443,
        path: url.pathname + (url.search || ""),
        method,
        headers: {
          Authorization: `Bearer ${this.credentials?.authToken || ""}`,
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": "YOY-AI/1.0",
        },
      };
      const lib = url.protocol === "https:" ? https : require("http");
      const req = lib.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            if (res.statusCode === 204) return resolve({});
            const json = JSON.parse(data);
            if (res.statusCode === 401 || res.statusCode === 403)
              return reject(
                new Error("Invalid or insufficient Sentry token. Ensure scopes: project:read, event:read, org:read."),
              );
            if (res.statusCode === 404) return reject(new Error(`Sentry resource not found: ${path}`));
            if (res.statusCode >= 400) return reject(new Error(json.detail || `Sentry API error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Sentry API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Sentry API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.authToken) return { success: false, message: "Auth Token is required." };
      if (!this.credentials?.orgSlug) return { success: false, message: "Organisation Slug is required." };
      const d = await this._request("GET", `/organizations/${this.credentials.orgSlug}/`);
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Sentry connected to organisation "${d.name || this.credentials.orgSlug}"`,
      };
    } catch (e) {
      return { success: false, message: `Sentry: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Sentry is not connected." };
    const org = this.credentials.orgSlug;
    try {
      switch (toolName) {
        case "list_projects": {
          const d = await this._request("GET", `/organizations/${org}/projects/`);
          return {
            success: true,
            projects: (Array.isArray(d) ? d : []).map((p) => ({
              id: p.id,
              slug: p.slug,
              name: p.name,
              platform: p.platform,
              status: p.status,
            })),
          };
        }
        case "list_issues": {
          const q = encodeURIComponent(args.query || "is:unresolved");
          const d = await this._request(
            "GET",
            `/projects/${org}/${args.projectSlug}/issues/?query=${q}&limit=${args.limit || 25}`,
          );
          return {
            success: true,
            issues: (Array.isArray(d) ? d : []).map((i) => ({
              id: i.id,
              title: i.title,
              culprit: i.culprit,
              status: i.status,
              count: i.count,
              firstSeen: i.firstSeen,
              lastSeen: i.lastSeen,
              level: i.level,
            })),
          };
        }
        case "get_issue": {
          const d = await this._request("GET", `/issues/${args.issueId}/`);
          return {
            success: true,
            issue: {
              id: d.id,
              title: d.title,
              culprit: d.culprit,
              status: d.status,
              count: d.count,
              userCount: d.userCount,
              firstSeen: d.firstSeen,
              lastSeen: d.lastSeen,
              level: d.level,
              permalink: d.permalink,
            },
          };
        }
        case "resolve_issue": {
          await this._request("PUT", `/issues/${args.issueId}/`, {
            status: "resolved",
          });
          return {
            success: true,
            message: `Issue ${args.issueId} marked as resolved.`,
          };
        }
        case "ignore_issue": {
          await this._request("PUT", `/issues/${args.issueId}/`, {
            status: "ignored",
          });
          return { success: true, message: `Issue ${args.issueId} ignored.` };
        }
        case "list_events": {
          const d = await this._request("GET", `/issues/${args.issueId}/events/?limit=${args.limit || 10}`);
          return {
            success: true,
            events: (Array.isArray(d) ? d : []).map((e) => ({
              id: e.id,
              dateCreated: e.dateCreated,
              message: e.message,
              platform: e.platform,
              type: e.type,
            })),
          };
        }
        case "get_stats": {
          const d = await this._request(
            "GET",
            `/projects/${org}/${args.projectSlug}/stats/?resolution=${args.resolution || "1d"}`,
          );
          return { success: true, stats: Array.isArray(d) ? d : [] };
        }
        case "list_releases": {
          const d = await this._request(
            "GET",
            `/projects/${org}/${args.projectSlug}/releases/?per_page=${args.limit || 10}`,
          );
          return {
            success: true,
            releases: (Array.isArray(d) ? d : []).map((r) => ({
              version: r.version,
              dateCreated: r.dateCreated,
              dateReleased: r.dateReleased,
              newGroups: r.newGroups,
              firstEvent: r.firstEvent,
              lastEvent: r.lastEvent,
            })),
          };
        }
        default:
          return { error: `Unknown Sentry tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Sentry error: ${e.message}` };
    }
  }
}

module.exports = SentryConnector;
