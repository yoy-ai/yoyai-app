// ============================================
// YOYAI Make.com Connector (formerly Integromat)
// Advanced visual automation platform
// Auth: API Token
// API: https://www.make.com/en/api-documentation
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class MakeConnector extends BaseConnector {
  constructor() {
    super("make", {
      name: "Make.com",
      category: "automation",
      authType: "apikey",
      description: "List scenarios, trigger runs, inspect executions and manage webhooks in Make.com.",
      requiredFields: [
        {
          key: "apiToken",
          label: "API Token",
          type: "password",
          placeholder: "xxx...",
          help: "make.com → Profile → API → Create a new API token",
        },
        {
          key: "teamId",
          label: "Team ID",
          type: "text",
          placeholder: "123456",
          help: "make.com → Team Settings → Team ID (shown in the URL). Required for listing scenarios.",
        },
        {
          key: "region",
          label: "Region",
          type: "text",
          placeholder: "eu1",
          help: "Your Make.com region: eu1, eu2, us1, us2. Check your Make URL: app.{region}.make.com",
        },
      ],
      tools: [
        {
          name: "list_scenarios",
          description: "List all automation scenarios.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              isActive: {
                type: "boolean",
                description: "Filter by active status",
              },
            },
            required: [],
          },
        },
        {
          name: "get_scenario",
          description: "Get scenario details.",
          parameters: {
            type: "object",
            properties: { scenarioId: { type: "string" } },
            required: ["scenarioId"],
          },
        },
        {
          name: "run_scenario",
          description: "Manually trigger a scenario run.",
          parameters: {
            type: "object",
            properties: { scenarioId: { type: "string" } },
            required: ["scenarioId"],
          },
        },
        {
          name: "activate_scenario",
          description: "Activate (enable) a scenario.",
          parameters: {
            type: "object",
            properties: { scenarioId: { type: "string" } },
            required: ["scenarioId"],
          },
        },
        {
          name: "deactivate_scenario",
          description: "Deactivate (disable) a scenario.",
          parameters: {
            type: "object",
            properties: { scenarioId: { type: "string" } },
            required: ["scenarioId"],
          },
        },
        {
          name: "list_executions",
          description: "List recent executions for a scenario.",
          parameters: {
            type: "object",
            properties: {
              scenarioId: { type: "string" },
              limit: { type: "number", default: 10 },
            },
            required: ["scenarioId"],
          },
        },
        {
          name: "trigger_webhook",
          description: "Send data to a Make.com custom webhook to trigger a scenario.",
          parameters: {
            type: "object",
            properties: {
              webhookUrl: { type: "string" },
              data: { type: "object" },
            },
            required: ["webhookUrl", "data"],
          },
        },
        {
          name: "list_connections",
          description: "List all saved connections/integrations.",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
  }

  _host() {
    const region = this.credentials?.region || "eu1";
    return `${region}.make.com`;
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: this._host(),
        port: 443,
        path: `/api/v2${path}`,
        method,
        headers: {
          Authorization: `Token ${this.credentials?.apiToken || ""}`,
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
            if (res.statusCode === 401) return reject(new Error("Invalid Make.com API token."));
            if (res.statusCode >= 400)
              return reject(new Error(json.message || json.detail || `Make error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Make.com API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Make.com API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  _webhookPost(url, data) {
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
        reject(new Error("Make.com webhook timeout"));
      });
      req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiToken) return { success: false, message: "API Token is required." };
      if (!this.credentials?.teamId) return { success: false, message: "Team ID is required." };
      const d = await this._request("GET", `/teams/${this.credentials.teamId}`);
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Make.com connected: Team "${d.team?.name || d.name || this.credentials.teamId}"`,
      };
    } catch (e) {
      return { success: false, message: `Make.com: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Make.com is not connected." };
    const team = this.credentials.teamId;
    try {
      switch (toolName) {
        case "list_scenarios": {
          let q = `?teamId=${team}&pg[limit]=${args.limit || 20}`;
          if (args.isActive !== undefined) q += `&isActive=${args.isActive}`;
          const d = await this._request("GET", `/scenarios${q}`);
          return {
            success: true,
            scenarios: (d.scenarios || []).map((s) => ({
              id: s.id,
              name: s.name,
              isActive: s.isActive,
              scheduling: s.scheduling?.type,
              lastRun: s.lastEdit,
            })),
          };
        }
        case "get_scenario": {
          const d = await this._request("GET", `/scenarios/${args.scenarioId}`);
          const s = d.scenario;
          return {
            success: true,
            scenario: {
              id: s.id,
              name: s.name,
              isActive: s.isActive,
              description: s.description,
              moduleCount: s.blueprint?.modules?.length,
            },
          };
        }
        case "run_scenario": {
          const d = await this._request("POST", `/scenarios/${args.scenarioId}/run`);
          return {
            success: true,
            executionId: d.executionId,
            message: `Scenario ${args.scenarioId} triggered.`,
          };
        }
        case "activate_scenario": {
          await this._request("PATCH", `/scenarios/${args.scenarioId}`, {
            isActive: true,
          });
          return {
            success: true,
            message: `Scenario ${args.scenarioId} activated.`,
          };
        }
        case "deactivate_scenario": {
          await this._request("PATCH", `/scenarios/${args.scenarioId}`, {
            isActive: false,
          });
          return {
            success: true,
            message: `Scenario ${args.scenarioId} deactivated.`,
          };
        }
        case "list_executions": {
          const d = await this._request("GET", `/scenarios/${args.scenarioId}/logs?pg[limit]=${args.limit || 10}`);
          return {
            success: true,
            executions: (d.scenarioLogs || []).map((e) => ({
              id: e.id,
              status: e.status,
              duration: e.duration,
              operations: e.operations,
              dataTransfer: e.dataTransfer,
              timestamp: e.timestamp,
            })),
          };
        }
        case "trigger_webhook": {
          const d = await this._webhookPost(args.webhookUrl, args.data);
          return {
            success: true,
            statusCode: d.statusCode,
            response: d.body.slice(0, 200),
          };
        }
        case "list_connections": {
          const d = await this._request("GET", `/connections?teamId=${team}`);
          return {
            success: true,
            connections: (d.connections || []).map((c) => ({
              id: c.id,
              name: c.name,
              accountName: c.accountName,
              type: c.type,
            })),
          };
        }
        default:
          return { error: `Unknown Make.com tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Make.com error: ${e.message}` };
    }
  }
}

module.exports = MakeConnector;
