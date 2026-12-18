// ============================================
// YOYAI Amplitude Connector
// Behavioural analytics — events, charts, cohorts
// Auth: API Key + Secret Key
// API: https://developers.amplitude.com/docs
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class AmplitudeConnector extends BaseConnector {
  constructor() {
    super("amplitude", {
      name: "Amplitude",
      category: "analytics",
      authType: "apikey",
      description: "Query event data, user activity, cohorts and charts in Amplitude behavioural analytics.",
      requiredFields: [
        {
          key: "apiKey",
          label: "API Key",
          type: "text",
          placeholder: "xxx...",
          help: "Amplitude → Settings → Projects → Your Project → API Key",
        },
        {
          key: "secretKey",
          label: "Secret Key",
          type: "password",
          placeholder: "yyy...",
          help: "Amplitude → Settings → Projects → Your Project → Secret Key",
        },
      ],
      tools: [
        {
          name: "get_event_counts",
          description: "Get total event counts over a time range.",
          parameters: {
            type: "object",
            properties: {
              events: {
                type: "array",
                items: { type: "string" },
                description: "Event type names to query",
              },
              start: { type: "string", description: "YYYYMMDD" },
              end: { type: "string", description: "YYYYMMDD" },
              interval: {
                type: "number",
                default: 1,
                description: "Interval in days",
              },
            },
            required: ["events", "start", "end"],
          },
        },
        {
          name: "get_active_users",
          description: "Get daily/weekly/monthly active user counts.",
          parameters: {
            type: "object",
            properties: {
              start: { type: "string", description: "YYYYMMDD" },
              end: { type: "string", description: "YYYYMMDD" },
              type: {
                type: "string",
                enum: ["daily", "weekly", "monthly"],
                default: "daily",
              },
            },
            required: ["start", "end"],
          },
        },
        {
          name: "get_new_users",
          description: "Get new user counts.",
          parameters: {
            type: "object",
            properties: {
              start: { type: "string" },
              end: { type: "string" },
              interval: { type: "number", default: 1 },
            },
            required: ["start", "end"],
          },
        },
        {
          name: "get_retention",
          description: "Get user retention data.",
          parameters: {
            type: "object",
            properties: { start: { type: "string" }, end: { type: "string" } },
            required: ["start", "end"],
          },
        },
        {
          name: "get_user_activity",
          description: "Get event history for a specific user.",
          parameters: {
            type: "object",
            properties: {
              userId: { type: "string" },
              limit: { type: "number", default: 20 },
            },
            required: ["userId"],
          },
        },
        {
          name: "list_event_types",
          description: "List all event types in the project.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "track_event",
          description: "Track a new event for a user.",
          parameters: {
            type: "object",
            properties: {
              userId: { type: "string" },
              deviceId: { type: "string" },
              eventType: { type: "string" },
              eventProperties: { type: "object" },
              userProperties: { type: "object" },
            },
            required: ["eventType"],
          },
        },
        {
          name: "get_cohorts",
          description: "List saved cohorts.",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
  }

  _auth() {
    return "Basic " + Buffer.from(`${this.credentials?.apiKey}:${this.credentials?.secretKey}`).toString("base64");
  }

  _request(hostname, path, params = {}) {
    return new Promise((resolve, reject) => {
      const q = new URLSearchParams(params).toString();
      const fullPath = q ? `${path}?${q}` : path;
      const opts = {
        hostname,
        port: 443,
        path: fullPath,
        method: "GET",
        headers: {
          Authorization: this._auth(),
          Accept: "application/json",
          "User-Agent": "YOY-AI/1.0",
        },
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            if (res.statusCode === 403) return reject(new Error("Invalid Amplitude API key or secret."));
            if (res.statusCode >= 400)
              return reject(new Error(`Amplitude error ${res.statusCode}: ${data.slice(0, 200)}`));
            resolve(JSON.parse(data));
          } catch (e) {
            reject(new Error("Invalid Amplitude API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Amplitude API timeout"));
      });
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiKey || !this.credentials?.secretKey)
        return {
          success: false,
          message: "API Key and Secret Key are required.",
        };
      const today = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10).replace(/-/g, "");
      await this._request("amplitude.com", "/api/2/events/list", {});
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return { success: true, message: "Amplitude connected successfully." };
    } catch (e) {
      return { success: false, message: `Amplitude: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Amplitude is not connected." };
    try {
      switch (toolName) {
        case "get_event_counts": {
          const events = args.events.map((e) => ({ event_type: e }));
          const d = await this._request("amplitude.com", "/api/2/events/segmentation", {
            e: JSON.stringify({ event_type: args.events[0] }),
            start: args.start,
            end: args.end,
            i: args.interval || 1,
          });
          return {
            success: true,
            event: args.events[0],
            series: d.data?.series?.[0] || [],
            xValues: d.data?.xValues || [],
          };
        }
        case "get_active_users": {
          const m = { daily: 1, weekly: 7, monthly: 30 }[args.type || "daily"];
          const d = await this._request("amplitude.com", "/api/2/users", {
            start: args.start,
            end: args.end,
          });
          return { success: true, type: args.type, data: d.data };
        }
        case "get_new_users": {
          const d = await this._request("amplitude.com", "/api/2/newusers", {
            start: args.start,
            end: args.end,
            i: args.interval || 1,
          });
          return {
            success: true,
            series: d.data?.series?.[0],
            xValues: d.data?.xValues,
          };
        }
        case "get_retention": {
          const d = await this._request("amplitude.com", "/api/2/retention", {
            se: JSON.stringify({ event_type: "Any Event" }),
            re: JSON.stringify({ event_type: "Any Event" }),
            start: args.start,
            end: args.end,
          });
          return { success: true, retention: d.data };
        }
        case "get_user_activity": {
          const d = await this._request("amplitude.com", "/api/2/useractivity", {
            user: args.userId,
            limit: args.limit || 20,
          });
          return {
            success: true,
            userId: args.userId,
            events: (d.events || []).map((e) => ({
              time: e.event_time,
              type: e.event_type,
              properties: e.event_properties,
            })),
          };
        }
        case "list_event_types": {
          const d = await this._request("amplitude.com", "/api/2/taxonomy/event", {});
          return {
            success: true,
            events: (d.data || []).map((e) => ({
              name: e.event_type,
              description: e.description,
              category: e.category,
            })),
          };
        }
        case "track_event": {
          const payload = {
            api_key: this.credentials.apiKey,
            events: [
              {
                event_type: args.eventType,
                user_id: args.userId,
                device_id: args.deviceId || `yoy-${Date.now()}`,
                event_properties: args.eventProperties || {},
                user_properties: args.userProperties || {},
              },
            ],
          };
          await new Promise((resolve, reject) => {
            const post = JSON.stringify(payload);
            const opts = {
              hostname: "api2.amplitude.com",
              port: 443,
              path: "/2/httpapi",
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(post),
              },
            };
            const req = https.request(opts, (res) => {
              res.resume();
              res.on("end", resolve);
            });
            req.on("error", reject);
            req.setTimeout(15000, () => {
              req.destroy();
              reject(new Error("Amplitude track_event timeout"));
            });
            req.write(post);
            req.end();
          });
          return {
            success: true,
            message: `Event "${args.eventType}" tracked.`,
          };
        }
        case "get_cohorts": {
          const d = await this._request("amplitude.com", "/api/3/cohorts", {});
          return {
            success: true,
            cohorts: (d.cohorts || []).map((c) => ({
              id: c.id,
              name: c.name,
              size: c.size,
              type: c.type,
            })),
          };
        }
        default:
          return { error: `Unknown Amplitude tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Amplitude error: ${e.message}` };
    }
  }
}

module.exports = AmplitudeConnector;
