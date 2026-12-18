// ============================================
// YOYAI Typeform Connector
// Conversational forms, surveys & quizzes
// Auth: Personal Access Token
// API: https://developer.typeform.com/
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class TypeformConnector extends BaseConnector {
  constructor() {
    super("typeform", {
      name: "Typeform",
      category: "forms",
      authType: "apikey",
      description:
        "Retrieve form responses, analyse submissions and manage your Typeform forms via the Typeform REST API.",
      requiredFields: [
        {
          key: "accessToken",
          label: "Personal Access Token",
          type: "password",
          placeholder: "tfp_...",
          help: "admin.typeform.com → Account Settings → Personal Access Tokens → Generate a new token",
        },
      ],
      tools: [
        {
          name: "list_forms",
          description: "List all your Typeform forms.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              search: { type: "string" },
            },
            required: [],
          },
        },
        {
          name: "get_form",
          description: "Get details and questions of a form.",
          parameters: {
            type: "object",
            properties: { formId: { type: "string" } },
            required: ["formId"],
          },
        },
        {
          name: "get_responses",
          description: "Get responses submitted to a form.",
          parameters: {
            type: "object",
            properties: {
              formId: { type: "string" },
              limit: { type: "number", default: 25 },
              since: {
                type: "string",
                description: "ISO 8601 date e.g. 2026-01-01T00:00:00Z",
              },
            },
            required: ["formId"],
          },
        },
        {
          name: "get_insights",
          description: "Get form performance summary (views, completions, rate).",
          parameters: {
            type: "object",
            properties: { formId: { type: "string" } },
            required: ["formId"],
          },
        },
        {
          name: "delete_response",
          description: "Delete a specific response by token.",
          parameters: {
            type: "object",
            properties: {
              formId: { type: "string" },
              responseToken: { type: "string" },
            },
            required: ["formId", "responseToken"],
          },
        },
        {
          name: "list_workspaces",
          description: "List workspaces you have access to.",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "api.typeform.com",
        port: 443,
        path,
        method,
        headers: {
          Authorization: `Bearer ${this.credentials?.accessToken || ""}`,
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
            if (res.statusCode === 401) return reject(new Error("Invalid Typeform access token."));
            if (res.statusCode === 404) return reject(new Error(`Typeform resource not found: ${path}`));
            if (res.statusCode >= 400) return reject(new Error(json.description || `Typeform error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Typeform API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Typeform API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessToken)
        return {
          success: false,
          message: "Personal Access Token is required.",
        };
      const d = await this._request("GET", "/me");
      this.connected = true;
      this.accountEmail = d.email;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Typeform connected as ${d.alias || d.email}`,
      };
    } catch (e) {
      return { success: false, message: `Typeform: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Typeform is not connected." };
    try {
      switch (toolName) {
        case "list_forms": {
          let q = `?page_size=${args.limit || 20}`;
          if (args.search) q += `&search=${encodeURIComponent(args.search)}`;
          const d = await this._request("GET", `/forms${q}`);
          return {
            success: true,
            forms: (d.items || []).map((f) => ({
              id: f.id,
              title: f.title,
              type: f.type,
              responses: f.response_count,
              lastUpdated: f.last_updated_at,
              link: f._links?.display,
            })),
          };
        }
        case "get_form": {
          const d = await this._request("GET", `/forms/${args.formId}`);
          const fields = (d.fields || []).map((f) => ({
            id: f.id,
            title: f.title,
            type: f.type,
            required: f.validations?.required,
          }));
          return {
            success: true,
            form: {
              id: d.id,
              title: d.title,
              type: d.type,
              fields,
              welcomeScreen: d.welcome_screens?.[0]?.title,
              thankYouScreen: d.thankyou_screens?.[0]?.title,
            },
          };
        }
        case "get_responses": {
          let q = `?page_size=${args.limit || 25}`;
          if (args.since) q += `&since=${args.since}`;
          const d = await this._request("GET", `/forms/${args.formId}/responses${q}`);
          return {
            success: true,
            totalResponses: d.total_items,
            responses: (d.items || []).map((r) => ({
              token: r.token,
              submittedAt: r.submitted_at,
              answers: (r.answers || []).map((a) => ({
                field: a.field?.ref || a.field?.id,
                type: a.type,
                value: a[a.type] ?? a.text ?? a.email ?? a.number ?? a.boolean ?? a.choice?.label ?? a.choices?.labels,
              })),
            })),
          };
        }
        case "get_insights": {
          const d = await this._request("GET", `/forms/${args.formId}/insights`);
          return {
            success: true,
            insights: {
              formId: args.formId,
              views: d.views,
              starts: d.starts,
              completionRate: d.completion_rate,
              averageTime: d.average_time,
              responses: d.responses,
            },
          };
        }
        case "delete_response": {
          await this._request("DELETE", `/forms/${args.formId}/responses?included_response_ids=${args.responseToken}`);
          return {
            success: true,
            message: `Response ${args.responseToken} deleted.`,
          };
        }
        case "list_workspaces": {
          const d = await this._request("GET", "/workspaces?page_size=20");
          return {
            success: true,
            workspaces: (d.items || []).map((w) => ({
              id: w.id,
              name: w.name,
              forms: w.forms?.count,
            })),
          };
        }
        default:
          return { error: `Unknown Typeform tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Typeform error: ${e.message}` };
    }
  }
}

module.exports = TypeformConnector;
