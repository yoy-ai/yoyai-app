// ============================================
// YOYAI Zapier Connector
// World's most popular automation platform
// Auth: API Key (NLA API) + Webhook URLs
// API: https://nla.zapier.com (Natural Language Actions)
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class ZapierConnector extends BaseConnector {
  constructor() {
    super("zapier", {
      name: "Zapier",
      category: "automation",
      authType: "apikey",
      description: "Trigger Zaps, send data to webhooks and run Zapier NLA actions from YOY AI.",
      requiredFields: [
        {
          key: "apiKey",
          label: "NLA API Key",
          type: "password",
          placeholder: "sk-xxx...",
          help: "zapier.com/l/nla → Get API Key. Enables AI-driven action execution.",
        },
        {
          key: "webhookUrl",
          label: "Catch Webhook URL (optional)",
          type: "text",
          placeholder: "https://hooks.zapier.com/hooks/catch/xxx/yyy/",
          help: 'Create a "Webhooks by Zapier" → Catch Hook zap and paste the URL here for triggering it.',
        },
      ],
      tools: [
        {
          name: "list_actions",
          description: "List all available NLA actions (Zaps) enabled for AI.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "run_action",
          description: "Run a Zapier NLA action by ID with provided data.",
          parameters: {
            type: "object",
            properties: {
              actionId: { type: "string" },
              instructions: {
                type: "string",
                description: "Plain English instructions for the action",
              },
              params: {
                type: "object",
                description: "Key-value data to pass to the action",
              },
            },
            required: ["actionId", "instructions"],
          },
        },
        {
          name: "trigger_webhook",
          description: "Send data to a Zapier webhook (catch hook) to trigger a Zap.",
          parameters: {
            type: "object",
            properties: {
              data: { type: "object", description: "Data payload to send" },
              webhookUrl: {
                type: "string",
                description: "Override the default webhook URL",
              },
            },
            required: ["data"],
          },
        },
        {
          name: "get_action",
          description: "Get details and required fields for a specific NLA action.",
          parameters: {
            type: "object",
            properties: { actionId: { type: "string" } },
            required: ["actionId"],
          },
        },
        {
          name: "search_actions",
          description: "Search available NLA actions by keyword.",
          parameters: {
            type: "object",
            properties: { query: { type: "string" } },
            required: ["query"],
          },
        },
        {
          name: "preview_action",
          description: "Preview an action execution (dry-run, no side effects).",
          parameters: {
            type: "object",
            properties: {
              actionId: { type: "string" },
              instructions: { type: "string" },
              params: { type: "object" },
            },
            required: ["actionId", "instructions"],
          },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "nla.zapier.com",
        port: 443,
        path,
        method,
        headers: {
          "x-api-key": this.credentials?.apiKey || "",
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
            if (res.statusCode === 401) return reject(new Error("Invalid Zapier NLA API key."));
            if (res.statusCode >= 400)
              return reject(new Error(json.detail || json.message || `Zapier error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Zapier API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(30000, () => {
        req.destroy();
        reject(new Error("Zapier API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  _webhook(url, data) {
    return new Promise((resolve, reject) => {
      const post = JSON.stringify(data);
      const u = new URL(url);
      const opts = {
        hostname: u.hostname,
        port: 443,
        path: u.pathname + u.search,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(post),
          "User-Agent": "YOY-AI/1.0",
        },
      };
      const req = https.request(opts, (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ statusCode: res.statusCode, body }));
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Zapier webhook timeout"));
      });
      req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiKey && !this.credentials?.webhookUrl)
        return {
          success: false,
          message: "At least one of NLA API Key or Webhook URL is required.",
        };
      if (this.credentials?.apiKey) {
        const d = await this._request("GET", "/api/v1/exposed/");
        this.connected = true;
        this.lastValidatedAt = new Date().toISOString();
        return {
          success: true,
          message: `Zapier NLA connected. ${(d.results || []).length} actions available.`,
        };
      }
      // Webhook-only mode
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: "Zapier connected (webhook mode). NLA actions unavailable without API key.",
      };
    } catch (e) {
      return { success: false, message: `Zapier: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Zapier is not connected." };
    try {
      switch (toolName) {
        case "list_actions": {
          const d = await this._request("GET", "/api/v1/exposed/");
          return {
            success: true,
            actions: (d.results || []).map((a) => ({
              id: a.id,
              description: a.description,
              params: a.params?.map((p) => p.name),
            })),
          };
        }
        case "run_action": {
          const body = {
            instructions: args.instructions,
            ...(args.params || {}),
          };
          const d = await this._request("POST", `/api/v1/exposed/${args.actionId}/execute/`, body);
          return {
            success: true,
            actionId: args.actionId,
            result: d.action_used,
            output: d.result,
            status: d.status,
          };
        }
        case "trigger_webhook": {
          const url = args.webhookUrl || this.credentials.webhookUrl;
          if (!url)
            return {
              error: "No webhook URL configured. Provide webhookUrl in args or set it in connector settings.",
            };
          const d = await this._webhook(url, args.data);
          return {
            success: true,
            statusCode: d.statusCode,
            message: `Webhook triggered. Response: ${d.body.slice(0, 200)}`,
          };
        }
        case "get_action": {
          const d = await this._request("GET", `/api/v1/exposed/${args.actionId}/`);
          return {
            success: true,
            action: { id: d.id, description: d.description, params: d.params },
          };
        }
        case "search_actions": {
          const d = await this._request("GET", "/api/v1/exposed/");
          const q = args.query.toLowerCase();
          const results = (d.results || []).filter((a) => a.description?.toLowerCase().includes(q));
          return {
            success: true,
            query: args.query,
            actions: results.map((a) => ({
              id: a.id,
              description: a.description,
            })),
          };
        }
        case "preview_action": {
          const body = {
            instructions: args.instructions,
            preview_only: true,
            ...(args.params || {}),
          };
          const d = await this._request("POST", `/api/v1/exposed/${args.actionId}/execute/`, body);
          return {
            success: true,
            preview: d,
            message: "Preview only — no action executed.",
          };
        }
        default:
          return { error: `Unknown Zapier tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Zapier error: ${e.message}` };
    }
  }
}

module.exports = ZapierConnector;
