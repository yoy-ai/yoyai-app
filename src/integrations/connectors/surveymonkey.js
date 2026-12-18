// ============================================
// YOYAI SurveyMonkey Connector
// Survey responses, results, analytics
// Auth: OAuth Access Token
// API: https://developer.surveymonkey.com/api/v3
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class SurveyMonkeyConnector extends BaseConnector {
  constructor() {
    super("surveymonkey", {
      name: "SurveyMonkey",
      category: "productivity",
      authType: "oauth",
      description: "Read survey responses, analyse results and manage surveys in SurveyMonkey.",
      requiredFields: [
        {
          key: "accessToken",
          label: "OAuth Access Token",
          type: "password",
          placeholder: "xxx...",
          help: "SurveyMonkey → My Apps → Add App → OAuth flow. Or use developer.surveymonkey.com → Sandbox → Get Access Token (for testing).",
        },
      ],
      tools: [
        {
          name: "list_surveys",
          description: "List all surveys in your account.",
          parameters: {
            type: "object",
            properties: {
              perPage: { type: "number", default: 25 },
              page: { type: "number", default: 1 },
            },
            required: [],
          },
        },
        {
          name: "get_survey",
          description: "Get survey details including questions.",
          parameters: {
            type: "object",
            properties: { surveyId: { type: "string" } },
            required: ["surveyId"],
          },
        },
        {
          name: "list_responses",
          description: "List responses for a survey.",
          parameters: {
            type: "object",
            properties: {
              surveyId: { type: "string" },
              perPage: { type: "number", default: 50 },
            },
            required: ["surveyId"],
          },
        },
        {
          name: "get_response",
          description: "Get a specific response with all answers.",
          parameters: {
            type: "object",
            properties: {
              surveyId: { type: "string" },
              responseId: { type: "string" },
            },
            required: ["surveyId", "responseId"],
          },
        },
        {
          name: "get_summary",
          description: "Get statistical summary of survey results.",
          parameters: {
            type: "object",
            properties: { surveyId: { type: "string" } },
            required: ["surveyId"],
          },
        },
        {
          name: "list_collectors",
          description: "List collectors (web link, email etc.) for a survey.",
          parameters: {
            type: "object",
            properties: { surveyId: { type: "string" } },
            required: ["surveyId"],
          },
        },
        {
          name: "get_response_count",
          description: "Get the total response count for a survey.",
          parameters: {
            type: "object",
            properties: { surveyId: { type: "string" } },
            required: ["surveyId"],
          },
        },
        {
          name: "get_me",
          description: "Get authenticated user info.",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "api.surveymonkey.com",
        port: 443,
        path: `/v3${path}`,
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
            if (res.statusCode === 401) return reject(new Error("Invalid SurveyMonkey access token."));
            if (res.statusCode >= 400)
              return reject(new Error(json.error?.message || `SurveyMonkey error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid SurveyMonkey API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("SurveyMonkey API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessToken) return { success: false, message: "Access Token is required." };
      const d = await this._request("GET", "/users/me");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `SurveyMonkey connected: ${d.first_name} ${d.last_name} (${d.email})`,
      };
    } catch (e) {
      return { success: false, message: `SurveyMonkey: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "SurveyMonkey is not connected." };
    try {
      switch (toolName) {
        case "list_surveys": {
          const d = await this._request("GET", `/surveys?per_page=${args.perPage || 25}&page=${args.page || 1}`);
          return {
            success: true,
            total: d.total,
            surveys: (d.data || []).map((s) => ({
              id: s.id,
              title: s.title,
              dateCreated: s.date_created,
              dateModified: s.date_modified,
              href: s.href,
            })),
          };
        }
        case "get_survey": {
          const d = await this._request("GET", `/surveys/${args.surveyId}/details`);
          return {
            success: true,
            survey: {
              id: d.id,
              title: d.title,
              pageCount: d.page_count,
              questionCount: d.question_count,
              pages: (d.pages || []).map((p) => ({
                id: p.id,
                title: p.title,
                questions: (p.questions || []).map((q) => ({
                  id: q.id,
                  heading: q.headings?.[0]?.heading,
                  type: q.family,
                })),
              })),
            },
          };
        }
        case "list_responses": {
          const d = await this._request("GET", `/surveys/${args.surveyId}/responses?per_page=${args.perPage || 50}`);
          return {
            success: true,
            total: d.total,
            responses: (d.data || []).map((r) => ({
              id: r.id,
              dateCreated: r.date_created,
              dateModified: r.date_modified,
              status: r.response_status,
              ipAddress: r.ip_address,
            })),
          };
        }
        case "get_response": {
          const d = await this._request("GET", `/surveys/${args.surveyId}/responses/${args.responseId}/details`);
          const answers = {};
          (d.pages || []).forEach((p) => {
            (p.questions || []).forEach((q) => {
              answers[q.id] = (q.answers || []).map((a) => a.text || a.choice_id).join(", ");
            });
          });
          return {
            success: true,
            responseId: d.id,
            dateCreated: d.date_created,
            status: d.response_status,
            answers,
          };
        }
        case "get_summary": {
          const d = await this._request("GET", `/surveys/${args.surveyId}/rollups`);
          return {
            success: true,
            surveyId: args.surveyId,
            pages: (d.pages || []).map((p) => ({
              pageId: p.id,
              questions: (p.questions || []).map((q) => ({
                id: q.id,
                type: q.family,
                summary: (q.answers || []).slice(0, 5).map((a) => ({
                  text: a.text || a.row_text || a.choice_id,
                  count: a.count,
                  percent: a.percent,
                })),
              })),
            })),
          };
        }
        case "list_collectors": {
          const d = await this._request("GET", `/surveys/${args.surveyId}/collectors`);
          return {
            success: true,
            collectors: (d.data || []).map((c) => ({
              id: c.id,
              name: c.name,
              type: c.type,
              status: c.status,
              url: c.url,
              responseCount: c.response_count,
            })),
          };
        }
        case "get_response_count": {
          const d = await this._request("GET", `/surveys/${args.surveyId}/responses?per_page=1`);
          return {
            success: true,
            surveyId: args.surveyId,
            responseCount: d.total,
          };
        }
        case "get_me": {
          const d = await this._request("GET", "/users/me");
          return {
            success: true,
            user: {
              id: d.id,
              firstName: d.first_name,
              lastName: d.last_name,
              email: d.email,
              accountType: d.account_type,
              plan: d.scopes,
            },
          };
        }
        default:
          return { error: `Unknown SurveyMonkey tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `SurveyMonkey error: ${e.message}` };
    }
  }
}

module.exports = SurveyMonkeyConnector;
