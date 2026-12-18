// ============================================
// YOYAI Cloudflare Connector
// CDN, DNS, security and edge networking
// Auth: API Token (preferred) or Global API Key
// API: https://developers.cloudflare.com/api
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class CloudflareConnector extends BaseConnector {
  constructor() {
    super("cloudflare", {
      name: "Cloudflare",
      category: "developer",
      authType: "apikey",
      description: "Manage DNS records, zones, page rules, security settings and analytics via Cloudflare API.",
      requiredFields: [
        {
          key: "apiToken",
          label: "API Token",
          type: "password",
          placeholder: "xxx...",
          help: 'dash.cloudflare.com → My Profile → API Tokens → Create Token. Use "Edit zone DNS" template for DNS management, or "All zones" for full access.',
        },
      ],
      tools: [
        {
          name: "list_zones",
          description: "List all Cloudflare zones (domains).",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 20 } },
            required: [],
          },
        },
        {
          name: "get_zone",
          description: "Get zone details including status and nameservers.",
          parameters: {
            type: "object",
            properties: { zoneId: { type: "string" } },
            required: ["zoneId"],
          },
        },
        {
          name: "list_dns_records",
          description: "List DNS records for a zone.",
          parameters: {
            type: "object",
            properties: {
              zoneId: { type: "string" },
              type: {
                type: "string",
                enum: ["A", "AAAA", "CNAME", "MX", "TXT", "NS", "all"],
                default: "all",
              },
            },
            required: ["zoneId"],
          },
        },
        {
          name: "add_dns_record",
          description: "Add a DNS record.",
          parameters: {
            type: "object",
            properties: {
              zoneId: { type: "string" },
              type: {
                type: "string",
                enum: ["A", "AAAA", "CNAME", "MX", "TXT", "NS"],
              },
              name: { type: "string" },
              content: { type: "string" },
              ttl: {
                type: "number",
                default: 1,
                description: "TTL in seconds; 1 = auto",
              },
              proxied: { type: "boolean", default: false },
            },
            required: ["zoneId", "type", "name", "content"],
          },
        },
        {
          name: "update_dns_record",
          description: "Update an existing DNS record.",
          parameters: {
            type: "object",
            properties: {
              zoneId: { type: "string" },
              recordId: { type: "string" },
              content: { type: "string" },
              proxied: { type: "boolean" },
              ttl: { type: "number" },
            },
            required: ["zoneId", "recordId", "content"],
          },
        },
        {
          name: "delete_dns_record",
          description: "Delete a DNS record.",
          parameters: {
            type: "object",
            properties: {
              zoneId: { type: "string" },
              recordId: { type: "string" },
            },
            required: ["zoneId", "recordId"],
          },
        },
        {
          name: "purge_cache",
          description: "Purge the Cloudflare cache for a zone (all files or specific URLs).",
          parameters: {
            type: "object",
            properties: {
              zoneId: { type: "string" },
              purgeAll: { type: "boolean", default: false },
              files: {
                type: "array",
                items: { type: "string" },
                description: "Specific URLs to purge",
              },
            },
            required: ["zoneId"],
          },
        },
        {
          name: "get_analytics",
          description: "Get zone traffic analytics (requests, bandwidth, threats).",
          parameters: {
            type: "object",
            properties: {
              zoneId: { type: "string" },
              since: {
                type: "string",
                description: "ISO timestamp or relative like -1440 (minutes)",
              },
            },
            required: ["zoneId"],
          },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "api.cloudflare.com",
        port: 443,
        path: `/client/v4${path}`,
        method,
        headers: {
          Authorization: `Bearer ${this.credentials?.apiToken || ""}`,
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
            if (!json.success) {
              const msg = json.errors?.[0]?.message || `Cloudflare error`;
              if (msg.includes("authentication") || msg.includes("10000"))
                return reject(new Error("Invalid Cloudflare API token."));
              return reject(new Error(msg));
            }
            resolve(json.result);
          } catch (e) {
            reject(new Error("Invalid Cloudflare API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Cloudflare API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiToken) return { success: false, message: "API Token is required." };
      const d = await this._request("GET", "/user/tokens/verify");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Cloudflare connected. Token status: ${d.status}`,
      };
    } catch (e) {
      return { success: false, message: `Cloudflare: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Cloudflare is not connected." };
    try {
      switch (toolName) {
        case "list_zones": {
          const d = await this._request("GET", `/zones?per_page=${args.limit || 20}`);
          return {
            success: true,
            zones: (d || []).map((z) => ({
              id: z.id,
              name: z.name,
              status: z.status,
              nameservers: z.name_servers,
              plan: z.plan?.name,
            })),
          };
        }
        case "get_zone": {
          const d = await this._request("GET", `/zones/${args.zoneId}`);
          return {
            success: true,
            zone: {
              id: d.id,
              name: d.name,
              status: d.status,
              nameservers: d.name_servers,
              plan: d.plan?.name,
              originalNameservers: d.original_name_servers,
            },
          };
        }
        case "list_dns_records": {
          const q = args.type && args.type !== "all" ? `?type=${args.type}` : "";
          const d = await this._request("GET", `/zones/${args.zoneId}/dns_records${q}`);
          return {
            success: true,
            records: (d || []).map((r) => ({
              id: r.id,
              type: r.type,
              name: r.name,
              content: r.content,
              ttl: r.ttl,
              proxied: r.proxied,
            })),
          };
        }
        case "add_dns_record": {
          const body = {
            type: args.type,
            name: args.name,
            content: args.content,
            ttl: args.ttl || 1,
            proxied: !!args.proxied,
          };
          const d = await this._request("POST", `/zones/${args.zoneId}/dns_records`, body);
          return {
            success: true,
            record: {
              id: d.id,
              type: d.type,
              name: d.name,
              content: d.content,
            },
            message: `DNS record added.`,
          };
        }
        case "update_dns_record": {
          const existing = await this._request("GET", `/zones/${args.zoneId}/dns_records/${args.recordId}`);
          const body = {
            type: existing.type,
            name: existing.name,
            content: args.content,
            ttl: args.ttl || existing.ttl,
            proxied: args.proxied !== undefined ? args.proxied : existing.proxied,
          };
          const d = await this._request("PUT", `/zones/${args.zoneId}/dns_records/${args.recordId}`, body);
          return {
            success: true,
            record: {
              id: d.id,
              type: d.type,
              name: d.name,
              content: d.content,
            },
            message: "DNS record updated.",
          };
        }
        case "delete_dns_record": {
          await this._request("DELETE", `/zones/${args.zoneId}/dns_records/${args.recordId}`);
          return {
            success: true,
            message: `DNS record ${args.recordId} deleted.`,
          };
        }
        case "purge_cache": {
          const body = args.purgeAll ? { purge_everything: true } : { files: args.files };
          await this._request("POST", `/zones/${args.zoneId}/purge_cache`, body);
          return {
            success: true,
            message: args.purgeAll
              ? `Full cache purged for zone ${args.zoneId}.`
              : `${(args.files || []).length} URL(s) purged.`,
          };
        }
        case "get_analytics": {
          const since = args.since || "-1440";
          const d = await this._request("GET", `/zones/${args.zoneId}/analytics/dashboard?since=${since}&until=0`);
          const t = d?.totals;
          return {
            success: true,
            totals: {
              requests: t?.requests?.all,
              cached: t?.requests?.cached,
              bandwidth: `${((t?.bandwidth?.all || 0) / 1048576).toFixed(1)} MB`,
              threats: t?.threats?.all,
              uniques: t?.uniques?.all,
            },
          };
        }
        default:
          return { error: `Unknown Cloudflare tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Cloudflare error: ${e.message}` };
    }
  }
}

module.exports = CloudflareConnector;
