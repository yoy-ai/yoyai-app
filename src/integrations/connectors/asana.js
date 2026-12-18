// ============================================
// YOYAI Asana Connector
// Auth: Personal Access Token (Bearer)
// Tools: list_projects, list_tasks, create_task, complete_task, add_comment
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class AsanaConnector extends BaseConnector {
  constructor() {
    super("asana", {
      name: "Asana",
      category: "business",
      authType: "token",
      description: "Manage projects, tasks, and collaborate with your Asana workspace.",
      requiredFields: [
        {
          key: "token",
          label: "Personal Access Token",
          type: "password",
          placeholder: "Your Asana PAT",
          help: "Get from Asana Developer Console → Personal Access Tokens",
        },
      ],
      tools: [
        {
          name: "list_projects",
          description: "List all projects in the workspace.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_tasks",
          description: "List tasks in a project.",
          parameters: {
            type: "object",
            properties: {
              project_id: { type: "string", description: "Asana project ID" },
              completed: { type: "boolean", description: "Filter by completion status" },
            },
            required: ["project_id"],
          },
        },
        {
          name: "create_task",
          description: "Create a new task in a project.",
          parameters: {
            type: "object",
            properties: {
              project_id: { type: "string", description: "Project ID" },
              name: { type: "string", description: "Task name" },
              notes: { type: "string", description: "Task description (optional)" },
            },
            required: ["project_id", "name"],
          },
        },
        {
          name: "complete_task",
          description: "Mark a task as complete.",
          parameters: {
            type: "object",
            properties: {
              task_id: { type: "string", description: "Task ID to complete" },
            },
            required: ["task_id"],
          },
        },
        {
          name: "add_comment",
          description: "Add a comment to a task.",
          parameters: {
            type: "object",
            properties: {
              task_id: { type: "string", description: "Task ID" },
              text: { type: "string", description: "Comment text" },
            },
            required: ["task_id", "text"],
          },
        },
      ],
    });
  }

  _apiRequest(method, endpoint, data = null) {
    return new Promise((resolve, reject) => {
      const postData = data ? JSON.stringify(data) : "";

      const options = {
        hostname: "app.asana.com",
        path: `/api/1.0/${endpoint}`,
        method: method,
        headers: {
          Authorization: `Bearer ${this.credentials.token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
      };

      const req = https.request(options, (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => {
          try {
            const json = JSON.parse(body);
            if (json.errors) {
              reject(new Error(json.errors[0].message));
            } else {
              resolve(json.data);
            }
          } catch (e) {
            reject(new Error("Invalid Asana response"));
          }
        });
      });

      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Asana API timeout"));
      });

      if (method !== "GET" && postData) req.write(postData);
      req.end();
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.token) {
        return { success: false, message: "Personal Access Token is required." };
      }
      const result = await this._apiRequest("GET", "users/me");
      return { success: true, message: `Connected! User: ${result.name}` };
    } catch (e) {
      return { success: false, message: `Asana connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.token) {
      return { error: "Asana is not configured. Please add your Personal Access Token." };
    }

    try {
      switch (toolName) {
        case "list_projects":
          return await this._listProjects();
        case "list_tasks":
          return await this._listTasks(args);
        case "create_task":
          return await this._createTask(args);
        case "complete_task":
          return await this._completeTask(args);
        case "add_comment":
          return await this._addComment(args);
        default:
          return { error: `Unknown Asana tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Asana error: ${e.message}` };
    }
  }

  async _listProjects() {
    const data = await this._apiRequest("GET", "projects");
    const projects = data.map((p) => ({ id: p.gid, name: p.name, workspace: p.workspace?.name }));
    return { success: true, projects, total: projects.length };
  }

  async _listTasks(args) {
    const endpoint = `projects/${args.project_id}/tasks?opt_fields=name,completed,due_on,tags`;
    const data = await this._apiRequest("GET", endpoint);
    const tasks = data.map((t) => ({
      id: t.gid,
      name: t.name,
      completed: t.completed,
      due_on: t.due_on,
    }));
    return { success: true, tasks, total: tasks.length };
  }

  async _createTask(args) {
    const data = await this._apiRequest("POST", "tasks", {
      name: args.name,
      notes: args.notes || "",
      projects: [args.project_id],
    });
    return { success: true, task: { id: data.gid, name: data.name }, message: `Task "${args.name}" created.` };
  }

  async _completeTask(args) {
    const data = await this._apiRequest("PUT", `tasks/${args.task_id}`, { completed: true });
    return { success: true, task: { id: data.gid, completed: data.completed }, message: "Task completed." };
  }

  async _addComment(args) {
    const data = await this._apiRequest("POST", `tasks/${args.task_id}/stories`, {
      text: args.text,
    });
    return { success: true, comment: { id: data.gid, text: data.text }, message: "Comment added." };
  }
}

module.exports = AsanaConnector;
