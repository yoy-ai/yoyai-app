// ============================================
// YOYAI Jira Connector
// Auth: Email + API Token (Basic Auth)
// Tools: list_projects, search_issues, create_issue, get_issue, add_comment
// ============================================

const BaseConnector = require("../base-connector");

class JiraConnector extends BaseConnector {
  constructor() {
    super("jira", {
      name: "Jira",
      category: "devops",
      authType: "basic",
      description: "Manage projects, issues, and collaborate on your Jira workspace.",
      requiredFields: [
        {
          key: "domain",
          label: "Jira Domain",
          type: "text",
          placeholder: "yourcompany",
          help: "Your Jira site (e.g., yourcompany.atlassian.net)",
        },
        { key: "email", label: "Email", type: "email", placeholder: "you@company.com", help: "Your Jira email" },
        {
          key: "apiToken",
          label: "API Token",
          type: "password",
          placeholder: "Your Jira API token",
          help: "Get from id.atlassian.com/manage-profile/security/api-tokens",
        },
      ],
      tools: [
        {
          name: "list_projects",
          description: "List all projects in Jira.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "search_issues",
          description: "Search issues using JQL.",
          parameters: {
            type: "object",
            properties: {
              jql: { type: "string", description: "JQL query (e.g., assignee=currentUser() order by created desc)" },
              limit: { type: "number", description: "Max results", default: 10 },
            },
            required: [],
          },
        },
        {
          name: "create_issue",
          description: "Create a new issue.",
          parameters: {
            type: "object",
            properties: {
              project_key: { type: "string", description: "Project key (e.g., PROJ)" },
              summary: { type: "string", description: "Issue summary" },
              description: { type: "string", description: "Issue description" },
              issue_type: { type: "string", description: "Issue type (Bug, Task, Story)", default: "Task" },
            },
            required: ["project_key", "summary"],
          },
        },
        {
          name: "get_issue",
          description: "Get details of a specific issue.",
          parameters: {
            type: "object",
            properties: {
              issue_key: { type: "string", description: "Issue key (e.g., PROJ-123)" },
            },
            required: ["issue_key"],
          },
        },
        {
          name: "add_comment",
          description: "Add a comment to an issue.",
          parameters: {
            type: "object",
            properties: {
              issue_key: { type: "string", description: "Issue key" },
              text: { type: "string", description: "Comment text" },
            },
            required: ["issue_key", "text"],
          },
        },
      ],
    });
  }

  _apiRequest(method, endpoint, data = null) {
    const auth = Buffer.from(`${this.credentials.email}:${this.credentials.apiToken}`).toString("base64");
    return this._requestJson(
      {
        hostname: `${this.credentials.domain}.atlassian.net`,
        path: `/rest/api/3/${endpoint}`,
        method,
        headers: {
          Authorization: `Basic ${auth}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
      },
      {
        payload: data ? JSON.stringify(data) : "",
        errorOf: BaseConnector.errorOfEnvelope("errorMessages.0", "message"),
        invalidMsg: "Invalid Jira response",
        timeoutMsg: "Jira API timeout",
      },
    );
  }

  async testConnection() {
    try {
      if (!this.credentials?.domain || !this.credentials?.email || !this.credentials?.apiToken) {
        return { success: false, message: "Domain, email, and API token are required." };
      }
      const result = await this._apiRequest("GET", "myself");
      return { success: true, message: `Connected! User: ${result.displayName}` };
    } catch (e) {
      return { success: false, message: `Jira connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.domain || !this.credentials?.email || !this.credentials?.apiToken) {
      return { error: "Jira is not configured. Please add your domain, email, and API token." };
    }

    try {
      switch (toolName) {
        case "list_projects":
          return await this._listProjects();
        case "search_issues":
          return await this._searchIssues(args);
        case "create_issue":
          return await this._createIssue(args);
        case "get_issue":
          return await this._getIssue(args.issue_key);
        case "add_comment":
          return await this._addComment(args);
        default:
          return { error: `Unknown Jira tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Jira error: ${e.message}` };
    }
  }

  async _listProjects() {
    const data = await this._apiRequest("GET", "project");
    const projects = data.map((p) => ({ key: p.key, name: p.name, type: p.projectTypeKey }));
    return { success: true, projects, total: projects.length };
  }

  async _searchIssues(args) {
    const jql = args.jql || "assignee=currentUser() order by created desc";
    const data = await this._apiRequest("GET", `search?jql=${encodeURIComponent(jql)}&maxResults=${args.limit || 10}`);
    const issues = data.issues.map((i) => ({
      key: i.key,
      summary: i.fields.summary,
      status: i.fields.status.name,
      type: i.fields.issuetype.name,
      assignee: i.fields.assignee?.displayName,
    }));
    return { success: true, issues, total: issues.length };
  }

  async _createIssue(args) {
    const issue = {
      fields: {
        project: { key: args.project_key },
        summary: args.summary,
        description: {
          type: "doc",
          version: 1,
          content: [{ type: "paragraph", content: [{ type: "text", text: args.description || "" }] }],
        },
        issuetype: { name: args.issue_type || "Task" },
      },
    };
    const result = await this._apiRequest("POST", "issue", issue);
    return {
      success: true,
      issue: { key: result.key, id: result.id },
      message: `Issue ${result.key} created.`,
    };
  }

  async _getIssue(issueKey) {
    const result = await this._apiRequest("GET", `issue/${issueKey}`);
    return {
      success: true,
      issue: {
        key: result.key,
        summary: result.fields.summary,
        description: result.fields.description?.content?.[0]?.content?.[0]?.text || "",
        status: result.fields.status.name,
        type: result.fields.issuetype.name,
        assignee: result.fields.assignee?.displayName,
        reporter: result.fields.reporter?.displayName,
        created: result.fields.created,
        updated: result.fields.updated,
      },
    };
  }

  async _addComment(args) {
    const data = {
      body: {
        type: "doc",
        version: 1,
        content: [{ type: "paragraph", content: [{ type: "text", text: args.text }] }],
      },
    };
    const result = await this._apiRequest("POST", `issue/${args.issue_key}/comment`, data);
    return { success: true, comment: { id: result.id }, message: "Comment added." };
  }
}

module.exports = JiraConnector;
