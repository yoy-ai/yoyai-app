// ============================================
// YOYAI n8n Connector
// Self-hosted / cloud workflow automation
// Auth: API Key
// API: https://docs.n8n.io/api
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");
const http = require("http");

class N8nConnector extends BaseConnector {
  constructor() {
    super("n8n", {
      name: "n8n",
      category: "automation",
      authType: "apikey",
      description: "Trigger workflows, manage executions and activate/deactivate workflows in your n8n instance.",
      requiredFields: [
        {
          key: "apiKey",
          label: "API Key",
          type: "password",
          placeholder: "n8n_api_xxx...",
          help: "n8n → Settings → n8n API → API Keys → Create Key",
        },
        {
          key: "instanceUrl",
          label: "Instance URL",
          type: "text",
          placeholder: "https://n8n.yoursite.com",
          help: "Your n8n instance URL. For n8n Cloud: https://xxx.app.n8n.cloud. For self-hosted: your server URL.",
        },
      ],
      tools: [
        {
          name: "list_workflows",
          description: "List all workflows.",
          parameters: {
            type: "object",
            properties: {
              active: {
                type: "boolean",
                description: "Filter by active status",
              },
              limit: { type: "number", default: 20 },
            },
            required: [],
          },
        },
        {
          name: "get_workflow",
          description: "Get workflow details.",
          parameters: {
            type: "object",
            properties: { workflowId: { type: "string" } },
            required: ["workflowId"],
          },
        },
        {
          name: "activate_workflow",
          description: "Activate a workflow.",
          parameters: {
            type: "object",
            properties: { workflowId: { type: "string" } },
            required: ["workflowId"],
          },
        },
        {
          name: "deactivate_workflow",
          description: "Deactivate a workflow.",
          parameters: {
            type: "object",
            properties: { workflowId: { type: "string" } },
            required: ["workflowId"],
          },
        },
        {
          name: "trigger_workflow",
          description: "Trigger a workflow via its webhook URL.",
          parameters: {
            type: "object",
            properties: {
              webhookPath: {
                type: "string",
                description: "Webhook path e.g. my-trigger (without /webhook/)",
              },
              data: { type: "object" },
              method: {
                type: "string",
                enum: ["GET", "POST"],
                default: "POST",
              },
            },
            required: ["webhookPath"],
          },
        },
        {
          name: "list_executions",
          description: "List recent workflow executions.",
          parameters: {
            type: "object",
            properties: {
              workflowId: { type: "string" },
              limit: { type: "number", default: 20 },
              status: {
                type: "string",
                enum: ["running", "success", "error", "waiting"],
                description: "Filter by status",
              },
            },
            required: [],
          },
        },
        {
          name: "get_execution",
          description: "Get details of a specific execution.",
          parameters: {
            type: "object",
            properties: { executionId: { type: "string" } },
            required: ["executionId"],
          },
        },
        {
          name: "delete_execution",
          description: "Delete an execution record.",
          parameters: {
            type: "object",
            properties: { executionId: { type: "string" } },
            required: ["executionId"],
          },
        },
      ],
    });
  }

  _baseUrl() {
    return (this.credentials?.instanceUrl || "").replace(/\/$/, "");
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const url = new URL(`${this._baseUrl()}/api/v1${path}`);
      const isHttps = url.protocol === "https:";
      const mod = isHttps ? https : http;
      const opts = {
        hostname: url.hostname,
        port: url.port || (isHttps ? 443 : 80),
        path: url.pathname + url.search,
        method,
        headers: {
          "X-N8N-API-KEY": this.credentials?.apiKey || "",
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": "YOY-AI/1.0",
        },
      };
      const req = mod.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            if (res.statusCode === 204) return resolve({});
            const json = JSON.parse(data);
            if (res.statusCode === 401) return reject(new Error("Invalid n8n API key."));
            if (res.statusCode === 404) return reject(new Error("n8n resource not found."));
            if (res.statusCode >= 400) return reject(new Error(json.message || `n8n error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid n8n API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("n8n API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  _webhookRequest(method, webhookPath, data) {
    return new Promise((resolve, reject) => {
      const post = data ? JSON.stringify(data) : "";
      const url = new URL(`${this._baseUrl()}/webhook/${webhookPath}`);
      const isHttps = url.protocol === "https:";
      const mod = isHttps ? https : http;
      const opts = {
        hostname: url.hostname,
        port: url.port || (isHttps ? 443 : 80),
        path: url.pathname,
        method,
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "YOY-AI/1.0",
        },
      };
      const req = mod.request(opts, (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => {
          try {
            resolve({ statusCode: res.statusCode, data: JSON.parse(body) });
          } catch {
            resolve({ statusCode: res.statusCode, data: body });
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(30000, () => {
        req.destroy();
        reject(new Error("n8n webhook timeout"));
      });
      if (post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiKey) return { success: false, message: "API Key is required." };
      if (!this.credentials?.instanceUrl) return { success: false, message: "Instance URL is required." };
      const d = await this._request("GET", "/workflows?limit=1");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `n8n connected to ${this._baseUrl()}. ${d.count || 0} workflows found.`,
      };
    } catch (e) {
      return { success: false, message: `n8n: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "n8n is not connected." };
    try {
      switch (toolName) {
        case "list_workflows": {
          let q = `?limit=${args.limit || 20}`;
          if (args.active !== undefined) q += `&active=${args.active}`;
          const d = await this._request("GET", `/workflows${q}`);
          return {
            success: true,
            workflows: (d.data || []).map((w) => ({
              id: w.id,
              name: w.name,
              active: w.active,
              createdAt: w.createdAt,
              updatedAt: w.updatedAt,
            })),
          };
        }
        case "get_workflow": {
          const d = await this._request("GET", `/workflows/${args.workflowId}`);
          return {
            success: true,
            workflow: {
              id: d.id,
              name: d.name,
              active: d.active,
              nodes: d.nodes?.length,
              createdAt: d.createdAt,
            },
          };
        }
        case "activate_workflow": {
          await this._request("PATCH", `/workflows/${args.workflowId}/activate`);
          return {
            success: true,
            message: `Workflow ${args.workflowId} activated.`,
          };
        }
        case "deactivate_workflow": {
          await this._request("PATCH", `/workflows/${args.workflowId}/deactivate`);
          return {
            success: true,
            message: `Workflow ${args.workflowId} deactivated.`,
          };
        }
        case "trigger_workflow": {
          const d = await this._webhookRequest(args.method || "POST", args.webhookPath, args.data || {});
          return { success: true, statusCode: d.statusCode, response: d.data };
        }
        case "list_executions": {
          let q = `?limit=${args.limit || 20}`;
          if (args.workflowId) q += `&workflowId=${args.workflowId}`;
          if (args.status) q += `&status=${args.status}`;
          const d = await this._request("GET", `/executions${q}`);
          return {
            success: true,
            executions: (d.data || []).map((e) => ({
              id: e.id,
              workflowId: e.workflowId,
              status: e.status,
              startedAt: e.startedAt,
              stoppedAt: e.stoppedAt,
            })),
          };
        }
        case "get_execution": {
          const d = await this._request("GET", `/executions/${args.executionId}?includeData=false`);
          return {
            success: true,
            execution: {
              id: d.id,
              status: d.status,
              workflowId: d.workflowId,
              startedAt: d.startedAt,
              stoppedAt: d.stoppedAt,
              error: d.data?.resultData?.error?.message,
            },
          };
        }
        case "delete_execution": {
          await this._request("DELETE", `/executions/${args.executionId}`);
          return {
            success: true,
            message: `Execution ${args.executionId} deleted.`,
          };
        }
        default:
          return { error: `Unknown n8n tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `n8n error: ${e.message}` };
    }
  }
}

module.exports = N8nConnector;
