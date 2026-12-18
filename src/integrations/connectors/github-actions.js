// ============================================
// YOYAI GitHub Actions Connector
// CI/CD workflow trigger and monitoring
// Auth: Personal Access Token
// API: https://docs.github.com/en/rest/actions
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class GitHubActionsConnector extends BaseConnector {
  constructor() {
    super("github-actions", {
      name: "GitHub Actions",
      category: "developer",
      authType: "apikey",
      description: "Trigger, monitor and manage CI/CD workflows and pipeline runs in GitHub Actions.",
      requiredFields: [
        {
          key: "token",
          label: "Personal Access Token",
          type: "password",
          placeholder: "ghp_xxx...",
          help: "github.com → Settings → Developer settings → Personal access tokens → Fine-grained or Classic. Needs: actions:read+write, repo.",
        },
        {
          key: "owner",
          label: "Default Owner/Org",
          type: "text",
          placeholder: "yourname",
          help: "GitHub username or org name used as default for all calls.",
        },
      ],
      tools: [
        {
          name: "list_workflows",
          description: "List all workflows in a repository.",
          parameters: {
            type: "object",
            properties: { repo: { type: "string" }, owner: { type: "string" } },
            required: ["repo"],
          },
        },
        {
          name: "get_workflow",
          description: "Get workflow details by ID or filename.",
          parameters: {
            type: "object",
            properties: {
              repo: { type: "string" },
              workflowId: {
                type: "string",
                description: "Workflow ID or filename e.g. ci.yml",
              },
              owner: { type: "string" },
            },
            required: ["repo", "workflowId"],
          },
        },
        {
          name: "trigger_workflow",
          description: "Manually trigger a workflow_dispatch workflow.",
          parameters: {
            type: "object",
            properties: {
              repo: { type: "string" },
              workflowId: { type: "string" },
              ref: {
                type: "string",
                default: "main",
                description: "Branch or tag to run on",
              },
              inputs: {
                type: "object",
                description: "Workflow input parameters",
              },
              owner: { type: "string" },
            },
            required: ["repo", "workflowId"],
          },
        },
        {
          name: "list_runs",
          description: "List recent workflow runs for a repo or specific workflow.",
          parameters: {
            type: "object",
            properties: {
              repo: { type: "string" },
              workflowId: { type: "string" },
              branch: { type: "string" },
              status: {
                type: "string",
                enum: ["queued", "in_progress", "completed", "failure", "success", "cancelled"],
              },
              limit: { type: "number", default: 10 },
              owner: { type: "string" },
            },
            required: ["repo"],
          },
        },
        {
          name: "get_run",
          description: "Get details of a specific workflow run.",
          parameters: {
            type: "object",
            properties: {
              repo: { type: "string" },
              runId: { type: "string" },
              owner: { type: "string" },
            },
            required: ["repo", "runId"],
          },
        },
        {
          name: "cancel_run",
          description: "Cancel an in-progress workflow run.",
          parameters: {
            type: "object",
            properties: {
              repo: { type: "string" },
              runId: { type: "string" },
              owner: { type: "string" },
            },
            required: ["repo", "runId"],
          },
        },
        {
          name: "re_run",
          description: "Re-run all jobs in a workflow run.",
          parameters: {
            type: "object",
            properties: {
              repo: { type: "string" },
              runId: { type: "string" },
              owner: { type: "string" },
            },
            required: ["repo", "runId"],
          },
        },
        {
          name: "list_run_jobs",
          description: "List jobs in a workflow run with step details.",
          parameters: {
            type: "object",
            properties: {
              repo: { type: "string" },
              runId: { type: "string" },
              owner: { type: "string" },
            },
            required: ["repo", "runId"],
          },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "api.github.com",
        port: 443,
        path,
        method,
        headers: {
          Authorization: `Bearer ${this.credentials?.token || ""}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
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
            if (res.statusCode === 401) return reject(new Error("Invalid GitHub token."));
            if (res.statusCode === 404)
              return reject(new Error("GitHub resource not found. Check repo name and permissions."));
            if (res.statusCode >= 400) return reject(new Error(json.message || `GitHub error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid GitHub API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("GitHub API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  _owner(args) {
    return args.owner || this.credentials?.owner || "";
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.token)
        return {
          success: false,
          message: "Personal Access Token is required.",
        };
      const d = await this._request("GET", "/user");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `GitHub Actions connected: ${d.login} (${d.name || "no name"})`,
      };
    } catch (e) {
      return { success: false, message: `GitHub Actions: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "GitHub Actions is not connected." };
    const owner = this._owner(args);
    const repo = args.repo;
    try {
      switch (toolName) {
        case "list_workflows": {
          const d = await this._request("GET", `/repos/${owner}/${repo}/actions/workflows`);
          return {
            success: true,
            count: d.total_count,
            workflows: (d.workflows || []).map((w) => ({
              id: w.id,
              name: w.name,
              state: w.state,
              path: w.path,
              url: w.html_url,
            })),
          };
        }
        case "get_workflow": {
          const d = await this._request("GET", `/repos/${owner}/${repo}/actions/workflows/${args.workflowId}`);
          return {
            success: true,
            workflow: {
              id: d.id,
              name: d.name,
              state: d.state,
              path: d.path,
              url: d.html_url,
              badgeUrl: d.badge_url,
            },
          };
        }
        case "trigger_workflow": {
          await this._request("POST", `/repos/${owner}/${repo}/actions/workflows/${args.workflowId}/dispatches`, {
            ref: args.ref || "main",
            inputs: args.inputs || {},
          });
          return {
            success: true,
            message: `Workflow "${args.workflowId}" triggered on ${repo}:${args.ref || "main"}.`,
          };
        }
        case "list_runs": {
          let q = `/repos/${owner}/${repo}/actions/runs?per_page=${args.limit || 10}`;
          if (args.workflowId)
            q = `/repos/${owner}/${repo}/actions/workflows/${args.workflowId}/runs?per_page=${args.limit || 10}`;
          if (args.branch) q += `&branch=${args.branch}`;
          if (args.status) q += `&status=${args.status}`;
          const d = await this._request("GET", q);
          return {
            success: true,
            runs: (d.workflow_runs || []).map((r) => ({
              id: r.id,
              name: r.name,
              status: r.status,
              conclusion: r.conclusion,
              branch: r.head_branch,
              commitSha: r.head_sha?.slice(0, 7),
              startedAt: r.run_started_at,
              url: r.html_url,
            })),
          };
        }
        case "get_run": {
          const d = await this._request("GET", `/repos/${owner}/${repo}/actions/runs/${args.runId}`);
          return {
            success: true,
            run: {
              id: d.id,
              name: d.name,
              status: d.status,
              conclusion: d.conclusion,
              branch: d.head_branch,
              commitSha: d.head_sha?.slice(0, 7),
              runDurationMs: d.run_duration_ms,
              startedAt: d.run_started_at,
              url: d.html_url,
            },
          };
        }
        case "cancel_run": {
          await this._request("POST", `/repos/${owner}/${repo}/actions/runs/${args.runId}/cancel`);
          return {
            success: true,
            message: `Run ${args.runId} cancel requested.`,
          };
        }
        case "re_run": {
          await this._request("POST", `/repos/${owner}/${repo}/actions/runs/${args.runId}/rerun`);
          return {
            success: true,
            message: `Run ${args.runId} re-run triggered.`,
          };
        }
        case "list_run_jobs": {
          const d = await this._request("GET", `/repos/${owner}/${repo}/actions/runs/${args.runId}/jobs`);
          return {
            success: true,
            jobs: (d.jobs || []).map((j) => ({
              id: j.id,
              name: j.name,
              status: j.status,
              conclusion: j.conclusion,
              startedAt: j.started_at,
              completedAt: j.completed_at,
              steps: j.steps?.map((s) => ({
                name: s.name,
                status: s.status,
                conclusion: s.conclusion,
                number: s.number,
              })),
            })),
          };
        }
        default:
          return { error: `Unknown GitHub Actions tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `GitHub Actions error: ${e.message}` };
    }
  }
}

module.exports = GitHubActionsConnector;
