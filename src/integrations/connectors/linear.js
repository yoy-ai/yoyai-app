// ============================================
// YOYAI Linear Connector
// Modern issue tracker — loved by top engineering teams
// Auth: Personal API Key (linear.app → Settings → API → Personal API keys)
// API: GraphQL https://api.linear.app/graphql
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class LinearConnector extends BaseConnector {
  constructor() {
    super("linear", {
      name: "Linear",
      category: "developer",
      authType: "apikey",
      description:
        "Manage issues, projects and cycles in Linear. The modern issue tracker built for fast-moving engineering teams.",
      requiredFields: [
        {
          key: "apiKey",
          label: "Personal API Key",
          type: "password",
          placeholder: "lin_api_...",
          help: "linear.app → Settings → API → Personal API keys → Create key",
        },
      ],
      tools: [
        {
          name: "get_me",
          description: "Get your Linear profile and team info.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_issues",
          description: "List your assigned issues.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              state: {
                type: "string",
                description: 'Filter by state name e.g. "In Progress"',
              },
            },
            required: [],
          },
        },
        {
          name: "get_issue",
          description: "Get details of an issue by ID.",
          parameters: {
            type: "object",
            properties: { issueId: { type: "string" } },
            required: ["issueId"],
          },
        },
        {
          name: "create_issue",
          description: "Create a new Linear issue.",
          parameters: {
            type: "object",
            properties: {
              title: { type: "string" },
              description: { type: "string" },
              teamId: { type: "string" },
              priority: {
                type: "number",
                description: "0=No priority,1=Urgent,2=High,3=Medium,4=Low",
                default: 0,
              },
              labelIds: { type: "array", items: { type: "string" } },
            },
            required: ["title", "teamId"],
          },
        },
        {
          name: "update_issue",
          description: "Update an issue (title, description, priority, state).",
          parameters: {
            type: "object",
            properties: {
              issueId: { type: "string" },
              title: { type: "string" },
              description: { type: "string" },
              priority: { type: "number" },
              stateId: { type: "string" },
            },
            required: ["issueId"],
          },
        },
        {
          name: "list_teams",
          description: "List all teams in your workspace.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_projects",
          description: "List all projects.",
          parameters: {
            type: "object",
            properties: { teamId: { type: "string" } },
            required: [],
          },
        },
        {
          name: "search_issues",
          description: "Search for issues by keyword.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string" },
              limit: { type: "number", default: 15 },
            },
            required: ["query"],
          },
        },
        {
          name: "list_cycles",
          description: "List cycles (sprints) for a team.",
          parameters: {
            type: "object",
            properties: { teamId: { type: "string" } },
            required: ["teamId"],
          },
        },
      ],
    });
  }

  _gql(query, variables = {}) {
    return new Promise((resolve, reject) => {
      const body = JSON.stringify({ query, variables });
      const opts = {
        hostname: "api.linear.app",
        port: 443,
        path: "/graphql",
        method: "POST",
        headers: {
          Authorization: this.credentials?.apiKey || "",
          "Content-Type": "application/json",
          "User-Agent": "YOY-AI/1.0",
        },
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            const json = JSON.parse(data);
            if (res.statusCode === 401 || res.statusCode === 403) return reject(new Error("Invalid Linear API key."));
            if (json.errors) return reject(new Error(json.errors[0]?.message || "Linear GraphQL error"));
            resolve(json.data);
          } catch (e) {
            reject(new Error("Invalid Linear API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Linear API timeout"));
      });
      req.write(body);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiKey) return { success: false, message: "API Key is required." };
      const d = await this._gql(`query { viewer { id name email } }`);
      this.connected = true;
      this.accountEmail = d.viewer.email;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Linear connected as ${d.viewer.name} (${d.viewer.email})`,
      };
    } catch (e) {
      return { success: false, message: `Linear: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Linear is not connected." };
    try {
      switch (toolName) {
        case "get_me": {
          const d = await this._gql(`query { viewer { id name email teams { nodes { id name key } } } }`);
          return {
            success: true,
            user: {
              id: d.viewer.id,
              name: d.viewer.name,
              email: d.viewer.email,
              teams: d.viewer.teams.nodes,
            },
          };
        }
        case "list_issues": {
          const filter = args.state ? `, filter: { state: { name: { eq: "${args.state}" } } }` : "";
          const d = await this._gql(
            `query { viewer { assignedIssues(first: ${args.limit || 20}${filter}) { nodes { id identifier title priority state { name } team { name } updatedAt url } } } }`,
          );
          return {
            success: true,
            issues: (d.viewer.assignedIssues.nodes || []).map((i) => ({
              id: i.id,
              ref: i.identifier,
              title: i.title,
              state: i.state?.name,
              priority: i.priority,
              team: i.team?.name,
              updatedAt: i.updatedAt,
              url: i.url,
            })),
          };
        }
        case "get_issue": {
          const d = await this._gql(
            `query($id:String!){issue(id:$id){id identifier title description priority state{name} assignee{name} team{name} createdAt updatedAt url comments{nodes{id body createdAt user{name}}}}}`,
            { id: args.issueId },
          );
          const i = d.issue;
          return {
            success: true,
            issue: {
              id: i.id,
              ref: i.identifier,
              title: i.title,
              description: i.description,
              state: i.state?.name,
              priority: i.priority,
              assignee: i.assignee?.name,
              team: i.team?.name,
              url: i.url,
              comments: (i.comments?.nodes || []).map((c) => ({
                body: c.body,
                author: c.user?.name,
                date: c.createdAt,
              })),
            },
          };
        }
        case "create_issue": {
          const vars = {
            title: args.title,
            teamId: args.teamId,
            priority: args.priority || 0,
          };
          if (args.description) vars.description = args.description;
          if (args.labelIds) vars.labelIds = args.labelIds;
          const d = await this._gql(
            `mutation($title:String!,$teamId:String!,$priority:Int,$description:String,$labelIds:[String!]){issueCreate(input:{title:$title,teamId:$teamId,priority:$priority,description:$description,labelIds:$labelIds}){issue{id identifier title url}}}`,
            vars,
          );
          const i = d.issueCreate.issue;
          return {
            success: true,
            issue: { id: i.id, ref: i.identifier, title: i.title, url: i.url },
          };
        }
        case "update_issue": {
          const input = {};
          if (args.title) input.title = args.title;
          if (args.description) input.description = args.description;
          if (args.priority !== undefined) input.priority = args.priority;
          if (args.stateId) input.stateId = args.stateId;
          const d = await this._gql(
            `mutation($id:String!,$input:IssueUpdateInput!){issueUpdate(id:$id,input:$input){issue{id identifier title url}}}`,
            { id: args.issueId, input },
          );
          const i = d.issueUpdate.issue;
          return {
            success: true,
            issue: { id: i.id, ref: i.identifier, title: i.title, url: i.url },
          };
        }
        case "list_teams": {
          const d = await this._gql(`query{teams{nodes{id name key description}}}`);
          return { success: true, teams: d.teams.nodes };
        }
        case "list_projects": {
          const filter = args.teamId ? `(filter:{team:{id:{eq:"${args.teamId}"}}})` : "";
          const d = await this._gql(`query{projects${filter}{nodes{id name description state updatedAt url}}}`);
          return { success: true, projects: d.projects.nodes };
        }
        case "search_issues": {
          const d = await this._gql(
            `query($q:String!,$first:Int!){issueSearch(query:$q,first:$first){nodes{id identifier title state{name} team{name} url}}}`,
            { q: args.query, first: args.limit || 15 },
          );
          return {
            success: true,
            issues: (d.issueSearch?.nodes || []).map((i) => ({
              id: i.id,
              ref: i.identifier,
              title: i.title,
              state: i.state?.name,
              team: i.team?.name,
              url: i.url,
            })),
          };
        }
        case "list_cycles": {
          const d = await this._gql(
            `query($teamId:String!){team(id:$teamId){cycles{nodes{id number name startsAt endsAt completedAt progress}}}}`,
            { teamId: args.teamId },
          );
          return {
            success: true,
            cycles: (d.team?.cycles?.nodes || []).map((c) => ({
              id: c.id,
              number: c.number,
              name: c.name,
              startsAt: c.startsAt,
              endsAt: c.endsAt,
              progress: c.progress,
            })),
          };
        }
        default:
          return { error: `Unknown Linear tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Linear error: ${e.message}` };
    }
  }
}

module.exports = LinearConnector;
