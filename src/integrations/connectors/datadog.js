// ============================================
// YOYAI Datadog Connector
// Infrastructure monitoring, metrics, logs, alerts
// Auth: API Key + Application Key
// API: https://docs.datadoghq.com/api/latest/
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class DatadogConnector extends BaseConnector {
  constructor() {
    super("datadog", {
      name: "Datadog",
      category: "developer",
      authType: "apikey",
      description: "Monitor infrastructure metrics, query logs, manage monitors and dashboards in Datadog.",
      requiredFields: [
        {
          key: "apiKey",
          label: "API Key",
          type: "password",
          placeholder: "abc123...",
          help: "Datadog → Organization Settings → API Keys → Create Key.",
        },
        {
          key: "appKey",
          label: "Application Key",
          type: "password",
          placeholder: "def456...",
          help: "Datadog → Organization Settings → Application Keys → Create Key. Needed for most read/write operations.",
        },
        {
          key: "site",
          label: "Datadog Site",
          type: "text",
          placeholder: "datadoghq.com",
          help: "Your Datadog site: datadoghq.com (US1), datadoghq.eu (EU), us3.datadoghq.com, etc.",
        },
      ],
      tools: [
        {
          name: "list_monitors",
          description: "List all monitors (alerts).",
          parameters: {
            type: "object",
            properties: {
              query: {
                type: "string",
                description: "Filter monitors by name or tag",
              },
              withDowntimes: { type: "boolean", default: false },
            },
            required: [],
          },
        },
        {
          name: "get_monitor",
          description: "Get monitor details and current status.",
          parameters: {
            type: "object",
            properties: { monitorId: { type: "number" } },
            required: ["monitorId"],
          },
        },
        {
          name: "mute_monitor",
          description: "Mute a monitor for a specified duration.",
          parameters: {
            type: "object",
            properties: {
              monitorId: { type: "number" },
              end: {
                type: "string",
                description: "Unix timestamp when mute expires. Leave empty for indefinite.",
              },
            },
            required: ["monitorId"],
          },
        },
        {
          name: "query_metrics",
          description: "Query time series metrics.",
          parameters: {
            type: "object",
            properties: {
              query: {
                type: "string",
                description: "Datadog metric query e.g. avg:system.cpu.user{*}",
              },
              from: {
                type: "number",
                description: "Unix timestamp start (default: 1 hour ago)",
              },
              to: {
                type: "number",
                description: "Unix timestamp end (default: now)",
              },
            },
            required: ["query"],
          },
        },
        {
          name: "search_logs",
          description: "Search log events.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string" },
              from: {
                type: "string",
                description: "Relative time e.g. now-15m or ISO datetime",
              },
              to: {
                type: "string",
                description: "Relative time or ISO datetime",
              },
              limit: { type: "number", default: 25 },
            },
            required: ["query"],
          },
        },
        {
          name: "list_dashboards",
          description: "List all dashboards.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_events",
          description: "List infrastructure events.",
          parameters: {
            type: "object",
            properties: {
              start: { type: "number", description: "Unix timestamp" },
              end: { type: "number", description: "Unix timestamp" },
              priority: { type: "string", enum: ["normal", "low"] },
              tags: { type: "string", description: "Comma-separated tags" },
            },
            required: [],
          },
        },
        {
          name: "create_event",
          description: "Post a custom event to the Datadog event stream.",
          parameters: {
            type: "object",
            properties: {
              title: { type: "string" },
              text: { type: "string" },
              tags: { type: "array", items: { type: "string" } },
              priority: {
                type: "string",
                enum: ["normal", "low"],
                default: "normal",
              },
              alertType: {
                type: "string",
                enum: ["error", "warning", "info", "success"],
                default: "info",
              },
            },
            required: ["title", "text"],
          },
        },
      ],
    });
  }

  _host() {
    return (this.credentials?.site || "datadoghq.com").replace(/^https?:\/\//, "").replace(/\/$/, "");
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: `api.${this._host()}`,
        port: 443,
        path,
        method,
        headers: {
          "DD-API-KEY": this.credentials?.apiKey || "",
          "DD-APPLICATION-KEY": this.credentials?.appKey || "",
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
            if (res.statusCode === 403) return reject(new Error("Invalid Datadog API key or Application key."));
            if (res.statusCode >= 400)
              return reject(new Error(json.errors?.[0] || json.error?.message || `Datadog error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Datadog API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(20000, () => {
        req.destroy();
        reject(new Error("Datadog API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiKey) return { success: false, message: "API Key is required." };
      if (!this.credentials?.appKey) return { success: false, message: "Application Key is required." };
      const d = await this._request("GET", "/api/v1/validate");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Datadog connected (${this._host()}). API key valid.`,
      };
    } catch (e) {
      return { success: false, message: `Datadog: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Datadog is not connected." };
    try {
      switch (toolName) {
        case "list_monitors": {
          let q = "/api/v1/monitor?with_downtimes=false";
          if (args.query) q += `&name=${encodeURIComponent(args.query)}`;
          const d = await this._request("GET", q);
          return {
            success: true,
            monitors: (Array.isArray(d) ? d : []).slice(0, 50).map((m) => ({
              id: m.id,
              name: m.name,
              type: m.type,
              status: m.overall_state,
              tags: m.tags,
              modified: m.modified,
            })),
          };
        }
        case "get_monitor": {
          const d = await this._request("GET", `/api/v1/monitor/${args.monitorId}`);
          return {
            success: true,
            monitor: {
              id: d.id,
              name: d.name,
              type: d.type,
              status: d.overall_state,
              query: d.query,
              message: d.message,
              tags: d.tags,
              creator: d.creator?.name,
            },
          };
        }
        case "mute_monitor": {
          const body = args.end ? { end: args.end } : {};
          await this._request("POST", `/api/v1/monitor/${args.monitorId}/mute`, body);
          return {
            success: true,
            message: `Monitor ${args.monitorId} muted${args.end ? " until " + new Date(args.end * 1000).toISOString() : " indefinitely"}.`,
          };
        }
        case "query_metrics": {
          const now = Math.floor(Date.now() / 1000);
          const from = args.from || now - 3600;
          const to = args.to || now;
          const d = await this._request(
            "GET",
            `/api/v1/query?query=${encodeURIComponent(args.query)}&from=${from}&to=${to}`,
          );
          return {
            success: true,
            status: d.status,
            series: (d.series || []).map((s) => ({
              metric: s.metric,
              scope: s.scope,
              pointCount: s.pointlist?.length,
              start: s.start,
              end: s.end,
              lastValue: s.pointlist?.slice(-1)[0]?.[1],
            })),
          };
        }
        case "search_logs": {
          const now = new Date();
          const body = {
            filter: {
              query: args.query,
              from: args.from || "now-15m",
              to: args.to || "now",
            },
            sort: "timestamp",
            page: { limit: args.limit || 25 },
          };
          const d = await this._request("POST", "/api/v2/logs/events/search", body);
          return {
            success: true,
            count: d.meta?.page?.total || d.data?.length || 0,
            logs: (d.data || []).map((l) => ({
              id: l.id,
              timestamp: l.attributes?.timestamp,
              status: l.attributes?.status,
              service: l.attributes?.service,
              message: l.attributes?.message?.slice(0, 200),
              host: l.attributes?.host,
            })),
          };
        }
        case "list_dashboards": {
          const d = await this._request("GET", "/api/v1/dashboard");
          return {
            success: true,
            dashboards: (d.dashboards || []).map((dash) => ({
              id: dash.id,
              title: dash.title,
              url: `https://app.${this._host()}/dashboard/${dash.id}`,
              author: dash.author_handle,
              modified: dash.modified_at,
            })),
          };
        }
        case "list_events": {
          const now = Math.floor(Date.now() / 1000);
          const start = args.start || now - 86400;
          const end = args.end || now;
          let q = `/api/v1/events?start=${start}&end=${end}`;
          if (args.priority) q += `&priority=${args.priority}`;
          if (args.tags) q += `&tags=${encodeURIComponent(args.tags)}`;
          const d = await this._request("GET", q);
          return {
            success: true,
            events: (d.events || []).slice(0, 30).map((e) => ({
              id: e.id,
              title: e.title,
              text: e.text?.slice(0, 150),
              dateHappened: e.date_happened,
              priority: e.priority,
              tags: e.tags,
            })),
          };
        }
        case "create_event": {
          const body = {
            title: args.title,
            text: args.text,
            tags: args.tags,
            priority: args.priority || "normal",
            alert_type: args.alertType || "info",
          };
          const d = await this._request("POST", "/api/v1/events", body);
          return {
            success: true,
            eventId: d.event?.id,
            status: d.status,
            message: "Event posted to Datadog.",
          };
        }
        default:
          return { error: `Unknown Datadog tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Datadog error: ${e.message}` };
    }
  }
}

module.exports = DatadogConnector;
