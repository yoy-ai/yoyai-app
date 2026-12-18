// ============================================
// YOYAI Microsoft To Do Connector
// Huge user base — bundled with Microsoft 365 / free with Microsoft account
// Microsoft Graph API — same Microsoft OAuth as Outlook/OneDrive
// ============================================

const BaseConnector = require("../base-connector");
const oauth = require("../oauth");

// fetch with hard timeout — bare fetch hangs forever on network stall
const _fetchWithTimeout = (url, opts = {}, timeoutMs = 15000) =>
  fetch(url, { ...opts, signal: AbortSignal.timeout(timeoutMs) });

class MicrosoftTodoConnector extends BaseConnector {
  constructor() {
    super("microsoft-todo", {
      name: "Microsoft To Do",
      category: "tasks",
      authType: "oauth2",
      description: "Microsoft To Do task management via Graph API. Free with any Microsoft account.",
      requiredFields: [],
      tools: [
        {
          name: "list_tasks",
          description: "List incomplete tasks from Microsoft To Do.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 20 } },
            required: [],
          },
        },
        {
          name: "create_task",
          description: "Create a task in Microsoft To Do.",
          parameters: {
            type: "object",
            properties: {
              title: { type: "string" },
              dueDate: { type: "string" },
              importance: {
                type: "string",
                enum: ["low", "normal", "high"],
                default: "normal",
              },
            },
            required: ["title"],
          },
        },
        {
          name: "complete_task",
          description: "Mark a task as complete.",
          parameters: {
            type: "object",
            properties: { taskId: { type: "string" } },
            required: ["taskId"],
          },
        },
      ],
    });
  }

  loadCredentials() {
    try {
      const conn = oauth.getStoredConnection("microsoft") || oauth.getStoredConnection("outlook");
      if (conn?.accessToken) {
        this.connected = true;
        this.credentials = { oauthConnected: true };
        return this.credentials;
      }
    } catch (_) {
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    }
    this.connected = false;
    this.credentials = null;
    return null;
  }

  async _getToken() {
    return (
      (await oauth.getValidAccessToken("microsoft").catch(() => null)) ||
      (await oauth.getValidAccessToken("outlook").catch(() => null))
    );
  }

  async testConnection() {
    try {
      this.loadCredentials();
      const token = await this._getToken();
      if (!token)
        return {
          success: false,
          message: "Microsoft account not connected. Please set up Microsoft account access first.",
        };
      const res = await _fetchWithTimeout("https://graph.microsoft.com/v1.0/me/todo/lists?$top=1", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401)
        return {
          success: false,
          message: "Microsoft token expired. Please reconnect.",
        };
      if (res.ok) {
        this.connected = true;
        this.lastValidatedAt = new Date().toISOString();
        return {
          success: true,
          message: "Microsoft To Do connected via your Microsoft account.",
        };
      }
      return {
        success: false,
        message: `Microsoft To Do returned status ${res.status}`,
      };
    } catch (e) {
      return {
        success: false,
        message: `Microsoft To Do test failed: ${e.message}`,
      };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Microsoft To Do not connected." };
    try {
      const token = await this._getToken();
      if (!token) return { error: "Microsoft token not available. Please reconnect." };
      const headers = {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      };
      // Helper: get default task list ID
      const getDefaultListId = async () => {
        const r = await _fetchWithTimeout("https://graph.microsoft.com/v1.0/me/todo/lists?$top=5", { headers });
        const d = await r.json();
        const def = (d.value || []).find((l) => l.wellknownListName === "defaultList") || (d.value || [])[0];
        return def?.id;
      };
      if (toolName === "list_tasks") {
        const listId = await getDefaultListId();
        if (!listId) return { success: true, tasks: [] };
        const res = await _fetchWithTimeout(
          `https://graph.microsoft.com/v1.0/me/todo/lists/${listId}/tasks?$top=${args?.limit || 20}&$filter=status ne 'completed'&$orderby=createdDateTime desc`,
          { headers },
        );
        const data = await res.json();
        return {
          success: true,
          tasks: (data.value || []).map((t) => ({
            id: t.id,
            title: t.title,
            due: t.dueDateTime?.dateTime,
            importance: t.importance,
            status: t.status,
          })),
        };
      }
      if (toolName === "create_task") {
        if (!args?.title) return { error: "title is required" };
        const listId = await getDefaultListId();
        if (!listId) return { error: "No task list found in Microsoft To Do." };
        const body = {
          title: args.title,
          importance: args.importance || "normal",
        };
        if (args.dueDate)
          body.dueDateTime = {
            dateTime: new Date(args.dueDate).toISOString(),
            timeZone: "UTC",
          };
        const res = await _fetchWithTimeout(`https://graph.microsoft.com/v1.0/me/todo/lists/${listId}/tasks`, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        });
        if (!res.ok) {
          const e = await res.json();
          return { error: `MS To Do error: ${e.error?.message || res.status}` };
        }
        const task = await res.json();
        return {
          success: true,
          task: {
            id: task.id,
            title: task.title,
            due: task.dueDateTime?.dateTime,
          },
        };
      }
      if (toolName === "complete_task") {
        if (!args?.taskId) return { error: "taskId is required" };
        const listId = await getDefaultListId();
        const res = await _fetchWithTimeout(
          `https://graph.microsoft.com/v1.0/me/todo/lists/${listId}/tasks/${args.taskId}`,
          {
            method: "PATCH",
            headers,
            body: JSON.stringify({ status: "completed" }),
          },
        );
        return res.ok
          ? { success: true, message: "Task marked complete." }
          : { error: `Could not complete task: ${res.status}` };
      }
      return { error: `Unknown tool: ${toolName}` };
    } catch (e) {
      return { error: `Microsoft To Do error: ${e.message}` };
    }
  }
}

module.exports = MicrosoftTodoConnector;
