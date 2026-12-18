// ============================================
// YOYAI ClickUp Connector
// Auth: API Token
// Tools: list_spaces, list_tasks, create_task, update_task, get_task
// ============================================

const BaseConnector = require("../base-connector");

class ClickUpConnector extends BaseConnector {
  constructor() {
    super("clickup", {
      name: "ClickUp",
      category: "business",
      authType: "token",
      description: "Manage tasks, lists, and spaces in ClickUp project management.",
      requiredFields: [
        {
          key: "apiToken",
          label: "API Token",
          type: "password",
          placeholder: "pk_xxx...",
          help: "ClickUp Settings → Apps → API Token",
        },
      ],
      tools: [
        {
          name: "list_spaces",
          description: "List all workspaces/spaces in your ClickUp account.",
          parameters: {
            type: "object",
            properties: {},
            required: [],
          },
        },
        {
          name: "list_tasks",
          description: "List tasks in a specific list or folder.",
          parameters: {
            type: "object",
            properties: {
              list_id: { type: "string", description: "ClickUp List ID" },
              limit: { type: "number", description: "Number of tasks to return", default: 20 },
            },
            required: ["list_id"],
          },
        },
        {
          name: "get_task",
          description: "Get details of a specific task by ID.",
          parameters: {
            type: "object",
            properties: {
              task_id: { type: "string", description: "Task ID (e.g., abc123)" },
            },
            required: ["task_id"],
          },
        },
        {
          name: "create_task",
          description: "Create a new task in a list.",
          parameters: {
            type: "object",
            properties: {
              list_id: { type: "string", description: "List ID to create task in" },
              name: { type: "string", description: "Task name" },
              description: { type: "string", description: "Task description" },
              status: { type: "string", description: "Status (open, in_progress, completed)", default: "open" },
            },
            required: ["list_id", "name"],
          },
        },
        {
          name: "update_task",
          description: "Update an existing task.",
          parameters: {
            type: "object",
            properties: {
              task_id: { type: "string", description: "Task ID to update" },
              name: { type: "string", description: "New task name" },
              status: { type: "string", description: "New status" },
              description: { type: "string", description: "New description" },
            },
            required: ["task_id"],
          },
        },
      ],
    });
  }

  _apiRequest(method, endpoint, data = null) {
    const options = {
      hostname: "api.clickup.com",
      path: `/api/v2/${endpoint}`,
      method,
      headers: {
        Authorization: this.credentials.apiToken,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
    };

    return this._requestJson(options, {
      payload: data ? JSON.stringify(data) : "",
      invalidMsg: "Invalid ClickUp response",
      timeoutMsg: "ClickUp API timeout",
      errorOf: BaseConnector.errorOfEnvelope("err", "error"),
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.apiToken) {
        return { success: false, message: "ClickUp API token is required." };
      }
      const result = await this._apiRequest("GET", "user");
      return { success: true, message: `Connected! User: ${result.user.first_name} ${result.user.last_name}` };
    } catch (e) {
      return { success: false, message: `ClickUp connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.apiToken) {
      return { error: "ClickUp is not configured. Please add your API token." };
    }

    try {
      switch (toolName) {
        case "list_spaces":
          return await this._listSpaces();
        case "list_tasks":
          return await this._listTasks(args.list_id, args.limit || 20);
        case "get_task":
          return await this._getTask(args.task_id);
        case "create_task":
          return await this._createTask(args);
        case "update_task":
          return await this._updateTask(args);
        default:
          return { error: `Unknown ClickUp tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `ClickUp error: ${e.message}` };
    }
  }

  async _listSpaces() {
    const data = await this._apiRequest("GET", "team");
    const spaces =
      data.teams?.[0]?.spaces?.map((s) => ({
        id: s.id,
        name: s.name,
        color: s.color,
      })) || [];
    return { success: true, spaces, total: spaces.length };
  }

  async _listTasks(listId, limit) {
    const data = await this._apiRequest("GET", `list/${listId}/task?limit=${limit}`);
    const tasks =
      data.tasks?.map((t) => ({
        id: t.id,
        name: t.name,
        status: t.status?.status,
        priority: t.priority?.priority,
        created: t.date_created ? new Date(parseInt(t.date_created, 10)).toLocaleDateString() : null,
      })) || [];
    return { success: true, tasks, total: tasks.length };
  }

  async _getTask(taskId) {
    const data = await this._apiRequest("GET", `task/${taskId}`);
    return {
      success: true,
      task: {
        id: data.id,
        name: data.name,
        description: data.description,
        status: data.status?.status,
        priority: data.priority?.priority,
        created: data.date_created,
      },
    };
  }

  async _createTask(args) {
    const data = {
      name: args.name,
      description: args.description || "",
      status: args.status || "open",
    };
    const result = await this._apiRequest("POST", `list/${args.list_id}/task`, data);
    return { success: true, task_id: result.id, message: `Task "${args.name}" created.` };
  }

  async _updateTask(args) {
    const data = {};
    if (args.name) data.name = args.name;
    if (args.description) data.description = args.description;
    if (args.status) data.status = { status: args.status };

    await this._apiRequest("PUT", `task/${args.task_id}`, data);
    return { success: true, message: `Task ${args.task_id} updated.` };
  }
}

module.exports = ClickUpConnector;
