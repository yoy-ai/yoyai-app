// ============================================
// YOYAI TickTick Connector
// Global reach: 30M+ users, especially popular in Asia & globally
// Auth: OAuth token (obtained from ticktick.com/developer)
// ============================================

const BaseConnector = require("../base-connector");

// fetch with hard timeout — bare fetch hangs forever on network stall
const _fetchWithTimeout = (url, opts = {}, timeoutMs = 15000) =>
  fetch(url, { ...opts, signal: AbortSignal.timeout(timeoutMs) });

class TickTickConnector extends BaseConnector {
  constructor() {
    super("ticktick", {
      name: "TickTick",
      category: "tasks",
      authType: "oauth2",
      description: "TickTick task and project management with 30M+ global users.",
      requiredFields: [
        {
          key: "accessToken",
          label: "TickTick Access Token",
          type: "password",
          placeholder: "your access token",
          help: "Get from ticktick.com/developer → OAuth Apps → generate token",
        },
      ],
      tools: [
        {
          name: "list_tasks",
          description: "List tasks from TickTick.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 20 } },
            required: [],
          },
        },
        {
          name: "create_task",
          description: "Create a new task in TickTick.",
          parameters: {
            type: "object",
            properties: {
              title: { type: "string" },
              dueDate: { type: "string" },
              priority: {
                type: "number",
                description: "0=none,1=low,3=medium,5=high",
              },
            },
            required: ["title"],
          },
        },
      ],
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessToken) return { success: false, message: "Access token is required." };
      const res = await _fetchWithTimeout("https://api.ticktick.com/api/v2/user/preference", {
        headers: {
          Authorization: `Bearer ${this.credentials.accessToken}`,
          "Content-Type": "application/json",
        },
      });
      if (res.status === 401)
        return {
          success: false,
          message: "Invalid TickTick access token. Please regenerate it from ticktick.com/developer.",
        };
      if (res.ok || res.status === 200) {
        this.connected = true;
        this.lastValidatedAt = new Date().toISOString();
        return { success: true, message: "TickTick connected successfully." };
      }
      return {
        success: false,
        message: `TickTick returned status ${res.status}`,
      };
    } catch (e) {
      this.connected = false;
      this.lastError = e.message;
      return { success: false, message: `TickTick test failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "TickTick is not connected." };
    const headers = {
      Authorization: `Bearer ${this.credentials.accessToken}`,
      "Content-Type": "application/json",
    };
    try {
      if (toolName === "list_tasks") {
        const res = await _fetchWithTimeout(`https://api.ticktick.com/api/v2/batch/task`, {
          headers,
        });
        if (!res.ok) return { error: `TickTick API error: ${res.status}` };
        const data = await res.json();
        const tasks = (Array.isArray(data) ? data : data.update || []).slice(0, args?.limit || 20);
        return {
          success: true,
          tasks: tasks.map((t) => ({
            id: t.id,
            title: t.title,
            priority: t.priority,
            due: t.dueDate,
            status: t.status,
            projectId: t.projectId,
          })),
        };
      }
      if (toolName === "create_task") {
        if (!args?.title) return { error: "title is required" };
        const body = { title: args.title, priority: args.priority || 0 };
        if (args.dueDate) body.dueDate = new Date(args.dueDate).toISOString();
        const res = await _fetchWithTimeout("https://api.ticktick.com/api/v2/task", {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        });
        if (!res.ok) return { error: `TickTick create task error: ${res.status}` };
        const task = await res.json();
        return {
          success: true,
          task: { id: task.id, title: task.title, due: task.dueDate },
        };
      }
      return { error: `Unknown tool: ${toolName}` };
    } catch (e) {
      return { error: `TickTick error: ${e.message}` };
    }
  }
}

module.exports = TickTickConnector;
