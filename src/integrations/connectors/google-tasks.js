// ============================================
// YOYAI Google Tasks Connector
// Reuses same Google OAuth token as Gmail/Calendar (same Google app)
// ============================================

const BaseConnector = require("../base-connector");
const oauth = require("../oauth");

// fetch with hard timeout — bare fetch hangs forever on network stall
const _fetchWithTimeout = (url, opts = {}, timeoutMs = 15000) =>
  fetch(url, { ...opts, signal: AbortSignal.timeout(timeoutMs) });

class GoogleTasksConnector extends BaseConnector {
  constructor() {
    super("google-tasks", {
      name: "Google Tasks",
      category: "tasks",
      authType: "oauth2",
      description: "Google Tasks via Google OAuth. Works with same Google account as Gmail and Calendar.",
      requiredFields: [],
      tools: [
        {
          name: "list_tasks",
          description: "List tasks from Google Tasks.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              taskListId: { type: "string", default: "@default" },
            },
            required: [],
          },
        },
        {
          name: "create_task",
          description: "Create a task in Google Tasks.",
          parameters: {
            type: "object",
            properties: {
              title: { type: "string" },
              notes: { type: "string" },
              due: { type: "string" },
            },
            required: ["title"],
          },
        },
      ],
    });
  }

  loadCredentials() {
    try {
      const conn = oauth.getStoredConnection("gmail") || oauth.getStoredConnection("google-tasks");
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
      (await oauth.getValidAccessToken("gmail").catch(() => null)) ||
      (await oauth.getValidAccessToken("google-tasks").catch(() => null))
    );
  }

  async testConnection() {
    try {
      this.loadCredentials();
      const token = await this._getToken();
      if (!token)
        return {
          success: false,
          message: "Google account not connected. Please connect via Gmail/Google setup first.",
        };
      const res = await _fetchWithTimeout("https://tasks.googleapis.com/tasks/v1/users/@me/lists?maxResults=1", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401)
        return {
          success: false,
          message: "Google token expired. Please reconnect via Gmail.",
        };
      if (res.ok) {
        this.connected = true;
        this.lastValidatedAt = new Date().toISOString();
        return {
          success: true,
          message: "Google Tasks connected via your Google account.",
        };
      }
      return {
        success: false,
        message: `Google Tasks returned status ${res.status}`,
      };
    } catch (e) {
      return {
        success: false,
        message: `Google Tasks test failed: ${e.message}`,
      };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Google Tasks not connected." };
    try {
      const token = await this._getToken();
      if (!token) return { error: "Google token not available." };
      if (toolName === "list_tasks") {
        const listId = encodeURIComponent(args?.taskListId || "@default");
        const res = await _fetchWithTimeout(
          `https://tasks.googleapis.com/tasks/v1/lists/${listId}/tasks?maxResults=${args?.limit || 20}&showCompleted=false`,
          {
            headers: { Authorization: `Bearer ${token}` },
          },
        );
        const data = await res.json();
        return {
          success: true,
          tasks: (data.items || []).map((t) => ({
            id: t.id,
            title: t.title,
            due: t.due,
            notes: t.notes,
            status: t.status,
          })),
        };
      }
      if (toolName === "create_task") {
        const listId = "@default";
        const res = await _fetchWithTimeout(`https://tasks.googleapis.com/tasks/v1/lists/${listId}/tasks`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            title: args.title,
            notes: args.notes || "",
            due: args.due || undefined,
          }),
        });
        const data = await res.json();
        return { success: true, task: data };
      }
      return { error: `Unknown tool: ${toolName}` };
    } catch (e) {
      return { error: `Google Tasks error: ${e.message}` };
    }
  }
}

module.exports = GoogleTasksConnector;
