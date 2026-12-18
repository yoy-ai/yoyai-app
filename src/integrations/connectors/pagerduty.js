// ============================================
// YOYAI PagerDuty Connector
// Incident management + on-call scheduling
// Auth: REST API Key
// API: https://developer.pagerduty.com/docs/rest-api-v2/rest-api
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class PagerDutyConnector extends BaseConnector {
  constructor() {
    super("pagerduty", {
      name: "PagerDuty",
      category: "developer",
      authType: "apikey",
      description: "Manage incidents, services, on-call schedules and alerts in PagerDuty.",
      requiredFields: [
        {
          key: "apiKey",
          label: "REST API Key",
          type: "password",
          placeholder: "u+xxx...",
          help: "PagerDuty → Integrations → API Access Keys → Create New API Key. Use a Full Access key.",
        },
        {
          key: "email",
          label: "From Email",
          type: "text",
          placeholder: "you@company.com",
          help: 'Your email address — required as "From" header for write operations.',
        },
      ],
      tools: [
        {
          name: "list_incidents",
          description: "List open incidents.",
          parameters: {
            type: "object",
            properties: {
              status: {
                type: "string",
                enum: ["triggered", "acknowledged", "resolved", "all"],
                default: "triggered",
              },
              limit: { type: "number", default: 20 },
            },
            required: [],
          },
        },
        {
          name: "get_incident",
          description: "Get an incident by ID.",
          parameters: {
            type: "object",
            properties: { incidentId: { type: "string" } },
            required: ["incidentId"],
          },
        },
        {
          name: "create_incident",
          description: "Create a new incident.",
          parameters: {
            type: "object",
            properties: {
              title: { type: "string" },
              serviceId: {
                type: "string",
                description: "PagerDuty service ID",
              },
              urgency: {
                type: "string",
                enum: ["high", "low"],
                default: "high",
              },
              details: { type: "string" },
            },
            required: ["title", "serviceId"],
          },
        },
        {
          name: "acknowledge",
          description: "Acknowledge an incident.",
          parameters: {
            type: "object",
            properties: { incidentId: { type: "string" } },
            required: ["incidentId"],
          },
        },
        {
          name: "resolve",
          description: "Resolve an incident.",
          parameters: {
            type: "object",
            properties: { incidentId: { type: "string" } },
            required: ["incidentId"],
          },
        },
        {
          name: "add_note",
          description: "Add a note to an incident.",
          parameters: {
            type: "object",
            properties: {
              incidentId: { type: "string" },
              content: { type: "string" },
            },
            required: ["incidentId", "content"],
          },
        },
        {
          name: "list_services",
          description: "List PagerDuty services.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 20 } },
            required: [],
          },
        },
        {
          name: "get_oncall",
          description: "Get who is currently on-call for a schedule.",
          parameters: {
            type: "object",
            properties: { scheduleId: { type: "string" } },
            required: ["scheduleId"],
          },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const hdrs = {
        Authorization: `Token token=${this.credentials?.apiKey || ""}`,
        Accept: "application/vnd.pagerduty+json;version=2",
        "Content-Type": "application/json",
        "User-Agent": "YOY-AI/1.0",
      };
      if (method !== "GET" && this.credentials?.email) hdrs.From = this.credentials.email;
      const opts = {
        hostname: "api.pagerduty.com",
        port: 443,
        path,
        method,
        headers: hdrs,
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            if (res.statusCode === 204) return resolve({});
            const json = JSON.parse(data);
            if (res.statusCode === 401) return reject(new Error("Invalid PagerDuty API key."));
            if (res.statusCode >= 400)
              return reject(
                new Error(json.error?.message || json.error?.errors?.[0] || `PagerDuty error ${res.statusCode}`),
              );
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid PagerDuty API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("PagerDuty API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiKey) return { success: false, message: "REST API Key is required." };
      if (!this.credentials?.email) return { success: false, message: "From Email is required." };
      const d = await this._request("GET", "/users/me");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `PagerDuty connected: ${d.user?.name} (${d.user?.email})`,
      };
    } catch (e) {
      return { success: false, message: `PagerDuty: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "PagerDuty is not connected." };
    try {
      switch (toolName) {
        case "list_incidents": {
          const status = args.status === "all" ? "" : `&statuses[]=${args.status || "triggered"}`;
          const d = await this._request("GET", `/incidents?limit=${args.limit || 20}${status}&sort_by=created_at:desc`);
          return {
            success: true,
            incidents: (d.incidents || []).map((i) => ({
              id: i.id,
              title: i.title,
              status: i.status,
              urgency: i.urgency,
              service: i.service?.summary,
              assignedTo: i.assignments?.[0]?.assignee?.summary,
              createdAt: i.created_at,
            })),
          };
        }
        case "get_incident": {
          const d = await this._request("GET", `/incidents/${args.incidentId}`);
          const i = d.incident;
          return {
            success: true,
            incident: {
              id: i.id,
              title: i.title,
              status: i.status,
              urgency: i.urgency,
              service: i.service?.summary,
              assignedTo: i.assignments?.[0]?.assignee?.summary,
              description: i.description,
              createdAt: i.created_at,
              resolvedAt: i.resolved_at,
            },
          };
        }
        case "create_incident": {
          const body = {
            incident: {
              type: "incident",
              title: args.title,
              service: { id: args.serviceId, type: "service_reference" },
              urgency: args.urgency || "high",
              body: args.details ? { type: "incident_body", details: args.details } : undefined,
            },
          };
          const d = await this._request("POST", "/incidents", body);
          return {
            success: true,
            incidentId: d.incident?.id,
            title: d.incident?.title,
            status: d.incident?.status,
          };
        }
        case "acknowledge": {
          const d = await this._request("PUT", `/incidents/${args.incidentId}`, {
            incident: { type: "incident", status: "acknowledged" },
          });
          return {
            success: true,
            status: d.incident?.status,
            message: `Incident ${args.incidentId} acknowledged.`,
          };
        }
        case "resolve": {
          const d = await this._request("PUT", `/incidents/${args.incidentId}`, {
            incident: { type: "incident", status: "resolved" },
          });
          return {
            success: true,
            status: d.incident?.status,
            message: `Incident ${args.incidentId} resolved.`,
          };
        }
        case "add_note": {
          const d = await this._request("POST", `/incidents/${args.incidentId}/notes`, {
            note: { content: args.content },
          });
          return { success: true, noteId: d.note?.id, message: "Note added." };
        }
        case "list_services": {
          const d = await this._request("GET", `/services?limit=${args.limit || 20}`);
          return {
            success: true,
            services: (d.services || []).map((s) => ({
              id: s.id,
              name: s.name,
              status: s.status,
              escalationPolicy: s.escalation_policy?.summary,
            })),
          };
        }
        case "get_oncall": {
          const d = await this._request("GET", `/oncalls?schedule_ids[]=${args.scheduleId}&limit=5`);
          return {
            success: true,
            scheduleId: args.scheduleId,
            oncall: (d.oncalls || []).map((o) => ({
              user: o.user?.summary,
              escalationLevel: o.escalation_level,
              start: o.start,
              end: o.end,
            })),
          };
        }
        default:
          return { error: `Unknown PagerDuty tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `PagerDuty error: ${e.message}` };
    }
  }
}

module.exports = PagerDutyConnector;
