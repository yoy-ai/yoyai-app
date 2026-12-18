// ============================================
// YOYAI Google Forms Connector
// Read form responses and manage Google Forms
// Auth: OAuth Access Token
// API: https://developers.google.com/forms/api
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class GoogleFormsConnector extends BaseConnector {
  constructor() {
    super("google-forms", {
      name: "Google Forms",
      category: "productivity",
      authType: "oauth",
      description: "Read form responses, get form metadata and manage Google Forms via the Forms API.",
      requiredFields: [
        {
          key: "accessToken",
          label: "OAuth Access Token",
          type: "password",
          placeholder: "ya29.xxx...",
          help: "OAuth 2.0 access token with forms.body.readonly and forms.responses.readonly scopes. Use Google OAuth playground.",
        },
      ],
      tools: [
        {
          name: "get_form",
          description: "Get form metadata and questions.",
          parameters: {
            type: "object",
            properties: { formId: { type: "string" } },
            required: ["formId"],
          },
        },
        {
          name: "list_responses",
          description: "List all responses to a form.",
          parameters: {
            type: "object",
            properties: {
              formId: { type: "string" },
              pageSize: { type: "number", default: 50 },
            },
            required: ["formId"],
          },
        },
        {
          name: "get_response",
          description: "Get a specific form response.",
          parameters: {
            type: "object",
            properties: {
              formId: { type: "string" },
              responseId: { type: "string" },
            },
            required: ["formId", "responseId"],
          },
        },
        {
          name: "count_responses",
          description: "Count total responses to a form.",
          parameters: {
            type: "object",
            properties: { formId: { type: "string" } },
            required: ["formId"],
          },
        },
        {
          name: "get_latest_responses",
          description: "Get the most recent N responses.",
          parameters: {
            type: "object",
            properties: {
              formId: { type: "string" },
              count: { type: "number", default: 10 },
            },
            required: ["formId"],
          },
        },
        {
          name: "extract_answers",
          description: "Extract all answers for a specific question.",
          parameters: {
            type: "object",
            properties: {
              formId: { type: "string" },
              questionId: {
                type: "string",
                description: "Question ID from get_form",
              },
            },
            required: ["formId", "questionId"],
          },
        },
        {
          name: "get_form_summary",
          description: "Get a summary of all questions and their response rates.",
          parameters: {
            type: "object",
            properties: { formId: { type: "string" } },
            required: ["formId"],
          },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "forms.googleapis.com",
        port: 443,
        path: `/v1${path}`,
        method,
        headers: {
          Authorization: `Bearer ${this.credentials?.accessToken || ""}`,
          Accept: "application/json",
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
            if (res.statusCode === 401)
              return reject(new Error("Invalid or expired access token. Re-authenticate with Google."));
            if (res.statusCode === 403)
              return reject(
                new Error("Missing Forms API scopes. Add forms.body.readonly and forms.responses.readonly."),
              );
            if (res.statusCode >= 400)
              return reject(new Error(json.error?.message || `Google Forms error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Google Forms API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Google Forms API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  _parseAnswer(answer) {
    if (!answer) return null;
    const ta = answer.textAnswers?.answers?.map((a) => a.value).join(", ");
    const ca = answer.choiceAnswers?.answers?.map((a) => a.value).join(", ");
    const scale = answer.scaleAnswer?.value;
    return ta || ca || scale || null;
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessToken) return { success: false, message: "Access Token is required." };
      // Can't list forms without a form ID — verify token works via userinfo
      const d = await new Promise((resolve, reject) => {
        const req = https.request(
          {
            hostname: "www.googleapis.com",
            port: 443,
            path: "/oauth2/v3/userinfo",
            method: "GET",
            headers: {
              Authorization: `Bearer ${this.credentials.accessToken}`,
            },
          },
          (res) => {
            let data = "";
            res.on("data", (c) => (data += c));
            res.on("end", () => {
              try {
                resolve(JSON.parse(data));
              } catch (e) {
                reject(e);
              }
            });
          },
        );
        req.on("error", reject);
        req.setTimeout(15000, () => {
          req.destroy();
          reject(new Error("Google Forms connection check timeout"));
        });
        req.end();
      });
      if (d.error)
        return {
          success: false,
          message: `Google: ${d.error_description || d.error}`,
        };
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Google Forms connected: ${d.email || d.name || "authenticated"}. Provide a formId to read responses.`,
      };
    } catch (e) {
      return { success: false, message: `Google Forms: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Google Forms is not connected." };
    try {
      switch (toolName) {
        case "get_form": {
          const d = await this._request("GET", `/forms/${args.formId}`);
          return {
            success: true,
            form: {
              id: d.formId,
              title: d.info?.title,
              description: d.info?.description,
              responderUri: d.responderUri,
              questionCount: d.items?.length,
              questions: (d.items || []).map((item) => ({
                id: item.itemId,
                title: item.title,
                type: Object.keys(item || {}).find((k) => k.includes("Question")) || "unknown",
              })),
            },
          };
        }
        case "list_responses": {
          const d = await this._request("GET", `/forms/${args.formId}/responses?pageSize=${args.pageSize || 50}`);
          return {
            success: true,
            totalCount: d.responses?.length,
            responses: (d.responses || []).map((r) => ({
              id: r.responseId,
              createTime: r.createTime,
              lastSubmittedTime: r.lastSubmittedTime,
              answers: Object.keys(r.answers || {}).length,
            })),
          };
        }
        case "get_response": {
          const d = await this._request("GET", `/forms/${args.formId}/responses/${args.responseId}`);
          const answers = {};
          for (const [qId, ans] of Object.entries(d.answers || {})) {
            answers[qId] = this._parseAnswer(ans);
          }
          return {
            success: true,
            responseId: d.responseId,
            submitTime: d.lastSubmittedTime,
            answers,
          };
        }
        case "count_responses": {
          const d = await this._request("GET", `/forms/${args.formId}/responses?pageSize=1`);
          // Google Forms doesn't expose total — count what we get back
          const all = await this._request("GET", `/forms/${args.formId}/responses?pageSize=1000`);
          return {
            success: true,
            formId: args.formId,
            responseCount: (all.responses || []).length,
          };
        }
        case "get_latest_responses": {
          const d = await this._request("GET", `/forms/${args.formId}/responses?pageSize=1000`);
          const sorted = (d.responses || [])
            .sort((a, b) => new Date(b.lastSubmittedTime) - new Date(a.lastSubmittedTime))
            .slice(0, args.count || 10);
          return {
            success: true,
            responses: sorted.map((r) => ({
              id: r.responseId,
              submitTime: r.lastSubmittedTime,
              answerCount: Object.keys(r.answers || {}).length,
            })),
          };
        }
        case "extract_answers": {
          const d = await this._request("GET", `/forms/${args.formId}/responses?pageSize=1000`);
          const answers = (d.responses || [])
            .map((r) => this._parseAnswer(r.answers?.[args.questionId]))
            .filter(Boolean);
          return {
            success: true,
            questionId: args.questionId,
            totalAnswers: answers.length,
            answers,
          };
        }
        case "get_form_summary": {
          const [form, resp] = await Promise.all([
            this._request("GET", `/forms/${args.formId}`),
            this._request("GET", `/forms/${args.formId}/responses?pageSize=1000`),
          ]);
          const totalResponses = (resp.responses || []).length;
          const questions = (form.items || []).map((item) => {
            const answered = (resp.responses || []).filter((r) => r.answers?.[item.itemId]).length;
            return {
              id: item.itemId,
              title: item.title,
              responseRate: totalResponses ? `${Math.round((answered / totalResponses) * 100)}%` : "0%",
            };
          });
          return {
            success: true,
            formId: args.formId,
            title: form.info?.title,
            totalResponses,
            questions,
          };
        }
        default:
          return { error: `Unknown Google Forms tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Google Forms error: ${e.message}` };
    }
  }
}

module.exports = GoogleFormsConnector;
