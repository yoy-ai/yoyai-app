// ============================================
// YOYAI Mixpanel Connector
// Event analytics + user behaviour
// Auth: Service Account (username + secret)
// API: https://developer.mixpanel.com/reference
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class MixpanelConnector extends BaseConnector {
  constructor() {
    super("mixpanel", {
      name: "Mixpanel",
      category: "analytics",
      authType: "apikey",
      description: "Query events, funnels, user profiles and retention reports in Mixpanel.",
      requiredFields: [
        {
          key: "serviceAccountUsername",
          label: "Service Account Username",
          type: "text",
          placeholder: "user@serviceaccount.mixpanel.com",
          help: "Mixpanel → Organization Settings → Service Accounts → Create Service Account",
        },
        {
          key: "serviceAccountSecret",
          label: "Service Account Secret",
          type: "password",
          placeholder: "xxx...",
          help: "The secret shown when you created the service account",
        },
        {
          key: "projectId",
          label: "Project ID",
          type: "text",
          placeholder: "1234567",
          help: "Mixpanel → Project Settings → Project ID",
        },
      ],
      tools: [
        {
          name: "get_events",
          description: "Get event totals over a date range.",
          parameters: {
            type: "object",
            properties: {
              event: {
                type: "array",
                items: { type: "string" },
                description: "Event names to query",
              },
              fromDate: { type: "string", description: "YYYY-MM-DD" },
              toDate: { type: "string", description: "YYYY-MM-DD" },
              unit: {
                type: "string",
                enum: ["day", "week", "month"],
                default: "day",
              },
            },
            required: ["event", "fromDate", "toDate"],
          },
        },
        {
          name: "get_top_events",
          description: "Get the top events by volume for a date range.",
          parameters: {
            type: "object",
            properties: {
              fromDate: { type: "string" },
              toDate: { type: "string" },
              limit: { type: "number", default: 10 },
            },
            required: ["fromDate", "toDate"],
          },
        },
        {
          name: "get_funnel",
          description: "Get funnel conversion data.",
          parameters: {
            type: "object",
            properties: {
              funnelId: { type: "string" },
              fromDate: { type: "string" },
              toDate: { type: "string" },
              unit: {
                type: "string",
                enum: ["day", "week", "month"],
                default: "day",
              },
            },
            required: ["funnelId", "fromDate", "toDate"],
          },
        },
        {
          name: "get_retention",
          description: "Get user retention data.",
          parameters: {
            type: "object",
            properties: {
              fromDate: { type: "string" },
              toDate: { type: "string" },
              unit: {
                type: "string",
                enum: ["day", "week", "month"],
                default: "week",
              },
            },
            required: ["fromDate", "toDate"],
          },
        },
        {
          name: "query_profiles",
          description: "Query user profiles with optional filter.",
          parameters: {
            type: "object",
            properties: {
              where: {
                type: "string",
                description: 'Filter expression e.g. properties["$country_code"]=="AU"',
              },
              limit: { type: "number", default: 20 },
            },
            required: [],
          },
        },
        {
          name: "get_profile",
          description: "Get a specific user profile by distinct ID.",
          parameters: {
            type: "object",
            properties: { distinctId: { type: "string" } },
            required: ["distinctId"],
          },
        },
        {
          name: "track_event",
          description: "Track a custom event.",
          parameters: {
            type: "object",
            properties: {
              event: { type: "string" },
              distinctId: { type: "string" },
              properties: { type: "object" },
            },
            required: ["event", "distinctId"],
          },
        },
        {
          name: "list_funnels",
          description: "List saved funnels.",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
  }

  _auth() {
    const c = this.credentials;
    return "Basic " + Buffer.from(`${c.serviceAccountUsername}:${c.serviceAccountSecret}`).toString("base64");
  }

  _request(method, hostname, path, params = null, body = null) {
    return new Promise((resolve, reject) => {
      let fullPath = path;
      if (params) {
        const q = new URLSearchParams({
          project_id: this.credentials?.projectId,
          ...params,
        }).toString();
        fullPath = `${path}?${q}`;
      }
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname,
        port: 443,
        path: fullPath,
        method,
        headers: {
          Authorization: this._auth(),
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
            if (res.statusCode === 401) return reject(new Error("Invalid Mixpanel service account credentials."));
            if (res.statusCode >= 400)
              return reject(new Error(`Mixpanel error ${res.statusCode}: ${data.slice(0, 200)}`));
            resolve(JSON.parse(data));
          } catch (e) {
            reject(new Error("Invalid Mixpanel API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Mixpanel API timeout"));
      });
      if (post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      const c = this.credentials;
      if (!c?.serviceAccountUsername || !c?.serviceAccountSecret)
        return {
          success: false,
          message: "Service Account Username and Secret are required.",
        };
      if (!c?.projectId) return { success: false, message: "Project ID is required." };
      const today = new Date().toISOString().slice(0, 10);
      const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
      await this._request("GET", "data.mixpanel.com", "/api/2.0/events/top", {
        from_date: weekAgo,
        to_date: today,
        limit: 1,
      });
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Mixpanel connected to project ${c.projectId}`,
      };
    } catch (e) {
      return { success: false, message: `Mixpanel: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Mixpanel is not connected." };
    try {
      switch (toolName) {
        case "get_events": {
          const d = await this._request("GET", "data.mixpanel.com", "/api/2.0/events", {
            event: JSON.stringify(args.event),
            from_date: args.fromDate,
            to_date: args.toDate,
            unit: args.unit || "day",
            type: "general",
          });
          return {
            success: true,
            events: args.event,
            data: d.data,
            legend: d.legend_size,
          };
        }
        case "get_top_events": {
          const d = await this._request("GET", "data.mixpanel.com", "/api/2.0/events/top", {
            from_date: args.fromDate,
            to_date: args.toDate,
            limit: args.limit || 10,
          });
          return {
            success: true,
            events: Object.entries(d.events || {})
              .map(([k, v]) => ({ event: k, count: v }))
              .sort((a, b) => b.count - a.count),
          };
        }
        case "get_funnel": {
          const d = await this._request("GET", "data.mixpanel.com", "/api/2.0/funnels", {
            funnel_id: args.funnelId,
            from_date: args.fromDate,
            to_date: args.toDate,
            unit: args.unit || "day",
          });
          return {
            success: true,
            funnelId: args.funnelId,
            data: d.data,
            meta: d.meta,
          };
        }
        case "get_retention": {
          const d = await this._request("GET", "data.mixpanel.com", "/api/2.0/retention", {
            from_date: args.fromDate,
            to_date: args.toDate,
            unit: args.unit || "week",
          });
          return { success: true, retention: d };
        }
        case "query_profiles": {
          const params = { limit: args.limit || 20 };
          if (args.where) params.where = args.where;
          const d = await this._request("GET", "mixpanel.com", "/api/2.0/engage", params);
          return {
            success: true,
            total: d.total,
            profiles: (d.results || []).map((p) => ({
              distinctId: p.$distinct_id,
              properties: p.$properties,
            })),
          };
        }
        case "get_profile": {
          const d = await this._request("GET", "mixpanel.com", "/api/2.0/engage", { distinct_id: args.distinctId });
          const p = d.results?.[0];
          if (!p) return { error: `Profile "${args.distinctId}" not found.` };
          return {
            success: true,
            profile: { distinctId: p.$distinct_id, properties: p.$properties },
          };
        }
        case "track_event": {
          // Ingestion API — does not use service account auth
          if (!this.credentials?.projectToken)
            return {
              error:
                "track_event requires a Mixpanel project token — add projectToken to the connection credentials.",
            };
          const data = Buffer.from(
            JSON.stringify([
              {
                event: args.event,
                properties: {
                  token: this.credentials.projectToken,
                  distinct_id: args.distinctId,
                  ...(args.properties || {}),
                },
              },
            ]),
          ).toString("base64");
          await new Promise((resolve, reject) => {
            const opts = {
              hostname: "api.mixpanel.com",
              port: 443,
              path: `/track?data=${data}`,
              method: "GET",
              headers: { "User-Agent": "YOY-AI/1.0" },
            };
            const req = https.request(opts, (res) => {
              res.resume();
              res.on("end", resolve);
            });
            req.on("error", reject);
            // W53: no default http timeout — a stalled Mixpanel endpoint left the
            // track tool awaiting res.on("end") forever.
            req.setTimeout(10000, () => {
              req.destroy();
              reject(new Error("Mixpanel track timeout"));
            });
            req.end();
          });
          return {
            success: true,
            message: `Event "${args.event}" tracked for ${args.distinctId}`,
          };
        }
        case "list_funnels": {
          const d = await this._request("GET", "data.mixpanel.com", "/api/2.0/funnels/list", {});
          return {
            success: true,
            funnels: (d || []).map((f) => ({ id: f.funnel_id, name: f.name })),
          };
        }
        default:
          return { error: `Unknown Mixpanel tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Mixpanel error: ${e.message}` };
    }
  }
}

module.exports = MixpanelConnector;
