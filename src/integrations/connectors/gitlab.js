// ============================================
// YOYAI GitLab Connector
// 30M+ developers, widely used in enterprise & open source
// Auth: Personal Access Token (gitlab.com → Profile → Access Tokens)
// API: https://docs.gitlab.com/ee/api/
// Supports: gitlab.com + self-hosted instances
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");
const http = require("http");
const { URL } = require("url");

class GitLabConnector extends BaseConnector {
  constructor() {
    super("gitlab", {
      name: "GitLab",
      category: "developer",
      authType: "apikey",
      description:
        "Manage GitLab issues, merge requests, pipelines and projects via REST API. Works with gitlab.com and self-hosted instances.",
      requiredFields: [
        {
          key: "accessToken",
          label: "Personal Access Token",
          type: "password",
          placeholder: "glpat-...",
          help: "gitlab.com → Profile (top right) → Preferences → Access Tokens → Create token with api scope",
        },
        {
          key: "baseUrl",
          label: "GitLab URL (optional)",
          type: "url",
          placeholder: "https://gitlab.com",
          help: "Leave blank for gitlab.com. Enter your self-hosted URL if applicable.",
        },
      ],
      tools: [
        {
          name: "list_projects",
          description: "List your GitLab projects.",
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
          name: "list_issues",
          description: "List issues in a project.",
          parameters: {
            type: "object",
            properties: {
              projectId: { type: "string" },
              state: {
                type: "string",
                enum: ["opened", "closed", "all"],
                default: "opened",
              },
              limit: { type: "number", default: 20 },
            },
            required: ["projectId"],
          },
        },
        {
          name: "create_issue",
          description: "Create a new issue in a project.",
          parameters: {
            type: "object",
            properties: {
              projectId: { type: "string" },
              title: { type: "string" },
              description: { type: "string" },
              labels: { type: "string", description: "Comma-separated labels" },
              assigneeId: { type: "number" },
            },
            required: ["projectId", "title"],
          },
        },
        {
          name: "close_issue",
          description: "Close an issue.",
          parameters: {
            type: "object",
            properties: {
              projectId: { type: "string" },
              issueIid: { type: "number" },
            },
            required: ["projectId", "issueIid"],
          },
        },
        {
          name: "list_merge_requests",
          description: "List merge requests in a project.",
          parameters: {
            type: "object",
            properties: {
              projectId: { type: "string" },
              state: {
                type: "string",
                enum: ["opened", "closed", "merged", "all"],
                default: "opened",
              },
              limit: { type: "number", default: 20 },
            },
            required: ["projectId"],
          },
        },
        {
          name: "create_merge_request",
          description: "Create a merge request.",
          parameters: {
            type: "object",
            properties: {
              projectId: { type: "string" },
              sourceBranch: { type: "string" },
              targetBranch: { type: "string", default: "main" },
              title: { type: "string" },
              description: { type: "string" },
            },
            required: ["projectId", "sourceBranch", "title"],
          },
        },
        {
          name: "list_pipelines",
          description: "List recent CI/CD pipelines.",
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
          name: "list_branches",
          description: "List branches in a project.",
          parameters: {
            type: "object",
            properties: {
              projectId: { type: "string" },
              search: { type: "string" },
            },
            required: ["projectId"],
          },
        },
        {
          name: "get_project",
          description: "Get details of a project.",
          parameters: {
            type: "object",
            properties: {
              projectId: {
                type: "string",
                description: "Numeric ID or namespace/project slug",
              },
            },
            required: ["projectId"],
          },
        },
      ],
    });
  }

  _baseUrl() {
    const raw = (this.credentials?.baseUrl || "https://gitlab.com").replace(/\/$/, "");
    return raw;
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const base = this._baseUrl();
      const parsed = new URL(`${base}/api/v4${path}`);
      const isHttps = parsed.protocol === "https:";
      const lib = isHttps ? https : http;
      const postData = body ? JSON.stringify(body) : "";
      const options = {
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: parsed.pathname + (parsed.search || ""),
        method,
        headers: {
          "PRIVATE-TOKEN": this.credentials?.accessToken || "",
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": "YOY-AI/1.0",
        },
      };
      const req = lib.request(options, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            const json = JSON.parse(data);
            if (res.statusCode === 401) return reject(new Error("Invalid GitLab token. Please regenerate it."));
            if (res.statusCode === 404) return reject(new Error(`GitLab resource not found: ${path}`));
            if (res.statusCode >= 400)
              return reject(new Error(json.message || json.error || `GitLab API error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            if (res.statusCode === 204) return resolve({});
            reject(new Error("Invalid GitLab API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("GitLab API timeout"));
      });
      if (method !== "GET" && postData) req.write(postData);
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
      const d = await this._request("GET", "/user");
      this.connected = true;
      this.accountEmail = d.email || d.username;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `GitLab connected as @${d.username} (${d.name})`,
      };
    } catch (e) {
      return { success: false, message: `GitLab: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "GitLab is not connected." };
    try {
      switch (toolName) {
        case "get_project": {
          const d = await this._request("GET", `/projects/${encodeURIComponent(args.projectId)}`);
          return {
            success: true,
            project: {
              id: d.id,
              name: d.name,
              path: d.path_with_namespace,
              url: d.web_url,
              description: d.description,
              stars: d.star_count,
              openIssues: d.open_issues_count,
              defaultBranch: d.default_branch,
            },
          };
        }
        case "list_projects": {
          const q = args.search ? `&search=${encodeURIComponent(args.search)}` : "";
          const d = await this._request(
            "GET",
            `/projects?membership=true&per_page=${args.limit || 20}&order_by=last_activity_at${q}`,
          );
          return {
            success: true,
            projects: (Array.isArray(d) ? d : []).map((p) => ({
              id: p.id,
              name: p.name,
              path: p.path_with_namespace,
              url: p.web_url,
              lastActivity: p.last_activity_at,
            })),
          };
        }
        case "list_issues": {
          const d = await this._request(
            "GET",
            `/projects/${encodeURIComponent(args.projectId)}/issues?state=${args.state || "opened"}&per_page=${args.limit || 20}&order_by=updated_at`,
          );
          return {
            success: true,
            issues: (Array.isArray(d) ? d : []).map((i) => ({
              iid: i.iid,
              id: i.id,
              title: i.title,
              state: i.state,
              author: i.author?.username,
              assignee: i.assignee?.username,
              labels: i.labels,
              createdAt: i.created_at,
              url: i.web_url,
            })),
          };
        }
        case "create_issue": {
          const body = { title: args.title };
          if (args.description) body.description = args.description;
          if (args.labels) body.labels = args.labels;
          if (args.assigneeId) body.assignee_ids = [args.assigneeId];
          const d = await this._request("POST", `/projects/${encodeURIComponent(args.projectId)}/issues`, body);
          return {
            success: true,
            issue: {
              iid: d.iid,
              title: d.title,
              url: d.web_url,
              state: d.state,
            },
          };
        }
        case "close_issue": {
          const d = await this._request(
            "PUT",
            `/projects/${encodeURIComponent(args.projectId)}/issues/${args.issueIid}`,
            { state_event: "close" },
          );
          return { success: true, issue: { iid: d.iid, state: d.state } };
        }
        case "list_merge_requests": {
          const d = await this._request(
            "GET",
            `/projects/${encodeURIComponent(args.projectId)}/merge_requests?state=${args.state || "opened"}&per_page=${args.limit || 20}&order_by=updated_at`,
          );
          return {
            success: true,
            mergeRequests: (Array.isArray(d) ? d : []).map((m) => ({
              iid: m.iid,
              title: m.title,
              state: m.state,
              sourceBranch: m.source_branch,
              targetBranch: m.target_branch,
              author: m.author?.username,
              url: m.web_url,
            })),
          };
        }
        case "create_merge_request": {
          const body = {
            source_branch: args.sourceBranch,
            target_branch: args.targetBranch || "main",
            title: args.title,
          };
          if (args.description) body.description = args.description;
          const d = await this._request("POST", `/projects/${encodeURIComponent(args.projectId)}/merge_requests`, body);
          return {
            success: true,
            mr: { iid: d.iid, title: d.title, state: d.state, url: d.web_url },
          };
        }
        case "list_pipelines": {
          const d = await this._request(
            "GET",
            `/projects/${encodeURIComponent(args.projectId)}/pipelines?per_page=${args.limit || 10}&order_by=updated_at`,
          );
          return {
            success: true,
            pipelines: (Array.isArray(d) ? d : []).map((p) => ({
              id: p.id,
              status: p.status,
              ref: p.ref,
              sha: p.sha?.slice(0, 8),
              createdAt: p.created_at,
              webUrl: p.web_url,
            })),
          };
        }
        case "list_branches": {
          const q = args.search ? `&search=${encodeURIComponent(args.search)}` : "";
          const d = await this._request(
            "GET",
            `/projects/${encodeURIComponent(args.projectId)}/repository/branches?per_page=30${q}`,
          );
          return {
            success: true,
            branches: (Array.isArray(d) ? d : []).map((b) => ({
              name: b.name,
              default: b.default,
              protected: b.protected,
              lastCommit: b.commit?.short_id,
            })),
          };
        }
        default:
          return { error: `Unknown GitLab tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `GitLab error: ${e.message}` };
    }
  }
}

module.exports = GitLabConnector;
