// ============================================
// YOYAI Vercel Connector
// Frontend cloud — deployments, domains, env vars
// Auth: API Token
// API: https://vercel.com/docs/rest-api
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class VercelConnector extends BaseConnector {
  constructor() {
    super("vercel", {
      name: "Vercel",
      category: "developer",
      authType: "apikey",
      description: "Manage deployments, domains, environment variables and project settings in Vercel.",
      requiredFields: [
        {
          key: "apiToken",
          label: "API Token",
          type: "password",
          placeholder: "xxx...",
          help: "vercel.com → Account Settings → Tokens → Create Token",
        },
        {
          key: "teamId",
          label: "Team ID (optional)",
          type: "text",
          placeholder: "team_xxx",
          help: "Required if your projects are in a Vercel Team. Account Settings → Teams → Your Team → ID",
        },
      ],
      tools: [
        {
          name: "list_projects",
          description: "List all Vercel projects.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 20 } },
            required: [],
          },
        },
        {
          name: "get_project",
          description: "Get project details.",
          parameters: {
            type: "object",
            properties: { projectId: { type: "string" } },
            required: ["projectId"],
          },
        },
        {
          name: "list_deployments",
          description: "List recent deployments for a project.",
          parameters: {
            type: "object",
            properties: {
              projectId: { type: "string" },
              limit: { type: "number", default: 10 },
            },
            required: ["projectId"],
          },
        },
        {
          name: "get_deployment",
          description: "Get deployment details and status.",
          parameters: {
            type: "object",
            properties: { deploymentId: { type: "string" } },
            required: ["deploymentId"],
          },
        },
        {
          name: "cancel_deployment",
          description: "Cancel a running deployment.",
          parameters: {
            type: "object",
            properties: { deploymentId: { type: "string" } },
            required: ["deploymentId"],
          },
        },
        {
          name: "list_domains",
          description: "List domains on a project.",
          parameters: {
            type: "object",
            properties: { projectId: { type: "string" } },
            required: ["projectId"],
          },
        },
        {
          name: "list_env_vars",
          description: "List environment variables for a project.",
          parameters: {
            type: "object",
            properties: { projectId: { type: "string" } },
            required: ["projectId"],
          },
        },
        {
          name: "add_env_var",
          description: "Add or update an environment variable.",
          parameters: {
            type: "object",
            properties: {
              projectId: { type: "string" },
              key: { type: "string" },
              value: { type: "string" },
              target: {
                type: "array",
                items: {
                  type: "string",
                  enum: ["production", "preview", "development"],
                },
                default: ["production", "preview", "development"],
              },
            },
            required: ["projectId", "key", "value"],
          },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const team = this.credentials?.teamId ? `?teamId=${this.credentials.teamId}` : "";
      const sep = team ? "&" : "?";
      const fullPath = path.includes("?") ? `${path}${sep}${team.slice(1)}` : `${path}${team}`;
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "api.vercel.com",
        port: 443,
        path: fullPath,
        method,
        headers: {
          Authorization: `Bearer ${this.credentials?.apiToken || ""}`,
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
            if (res.statusCode === 401) return reject(new Error("Invalid Vercel API token."));
            if (res.statusCode === 403) return reject(new Error("Vercel: Access forbidden. Check token permissions."));
            if (res.statusCode >= 400)
              return reject(new Error(json.error?.message || `Vercel error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Vercel API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Vercel API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiToken) return { success: false, message: "API Token is required." };
      const d = await this._request("GET", "/v2/user");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Vercel connected: ${d.user?.name || d.user?.email || "Account verified"}`,
      };
    } catch (e) {
      return { success: false, message: `Vercel: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Vercel is not connected." };
    try {
      switch (toolName) {
        case "list_projects": {
          const d = await this._request("GET", `/v9/projects?limit=${args.limit || 20}`);
          return {
            success: true,
            projects: (d.projects || []).map((p) => ({
              id: p.id,
              name: p.name,
              framework: p.framework,
              domain: p.alias?.[0]?.domain,
              updatedAt: p.updatedAt ? new Date(p.updatedAt).toISOString() : null,
            })),
          };
        }
        case "get_project": {
          const d = await this._request("GET", `/v9/projects/${args.projectId}`);
          return {
            success: true,
            project: {
              id: d.id,
              name: d.name,
              framework: d.framework,
              domains: (d.alias || []).map((a) => a.domain),
              link: d.link,
              updatedAt: d.updatedAt ? new Date(d.updatedAt).toISOString() : null,
            },
          };
        }
        case "list_deployments": {
          const d = await this._request("GET", `/v6/deployments?projectId=${args.projectId}&limit=${args.limit || 10}`);
          return {
            success: true,
            deployments: (d.deployments || []).map((dep) => ({
              id: dep.uid,
              url: dep.url,
              state: dep.state,
              createdAt: dep.created ? new Date(dep.created).toISOString() : null,
              branch: dep.meta?.githubCommitRef || dep.meta?.gitlabCommitRef,
            })),
          };
        }
        case "get_deployment": {
          const d = await this._request("GET", `/v13/deployments/${args.deploymentId}`);
          return {
            success: true,
            deployment: {
              id: d.id,
              url: d.url,
              state: d.readyState,
              createdAt: d.createdAt ? new Date(d.createdAt).toISOString() : null,
              buildLogs: d.buildLogsUrl,
            },
          };
        }
        case "cancel_deployment": {
          await this._request("PATCH", `/v12/deployments/${args.deploymentId}/cancel`);
          return {
            success: true,
            message: `Deployment ${args.deploymentId} cancelled.`,
          };
        }
        case "list_domains": {
          const d = await this._request("GET", `/v9/projects/${args.projectId}/domains`);
          return {
            success: true,
            domains: (d.domains || []).map((dom) => ({
              name: dom.name,
              verified: dom.verified,
              redirect: dom.redirect,
              configuredBy: dom.configuredBy,
            })),
          };
        }
        case "list_env_vars": {
          const d = await this._request("GET", `/v9/projects/${args.projectId}/env`);
          return {
            success: true,
            envVars: (d.envs || []).map((e) => ({
              key: e.key,
              target: e.target,
              type: e.type,
              updatedAt: e.updatedAt ? new Date(e.updatedAt).toISOString() : null,
            })),
          };
        }
        case "add_env_var": {
          const body = {
            key: args.key,
            value: args.value,
            target: args.target || ["production", "preview", "development"],
            type: "encrypted",
          };
          await this._request("POST", `/v10/projects/${args.projectId}/env`, body);
          return {
            success: true,
            message: `Environment variable "${args.key}" added to project ${args.projectId}.`,
          };
        }
        default:
          return { error: `Unknown Vercel tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Vercel error: ${e.message}` };
    }
  }
}

module.exports = VercelConnector;
