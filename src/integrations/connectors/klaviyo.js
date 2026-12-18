// ============================================
// YOYAI Klaviyo Connector
// #1 email & SMS marketing platform for e-commerce
// Auth: Private API Key (klaviyo.com → Account → Settings → API Keys)
// API: https://developers.klaviyo.com/en/reference/api-overview
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class KlaviyoConnector extends BaseConnector {
  constructor() {
    super("klaviyo", {
      name: "Klaviyo",
      category: "marketing",
      authType: "apikey",
      description:
        "Manage email & SMS campaigns, lists, profiles and flows via Klaviyo API. Ideal for e-commerce marketing automation.",
      requiredFields: [
        {
          key: "privateKey",
          label: "Private API Key",
          type: "password",
          placeholder: "pk_...",
          help: "klaviyo.com → Account (top right) → Settings → API Keys → Create Private API Key",
        },
      ],
      tools: [
        {
          name: "list_campaigns",
          description: "List email campaigns.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              filter: {
                type: "string",
                description: 'e.g. equals(status,"draft")',
              },
            },
            required: [],
          },
        },
        {
          name: "get_campaign",
          description: "Get details of a campaign.",
          parameters: {
            type: "object",
            properties: { campaignId: { type: "string" } },
            required: ["campaignId"],
          },
        },
        {
          name: "list_lists",
          description: "List all subscriber lists.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "get_list_profiles",
          description: "Get profiles (subscribers) in a list.",
          parameters: {
            type: "object",
            properties: {
              listId: { type: "string" },
              limit: { type: "number", default: 25 },
            },
            required: ["listId"],
          },
        },
        {
          name: "create_profile",
          description: "Create or update a subscriber profile.",
          parameters: {
            type: "object",
            properties: {
              email: { type: "string" },
              firstName: { type: "string" },
              lastName: { type: "string" },
              phone: { type: "string" },
              properties: {
                type: "object",
                description: "Custom properties as key-value pairs",
              },
            },
            required: ["email"],
          },
        },
        {
          name: "add_to_list",
          description: "Add a profile to a subscriber list.",
          parameters: {
            type: "object",
            properties: {
              listId: { type: "string" },
              email: { type: "string" },
            },
            required: ["listId", "email"],
          },
        },
        {
          name: "get_metrics",
          description: "List available Klaviyo metrics (events).",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "get_metric_stats",
          description: "Get aggregate stats for a metric over time.",
          parameters: {
            type: "object",
            properties: {
              metricId: { type: "string" },
              unit: {
                type: "string",
                enum: ["day", "week", "month"],
                default: "day",
              },
            },
            required: ["metricId"],
          },
        },
        {
          name: "list_flows",
          description: "List automation flows.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 20 } },
            required: [],
          },
        },
        {
          name: "track_event",
          description: "Track a custom event for a profile.",
          parameters: {
            type: "object",
            properties: {
              eventName: { type: "string" },
              email: { type: "string" },
              properties: { type: "object" },
            },
            required: ["eventName", "email"],
          },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const headers = {
        Authorization: `Klaviyo-API-Key ${this.credentials?.privateKey || ""}`,
        Accept: "application/json",
        revision: "2024-02-15",
        "User-Agent": "YOY-AI/1.0",
      };
      if (method !== "GET") headers["Content-Type"] = "application/json";
      const url = new URL(`https://a.klaviyo.com/api${path}`);
      const opts = {
        hostname: url.hostname,
        port: 443,
        path: url.pathname + (url.search || ""),
        method,
        headers,
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            if (res.statusCode === 204) return resolve({});
            const json = JSON.parse(data);
            if (res.statusCode === 401 || res.statusCode === 403) return reject(new Error("Invalid Klaviyo API key."));
            if (res.statusCode === 404) return reject(new Error(`Klaviyo resource not found: ${path}`));
            if (res.statusCode >= 400) {
              const msg = json.errors?.[0]?.detail || `Klaviyo API error ${res.statusCode}`;
              return reject(new Error(msg));
            }
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Klaviyo API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Klaviyo API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.privateKey) return { success: false, message: "Private API Key is required." };
      const d = await this._request("GET", "/lists/?page[size]=1");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return { success: true, message: "Klaviyo connected successfully." };
    } catch (e) {
      return { success: false, message: `Klaviyo: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Klaviyo is not connected." };
    try {
      switch (toolName) {
        case "list_campaigns": {
          let path = `/campaigns/?page[size]=${args.limit || 20}&filter=equals(messages.channel,'email')`;
          if (args.filter) path += `,${args.filter}`;
          const d = await this._request("GET", path);
          return {
            success: true,
            campaigns: (d.data || []).map((c) => ({
              id: c.id,
              name: c.attributes?.name,
              status: c.attributes?.status,
              sendTime: c.attributes?.scheduled_at || c.attributes?.send_time,
              subject: c.attributes?.send_options?.subject,
            })),
          };
        }
        case "get_campaign": {
          const d = await this._request("GET", `/campaigns/${args.campaignId}/`);
          return {
            success: true,
            campaign: {
              id: d.data?.id,
              name: d.data?.attributes?.name,
              status: d.data?.attributes?.status,
              ...d.data?.attributes,
            },
          };
        }
        case "list_lists": {
          const d = await this._request("GET", "/lists/?page[size]=100");
          return {
            success: true,
            lists: (d.data || []).map((l) => ({
              id: l.id,
              name: l.attributes?.name,
              created: l.attributes?.created,
              updated: l.attributes?.updated,
            })),
          };
        }
        case "get_list_profiles": {
          const d = await this._request("GET", `/lists/${args.listId}/profiles/?page[size]=${args.limit || 25}`);
          return {
            success: true,
            profiles: (d.data || []).map((p) => ({
              id: p.id,
              email: p.attributes?.email,
              firstName: p.attributes?.first_name,
              lastName: p.attributes?.last_name,
              subscribed: p.attributes?.subscriptions?.email?.marketing?.consent === "SUBSCRIBED",
            })),
          };
        }
        case "create_profile": {
          const attrs = { email: args.email };
          if (args.firstName) attrs.first_name = args.firstName;
          if (args.lastName) attrs.last_name = args.lastName;
          if (args.phone) attrs.phone_number = args.phone;
          if (args.properties) attrs.properties = args.properties;
          const d = await this._request("POST", "/profiles/", {
            data: { type: "profile", attributes: attrs },
          });
          return {
            success: true,
            profile: { id: d.data?.id, email: d.data?.attributes?.email },
          };
        }
        case "add_to_list": {
          // First look up the profile id by email
          const pd = await this._request("GET", `/profiles/?filter=equals(email,'${encodeURIComponent(args.email)}')`);
          const profileId = pd.data?.[0]?.id;
          if (!profileId)
            return {
              error: `Profile not found for ${args.email}. Create the profile first.`,
            };
          await this._request("POST", `/lists/${args.listId}/relationships/profiles/`, {
            data: [{ type: "profile", id: profileId }],
          });
          return {
            success: true,
            message: `${args.email} added to list ${args.listId}.`,
          };
        }
        case "get_metrics": {
          const d = await this._request("GET", "/metrics/?page[size]=50");
          return {
            success: true,
            metrics: (d.data || []).map((m) => ({
              id: m.id,
              name: m.attributes?.name,
              integration: m.attributes?.integration?.name,
            })),
          };
        }
        case "get_metric_stats": {
          const d = await this._request(
            "GET",
            `/metrics/${args.metricId}/metric-property-values/?unit=${args.unit || "day"}`,
          );
          return { success: true, stats: d };
        }
        case "list_flows": {
          const d = await this._request("GET", `/flows/?page[size]=${args.limit || 20}`);
          return {
            success: true,
            flows: (d.data || []).map((f) => ({
              id: f.id,
              name: f.attributes?.name,
              status: f.attributes?.status,
              triggerType: f.attributes?.trigger_type,
              created: f.attributes?.created,
            })),
          };
        }
        case "track_event": {
          const body = {
            data: {
              type: "event",
              attributes: {
                metric: {
                  data: {
                    type: "metric",
                    attributes: { name: args.eventName },
                  },
                },
                profile: {
                  data: { type: "profile", attributes: { email: args.email } },
                },
                properties: args.properties || {},
                time: new Date().toISOString(),
              },
            },
          };
          await this._request("POST", "/events/", body);
          return {
            success: true,
            message: `Event "${args.eventName}" tracked for ${args.email}.`,
          };
        }
        default:
          return { error: `Unknown Klaviyo tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Klaviyo error: ${e.message}` };
    }
  }
}

module.exports = KlaviyoConnector;
