// ============================================
// YOYAI PostHog Connector
// Open-source product analytics
// Auth: Personal API Key + Project API Key
// API: https://posthog.com/docs/api
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class PostHogConnector extends BaseConnector {
  constructor() {
    super("posthog", {
      name: "PostHog",
      category: "analytics",
      authType: "apikey",
      description: "Query events, funnels, feature flags and user sessions in PostHog product analytics.",
      requiredFields: [
        {
          key: "personalApiKey",
          label: "Personal API Key",
          type: "password",
          placeholder: "phx_xxx...",
          help: "PostHog → Account Settings → Personal API Keys → Create Personal API Key",
        },
        {
          key: "projectId",
          label: "Project ID",
          type: "text",
          placeholder: "12345",
          help: "PostHog → Project Settings → Project ID (in the URL or General settings)",
        },
        {
          key: "host",
          label: "Host (optional)",
          type: "text",
          placeholder: "https://app.posthog.com",
          help: "Leave blank for PostHog Cloud (US). EU Cloud: https://eu.posthog.com. Self-hosted: your URL.",
        },
      ],
      tools: [
        {
          name: "list_events",
          description: "List recent events.",
          parameters: {
            type: "object",
            properties: {
              event: { type: "string", description: "Event name filter" },
              limit: { type: "number", default: 20 },
            },
            required: [],
          },
        },
        {
          name: "get_insights",
          description: "Get a saved insight by ID.",
          parameters: {
            type: "object",
            properties: { insightId: { type: "string" } },
            required: ["insightId"],
          },
        },
        {
          name: "list_feature_flags",
          description: "List all feature flags.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "get_feature_flag",
          description: "Get a specific feature flag.",
          parameters: {
            type: "object",
            properties: { flagKey: { type: "string" } },
            required: ["flagKey"],
          },
        },
        {
          name: "list_persons",
          description: "List identified persons (users).",
          parameters: {
            type: "object",
            properties: {
              search: { type: "string" },
              limit: { type: "number", default: 20 },
            },
            required: [],
          },
        },
        {
          name: "get_person",
          description: "Get a person by distinct ID.",
          parameters: {
            type: "object",
            properties: { distinctId: { type: "string" } },
            required: ["distinctId"],
          },
        },
        {
          name: "capture_event",
          description: "Send a custom event to PostHog.",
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
          name: "get_dashboard",
          description: "List dashboards.",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
  }

  _host() {
    return (this.credentials?.host || "https://app.posthog.com").replace(/\/$/, "");
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const url = new URL(`${this._host()}${path}`);
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: url.hostname,
        port: 443,
        path: url.pathname + url.search,
        method,
        headers: {
          Authorization: `Bearer ${this.credentials?.personalApiKey || ""}`,
          "Content-Type": "application/json",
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
            if (res.statusCode === 401) return reject(new Error("Invalid PostHog personal API key."));
            if (res.statusCode >= 400)
              return reject(new Error(json.detail || json.type || `PostHog error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid PostHog API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("PostHog API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.personalApiKey) return { success: false, message: "Personal API Key is required." };
      if (!this.credentials?.projectId) return { success: false, message: "Project ID is required." };
      const d = await this._request("GET", `/api/projects/${this.credentials.projectId}/`);
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `PostHog connected: "${d.name}" (project ${d.id})`,
      };
    } catch (e) {
      return { success: false, message: `PostHog: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "PostHog is not connected." };
    const pid = this.credentials.projectId;
    try {
      switch (toolName) {
        case "list_events": {
          let q = `?limit=${args.limit || 20}`;
          if (args.event) q += `&event=${encodeURIComponent(args.event)}`;
          const d = await this._request("GET", `/api/projects/${pid}/events/${q}`);
          return {
            success: true,
            events: (d.results || []).map((e) => ({
              event: e.event,
              distinctId: e.distinct_id,
              timestamp: e.timestamp,
              properties: e.properties
                ? Object.keys(e.properties)
                    .slice(0, 5)
                    .reduce((a, k) => {
                      a[k] = e.properties[k];
                      return a;
                    }, {})
                : {},
            })),
          };
        }
        case "get_insights": {
          const d = await this._request("GET", `/api/projects/${pid}/insights/${args.insightId}/`);
          return {
            success: true,
            insight: {
              id: d.id,
              name: d.name,
              description: d.description,
              result: d.result,
            },
          };
        }
        case "list_feature_flags": {
          const d = await this._request("GET", `/api/projects/${pid}/feature_flags/`);
          return {
            success: true,
            flags: (d.results || []).map((f) => ({
              id: f.id,
              key: f.key,
              name: f.name,
              active: f.active,
              type: f.filters?.multivariate ? "multivariate" : "boolean",
              rollout: f.filters?.groups?.[0]?.rollout_percentage,
            })),
          };
        }
        case "get_feature_flag": {
          const d = await this._request(
            "GET",
            `/api/projects/${pid}/feature_flags/?search=${encodeURIComponent(args.flagKey)}`,
          );
          const flag = (d.results || []).find((f) => f.key === args.flagKey);
          if (!flag) return { error: `Feature flag "${args.flagKey}" not found.` };
          return {
            success: true,
            flag: {
              id: flag.id,
              key: flag.key,
              name: flag.name,
              active: flag.active,
              rollout: flag.filters?.groups?.[0]?.rollout_percentage,
              variants: flag.filters?.multivariate?.variants,
            },
          };
        }
        case "list_persons": {
          let q = `?limit=${args.limit || 20}`;
          if (args.search) q += `&search=${encodeURIComponent(args.search)}`;
          const d = await this._request("GET", `/api/projects/${pid}/persons/${q}`);
          return {
            success: true,
            persons: (d.results || []).map((p) => ({
              id: p.id,
              distinctIds: p.distinct_ids,
              email: p.properties?.email,
              name: p.properties?.name,
              createdAt: p.created_at,
            })),
          };
        }
        case "get_person": {
          const d = await this._request(
            "GET",
            `/api/projects/${pid}/persons/?distinct_id=${encodeURIComponent(args.distinctId)}`,
          );
          const p = d.results?.[0];
          if (!p)
            return {
              error: `Person with distinctId "${args.distinctId}" not found.`,
            };
          return {
            success: true,
            person: {
              id: p.id,
              distinctIds: p.distinct_ids,
              properties: p.properties,
              createdAt: p.created_at,
            },
          };
        }
        case "capture_event": {
          // Capture endpoint uses project API key, not personal key
          const projKey = this.credentials.projectApiKey;
          if (!projKey)
            return {
              error: "Project API Key is required for event capture. Add it to your connector settings.",
            };
          const body = {
            api_key: projKey,
            event: args.event,
            distinct_id: args.distinctId,
            properties: args.properties || {},
          };
          await this._request("POST", "/capture/", body);
          return {
            success: true,
            message: `Event "${args.event}" sent for user ${args.distinctId}`,
          };
        }
        case "get_dashboard": {
          const d = await this._request("GET", `/api/projects/${pid}/dashboards/`);
          return {
            success: true,
            dashboards: (d.results || []).map((dash) => ({
              id: dash.id,
              name: dash.name,
              description: dash.description,
              itemCount: dash.items?.length || 0,
            })),
          };
        }
        default:
          return { error: `Unknown PostHog tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `PostHog error: ${e.message}` };
    }
  }
}

module.exports = PostHogConnector;
