// ============================================
// YOYAI Todoist Connector
// Auth: API Token
// Tools: list_tasks, create_task, complete_task, list_projects
// ============================================

const BaseConnector = require("../base-connector");

class TodoistConnector extends BaseConnector {
  constructor() {
    super("todoist", {
      name: "Todoist",
      category: "business",
      authType: "token",
      description: "Manage tasks and projects in Todoist.",
      requiredFields: [
        {
          key: "apiToken",
          label: "API Token",
          type: "password",
          placeholder: "Your Todoist API token",
          help: "Todoist Settings → Integrations → API token",
        },
      ],
      tools: [
        {
          name: "list_tasks",
          description: "List active tasks, optionally filtered by project.",
          parameters: {
            type: "object",
            properties: {
              project_id: { type: "string", description: "Filter by project ID" },
              limit: { type: "number", description: "Number of tasks (max 100)", default: 20 },
            },
            required: [],
          },
        },
        {
          name: "create_task",
          description: "Create a new task in Todoist.",
          parameters: {
            type: "object",
            properties: {
              content: { type: "string", description: "Task description" },
              project_id: { type: "string", description: "Project ID (optional, defaults to Inbox)" },
              due_string: { type: "string", description: 'Due date (e.g., "tomorrow", "next monday", "2024-12-31")' },
              priority: { type: "number", description: "Priority 1-4 (4 = highest)", default: 1 },
            },
            required: ["content"],
          },
        },
        {
          name: "complete_task",
          description: "Mark a task as completed.",
          parameters: {
            type: "object",
            properties: {
              task_id: { type: "string", description: "Task ID to complete" },
            },
            required: ["task_id"],
          },
        },
        {
          name: "list_projects",
          description: "List all Todoist projects.",
          parameters: {
            type: "object",
            properties: {},
            required: [],
          },
        },
      ],
    });
  }

  _apiRequest(method, endpoint, data = null) {
    const options = {
      hostname: "api.todoist.com",
      path: `/rest/v2/${endpoint}`,
      method: method,
      headers: {
        Authorization: `Bearer ${this.credentials.apiToken}`,
        "Content-Type": "application/json",
      },
    };

    return this._requestJson(options, {
      payload: data ? JSON.stringify(data) : "",
      errorOf: BaseConnector.errorOfEnvelope("error", "message"),
      invalidMsg: "Invalid Todoist API response",
      timeoutMsg: "Todoist API timeout",
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.apiToken) {
        return { success: false, message: "Todoist API token is required." };
      }
      const result = await this._apiRequest("GET", "projects");
      return { success: true, message: `Connected! Found ${result.length} projects.` };
    } catch (e) {
      return { success: false, message: `Todoist connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.apiToken) {
      return { error: "Todoist is not configured. Please add your API token." };
    }

    try {
      switch (toolName) {
        case "list_tasks":
          return await this._listTasks(args);
        case "create_task":
          return await this._createTask(args);
        case "complete_task":
          return await this._completeTask(args);
        case "list_projects":
          return await this._listProjects(args);
        default:
          return { error: `Unknown Todoist tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Todoist error: ${e.message}` };
    }
  }

  async _listTasks(args) {
    const limit = Math.min(args.limit || 20, 100);
    let url = `tasks?limit=${limit}`;
    if (args.project_id) url += `&project_id=${args.project_id}`;

    const result = await this._apiRequest("GET", url);
    const tasks = result.map((t) => ({
      id: t.id,
      content: t.content,
      projectId: t.project_id,
      due: t.due?.string || null,
      priority: t.priority,
      isCompleted: t.is_completed,
      created: t.created_at,
    }));
    return { success: true, tasks, total: tasks.length };
  }

  async _createTask(args) {
    if (!args.content) return { error: "content is required" };

    const data = {
      content: args.content,
      priority: args.priority || 1,
    };
    if (args.project_id) data.project_id = args.project_id;
    if (args.due_string) data.due_string = args.due_string;

    const result = await this._apiRequest("POST", "tasks", data);
    return {
      success: true,
      task: { id: result.id, content: result.content, due: result.due?.string },
      message: `Task "${args.content}" created.`,
    };
  }

  async _completeTask(args) {
    if (!args.task_id) return { error: "task_id is required" };
    await this._apiRequest("POST", `tasks/${args.task_id}/close`);
    return { success: true, message: "Task completed!" };
  }

  async _listProjects(args) {
    const result = await this._apiRequest("GET", "projects");
    const projects = result.map((p) => ({
      id: p.id,
      name: p.name,
      isInbox: p.is_inbox,
      isShared: p.is_shared,
      isFavorite: p.is_favorite,
      color: p.color,
      parentId: p.parent_id,
    }));
    return { success: true, projects, total: projects.length };
  }
}

module.exports = TodoistConnector;
