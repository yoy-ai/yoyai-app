// ============================================
// YOYAI Basecamp Connector
// Project management & team communication
// Auth: Access Token + Account ID
// API: https://github.com/basecamp/api
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class BasecampConnector extends BaseConnector {
  constructor() {
    super("basecamp", {
      name: "Basecamp",
      category: "projects",
      authType: "credentials",
      description: "Manage projects, to-dos, messages and schedules in Basecamp 3 via REST API.",
      requiredFields: [
        {
          key: "accessToken",
          label: "Access Token",
          type: "password",
          placeholder: "your-oauth-token",
          help: "Generate a personal access token at launchpad.37signals.com/authorizations/new",
        },
        {
          key: "accountId",
          label: "Account ID",
          type: "text",
          placeholder: "1234567",
          help: "Found in your Basecamp URL: 3.basecamp.com/YOUR-ACCOUNT-ID/",
        },
      ],
      tools: [
        {
          name: "list_projects",
          description: "List all active Basecamp projects.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "get_project",
          description: "Get details of a specific project.",
          parameters: {
            type: "object",
            properties: { projectId: { type: "string" } },
            required: ["projectId"],
          },
        },
        {
          name: "list_todolists",
          description: "List all to-do lists in a project.",
          parameters: {
            type: "object",
            properties: { projectId: { type: "string" } },
            required: ["projectId"],
          },
        },
        {
          name: "list_todos",
          description: "List to-dos in a to-do list.",
          parameters: {
            type: "object",
            properties: {
              projectId: { type: "string" },
              todolistId: { type: "string" },
              completed: { type: "boolean", default: false },
            },
            required: ["projectId", "todolistId"],
          },
        },
        {
          name: "create_todo",
          description: "Create a new to-do item.",
          parameters: {
            type: "object",
            properties: {
              projectId: { type: "string" },
              todolistId: { type: "string" },
              title: { type: "string" },
              notes: { type: "string" },
              assigneeIds: { type: "array", items: { type: "number" } },
              dueOn: { type: "string", description: "YYYY-MM-DD" },
            },
            required: ["projectId", "todolistId", "title"],
          },
        },
        {
          name: "complete_todo",
          description: "Mark a to-do as complete.",
          parameters: {
            type: "object",
            properties: {
              projectId: { type: "string" },
              todoId: { type: "string" },
            },
            required: ["projectId", "todoId"],
          },
        },
        {
          name: "list_messages",
          description: "List messages on a project message board.",
          parameters: {
            type: "object",
            properties: { projectId: { type: "string" } },
            required: ["projectId"],
          },
        },
        {
          name: "create_message",
          description: "Post a message to a project message board.",
          parameters: {
            type: "object",
            properties: {
              projectId: { type: "string" },
              subject: { type: "string" },
              body: { type: "string" },
            },
            required: ["projectId", "subject", "body"],
          },
        },
        {
          name: "list_people",
          description: "List all people in the Basecamp account.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_schedule",
          description: "List schedule entries for a project.",
          parameters: {
            type: "object",
            properties: { projectId: { type: "string" } },
            required: ["projectId"],
          },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const accountId = this.credentials?.accountId;
      const base = `/3/${accountId}`;
      const fullPath = path.startsWith("/3/") ? path : `${base}${path}`;
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "3.basecampapi.com",
        port: 443,
        path: fullPath,
        method,
        headers: {
          Authorization: `Bearer ${this.credentials?.accessToken || ""}`,
          "Content-Type": "application/json",
          "User-Agent": "YOY AI (support@yoy.ai)",
          Accept: "application/json",
        },
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            if (res.statusCode === 204 || res.statusCode === 201) {
              try {
                return resolve(JSON.parse(data));
              } catch (_) {
                return resolve({});
              }
            }
            const json = JSON.parse(data);
            if (res.statusCode === 401)
              return reject(new Error("Invalid access token. Re-authorize at launchpad.37signals.com."));
            if (res.statusCode === 404) return reject(new Error(`Basecamp resource not found: ${path}`));
            if (res.statusCode >= 400) return reject(new Error(json.error || `Basecamp API error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Basecamp API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Basecamp API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessToken) return { success: false, message: "Access Token is required." };
      if (!this.credentials?.accountId) return { success: false, message: "Account ID is required." };
      const d = await this._request("GET", "/projects.json");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Basecamp connected. Found ${Array.isArray(d) ? d.length : 0} projects.`,
      };
    } catch (e) {
      return { success: false, message: `Basecamp: ${e.message}` };
    }
  }

  // Single owner for project-dock lookup (was duplicated across 3 tool cases).
  async _dock(projectId, name) {
    const p = await this._request("GET", `/projects/${projectId}.json`);
    return (p.dock || []).find((d) => d.name === name) || null;
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Basecamp is not connected." };
    try {
      switch (toolName) {
        case "list_projects":
          return await this._listProjects();
        case "get_project":
          return await this._getProject(args);
        case "list_todolists":
          return await this._listTodolists(args);
        case "list_todos":
          return await this._listTodos(args);
        case "create_todo":
          return await this._createTodo(args);
        case "complete_todo":
          return await this._completeTodo(args);
        case "list_messages":
          return await this._listMessages(args);
        case "create_message":
          return await this._createMessage(args);
        case "list_people":
          return await this._listPeople();
        case "list_schedule":
          return await this._listSchedule(args);
        default:
          return { error: `Unknown Basecamp tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Basecamp error: ${e.message}` };
    }
  }

  async _listProjects() {
    const d = await this._request("GET", "/projects.json");
    return {
      success: true,
      projects: (Array.isArray(d) ? d : []).map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        status: p.status,
        createdAt: p.created_at,
      })),
    };
  }

  async _getProject(args) {
    const d = await this._request("GET", `/projects/${args.projectId}.json`);
    return {
      success: true,
      project: {
        id: d.id,
        name: d.name,
        description: d.description,
        status: d.status,
        dock: (d.dock || []).map((t) => ({
          name: t.name,
          title: t.title,
          url: t.url,
        })),
      },
    };
  }

  async _listTodolists(args) {
    const d = await this._request("GET", `/buckets/${args.projectId}/todosets.json`);
    const todosetId = Array.isArray(d) ? d[0]?.id : d?.id;
    if (!todosetId) return { error: "No to-do set found in project." };
    const lists = await this._request("GET", `/buckets/${args.projectId}/todosets/${todosetId}/todolists.json`);
    return {
      success: true,
      todoLists: (Array.isArray(lists) ? lists : []).map((l) => ({
        id: l.id,
        name: l.name,
        completedRatio: l.completed_ratio,
        todoCount: l.todos_count,
      })),
    };
  }

  async _listTodos(args) {
    const completed = args.completed ? "?completed=true" : "";
    const d = await this._request(
      "GET",
      `/buckets/${args.projectId}/todolists/${args.todolistId}/todos.json${completed}`,
    );
    return {
      success: true,
      todos: (Array.isArray(d) ? d : []).map((t) => ({
        id: t.id,
        title: t.title,
        completed: t.completed,
        dueOn: t.due_on,
        assignees: (t.assignees || []).map((a) => a.name),
      })),
    };
  }

  async _createTodo(args) {
    const body = { content: args.title };
    if (args.notes) body.description = args.notes;
    if (args.dueOn) body.due_on = args.dueOn;
    if (args.assigneeIds) body.assignee_ids = args.assigneeIds;
    const d = await this._request("POST", `/buckets/${args.projectId}/todolists/${args.todolistId}/todos.json`, body);
    return {
      success: true,
      todo: { id: d.id, title: d.content, url: d.app_url },
    };
  }

  async _completeTodo(args) {
    await this._request("POST", `/buckets/${args.projectId}/todos/${args.todoId}/completion.json`);
    return {
      success: true,
      message: `To-do ${args.todoId} marked complete.`,
    };
  }

  async _listMessages(args) {
    const mb = await this._dock(args.projectId, "message_board");
    if (!mb) return { error: "No message board found in this project." };
    const msgs = await this._request("GET", `/buckets/${args.projectId}/message_boards/${mb.id}/messages.json`);
    return {
      success: true,
      messages: (Array.isArray(msgs) ? msgs : []).map((m) => ({
        id: m.id,
        subject: m.subject,
        creator: m.creator?.name,
        createdAt: m.created_at,
        url: m.app_url,
      })),
    };
  }

  async _createMessage(args) {
    const mb = await this._dock(args.projectId, "message_board");
    if (!mb) return { error: "No message board found in this project." };
    const d = await this._request("POST", `/buckets/${args.projectId}/message_boards/${mb.id}/messages.json`, {
      subject: args.subject,
      content: args.body,
    });
    return {
      success: true,
      message: { id: d.id, subject: d.subject, url: d.app_url },
    };
  }

  async _listPeople() {
    const d = await this._request("GET", "/people.json");
    return {
      success: true,
      people: (Array.isArray(d) ? d : []).map((p) => ({
        id: p.id,
        name: p.name,
        email: p.email_address,
        avatarUrl: p.avatar_url,
      })),
    };
  }

  async _listSchedule(args) {
    const sched = await this._dock(args.projectId, "schedule");
    if (!sched) return { error: "No schedule found in this project." };
    const entries = await this._request("GET", `/buckets/${args.projectId}/schedules/${sched.id}/entries.json`);
    return {
      success: true,
      entries: (Array.isArray(entries) ? entries : []).map((e) => ({
        id: e.id,
        summary: e.summary,
        startsAt: e.starts_at,
        endsAt: e.ends_at,
        allDay: e.all_day,
      })),
    };
  }
}

module.exports = BasecampConnector;
