// ============================================
// YOYAI GitHub Connector
// Auth: Personal access token
// Tools: list_repos, list_issues, create_issue, search_code, get_repo_info
// ============================================

const BaseConnector = require("../base-connector");

class GitHubConnector extends BaseConnector {
  constructor() {
    super("github", {
      name: "GitHub",
      category: "devops",
      authType: "token",
      description: "Manage repositories, issues, and search code on GitHub.",
      requiredFields: [
        {
          key: "token",
          label: "Personal Access Token",
          type: "password",
          placeholder: "ghp_xxx",
          help: "GitHub → Settings → Developer settings → Personal access tokens → Generate new token (repo scope needed)",
        },
      ],
      tools: [
        {
          name: "list_repos",
          description: "List your GitHub repositories.",
          parameters: {
            type: "object",
            properties: {
              sort: { type: "string", description: "Sort by: updated, created, pushed", default: "updated" },
              per_page: { type: "number", description: "Number of repos to return", default: 30 },
            },
            required: [],
          },
        },
        {
          name: "list_issues",
          description: "List issues in a repository.",
          parameters: {
            type: "object",
            properties: {
              owner: { type: "string", description: "Repository owner (username or org)" },
              repo: { type: "string", description: "Repository name" },
              state: { type: "string", description: "Filter: open, closed, all", default: "open" },
            },
            required: ["owner", "repo"],
          },
        },
        {
          name: "create_issue",
          description: "Create a new issue in a repository.",
          parameters: {
            type: "object",
            properties: {
              owner: { type: "string", description: "Repository owner" },
              repo: { type: "string", description: "Repository name" },
              title: { type: "string", description: "Issue title" },
              body: { type: "string", description: "Issue description", default: "" },
            },
            required: ["owner", "repo", "title"],
          },
        },
        {
          name: "search_code",
          description: "Search for code across GitHub.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string", description: "Search query (e.g., filename:package.json)" },
              per_page: { type: "number", description: "Number of results", default: 30 },
            },
            required: ["query"],
          },
        },
        {
          name: "get_repo_info",
          description: "Get information about a repository.",
          parameters: {
            type: "object",
            properties: {
              owner: { type: "string", description: "Repository owner" },
              repo: { type: "string", description: "Repository name" },
            },
            required: ["owner", "repo"],
          },
        },
      ],
    });
  }

  _apiRequest(method, endpoint, data = null) {
    const options = {
      hostname: "api.github.com",
      path: `/${endpoint}`,
      method,
      headers: {
        Authorization: `Bearer ${this.credentials.token}`,
        "User-Agent": "YOY-AI",
        Accept: "application/vnd.github.v3+json",
      },
    };
    return this._requestJson(options, {
      payload: data ? JSON.stringify(data) : "",
      invalidMsg: "Invalid GitHub API response",
      timeoutMsg: "GitHub API timeout",
      errorOf: BaseConnector.errorOfEnvelope("message", "error.message"),
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.token) {
        return { success: false, message: "GitHub personal access token is required." };
      }
      const user = await this._apiRequest("GET", "user");
      return { success: true, message: `Connected as @${user.login}!` };
    } catch (e) {
      return { success: false, message: `GitHub connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.token) {
      return { error: "GitHub is not configured. Please add your personal access token." };
    }

    try {
      switch (toolName) {
        case "list_repos":
          return await this._listRepos(args.sort || "updated", args.per_page || 30);
        case "list_issues":
          return await this._listIssues(args.owner, args.repo, args.state || "open");
        case "create_issue":
          return await this._createIssue(args.owner, args.repo, args.title, args.body || "");
        case "search_code":
          return await this._searchCode(args.query, args.per_page || 30);
        case "get_repo_info":
          return await this._getRepoInfo(args.owner, args.repo);
        default:
          return { error: `Unknown GitHub tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `GitHub error: ${e.message}` };
    }
  }

  async _listRepos(sort, perPage) {
    const data = await this._apiRequest("GET", `user/repos?sort=${sort}&per_page=${Math.min(perPage, 100)}`);
    const repos = data.map((r) => ({
      name: r.name,
      full_name: r.full_name,
      description: r.description,
      language: r.language,
      stargazers_count: r.stargazers_count,
      forks_count: r.forks_count,
      updated_at: r.updated_at,
    }));
    return { success: true, repos, total: repos.length };
  }

  async _listIssues(owner, repo, state) {
    const data = await this._apiRequest("GET", `repos/${owner}/${repo}/issues?state=${state}`);
    const issues = data
      .filter((i) => !i.pull_request)
      .map((i) => ({
        number: i.number,
        title: i.title,
        state: i.state,
        user: i.user?.login,
        created_at: i.created_at,
        comments: i.comments,
      }));
    return { success: true, issues, total: issues.length };
  }

  async _createIssue(owner, repo, title, body) {
    const data = await this._apiRequest("POST", `repos/${owner}/${repo}/issues`, { title, body });
    return {
      success: true,
      issue: { number: data.number, title: data.title, state: data.state },
      message: `Issue #${data.number} created: "${title}"`,
    };
  }

  async _searchCode(query, perPage) {
    const data = await this._apiRequest(
      "GET",
      `search/code?q=${encodeURIComponent(query)}&per_page=${Math.min(perPage, 100)}`,
    );
    const results = data.items.map((item) => ({
      name: item.name,
      path: item.path,
      repository: item.repository?.full_name,
      score: item.score,
    }));
    return { success: true, results, total: data.total_count };
  }

  async _getRepoInfo(owner, repo) {
    const data = await this._apiRequest("GET", `repos/${owner}/${repo}`);
    return {
      success: true,
      repo: {
        name: data.name,
        full_name: data.full_name,
        description: data.description,
        language: data.language,
        stargazers_count: data.stargazers_count,
        forks_count: data.forks_count,
        open_issues_count: data.open_issues_count,
        default_branch: data.default_branch,
        created_at: data.created_at,
        updated_at: data.updated_at,
      },
    };
  }
}

module.exports = GitHubConnector;
