// ============================================
// YOYAI Google Drive Connector
// Runtime truth:
// - OAuth mode: list/search files via Google Drive REST API
// - Uses the same Google OAuth token set as Gmail (drive.readonly scope)
// - Read-only by default — write operations require approval + additional scopes
// ============================================

const BaseConnector = require("../base-connector");
const oauth = require("../oauth");
const calendarCache = require("../../calendar/calendar-sync-cache");

class GoogleDriveConnector extends BaseConnector {
  constructor() {
    super("google-drive", {
      name: "Google Drive",
      category: "files",
      authType: "oauth2",
      description: "Google Drive integration for searching and retrieving files using OAuth.",
      requiredFields: [],
      tools: [
        {
          name: "search_files",
          description: "Search files in Google Drive by name or content query.",
          parameters: {
            type: "object",
            properties: {
              query: {
                type: "string",
                description: "Search query (filename, content, or Drive query syntax)",
              },
              limit: {
                type: "number",
                description: "Maximum number of results",
                default: 10,
              },
              fileType: {
                type: "string",
                description: 'Filter by MIME type (e.g., "document", "spreadsheet", "pdf")',
                default: "",
              },
            },
            required: ["query"],
          },
        },
        {
          name: "list_files",
          description: "List recent files in Google Drive.",
          parameters: {
            type: "object",
            properties: {
              limit: {
                type: "number",
                description: "Number of files to list",
                default: 10,
              },
              orderBy: {
                type: "string",
                description: "Sort order: modifiedTime, name, viewedByMeTime",
                default: "modifiedTime desc",
              },
              folderId: {
                type: "string",
                description: "Folder ID to list (default: root)",
                default: "root",
              },
            },
            required: [],
          },
        },
        {
          name: "get_file_info",
          description: "Get metadata and details about a specific file.",
          parameters: {
            type: "object",
            properties: {
              fileId: { type: "string", description: "Google Drive file ID" },
            },
            required: ["fileId"],
          },
        },
        {
          name: "create_folder",
          description: "Create a new folder in Drive.",
          parameters: {
            type: "object",
            properties: {
              name: { type: "string" },
              parentId: {
                type: "string",
                description: "Parent folder ID. Default: root.",
              },
            },
            required: ["name"],
          },
        },
        {
          name: "delete_file",
          description: "Move a file or folder to trash.",
          parameters: {
            type: "object",
            properties: { fileId: { type: "string" } },
            required: ["fileId"],
          },
        },
        {
          name: "copy_file",
          description: "Copy a file to a destination.",
          parameters: {
            type: "object",
            properties: {
              fileId: { type: "string" },
              name: { type: "string", description: "New file name" },
              parentId: { type: "string" },
            },
            required: ["fileId"],
          },
        },
        {
          name: "share_file",
          description: "Share a file with an email address.",
          parameters: {
            type: "object",
            properties: {
              fileId: { type: "string" },
              email: { type: "string" },
              role: {
                type: "string",
                enum: ["reader", "commenter", "writer"],
                default: "reader",
              },
            },
            required: ["fileId", "email"],
          },
        },
        {
          name: "move_file",
          description: "Move a file to a different folder.",
          parameters: {
            type: "object",
            properties: {
              fileId: { type: "string" },
              newParentId: { type: "string" },
            },
            required: ["fileId", "newParentId"],
          },
        },
        {
          name: "sync_now",
          description:
            "Refresh the local Drive mirror now using incremental sync (Drive changes API), then read from cache. Call this when the user needs the freshest file list.",
          parameters: { type: "object", properties: {} },
        },
        {
          name: "sync_status",
          description:
            "Report the freshness of the local Drive mirror: files cached, last sync time, sync mode and whether an incremental token is held. Read-only. Call before sync_now to decide whether a refresh is actually needed.",
          parameters: { type: "object", properties: {} },
        },
      ],
    });
  }

  // ============================================
  // INTERNAL: Get valid OAuth token for Drive
  // Reuses the same Google OAuth token as Gmail (same app, same token store)
  // ============================================
  async _getAccessToken() {
    // Try google-drive token store first, fall back to gmail (same Google OAuth app)
    let token = await oauth.getValidAccessToken("google-drive").catch(() => null);
    if (!token) {
      token = await oauth.getValidAccessToken("gmail").catch(() => null);
    }
    if (!token) throw new Error("Google Drive not authorized. Please connect via Gmail/Google setup first.");
    return token;
  }

  async _driveRequest(path, params = {}) {
    const token = await this._getAccessToken();
    const url = new URL(`https://www.googleapis.com/drive/v3/${path}`);
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
    });
    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: { message: res.statusText } }));
      throw new Error(err?.error?.message || `Drive API error ${res.status}`);
    }
    return await res.json();
  }

  async _driveWrite(method, path, body = null, queryParams = {}) {
    const token = await this._getAccessToken();
    const url = new URL(`https://www.googleapis.com/drive/v3/${path}`);
    Object.entries(queryParams).forEach(([k, v]) => {
      if (v !== undefined) url.searchParams.set(k, String(v));
    });
    const opts = {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
    };
    if (body) opts.body = JSON.stringify(body);
    opts.signal = AbortSignal.timeout(15000);
    const res = await fetch(url.toString(), opts);
    if (res.status === 204) return {};
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: { message: res.statusText } }));
      throw new Error(err?.error?.message || `Drive write error ${res.status}`);
    }
    const ct = res.headers.get("content-type") || "";
    return ct.includes("json") ? await res.json() : {};
  }

  // ============================================
  // CONNECTION MANAGEMENT
  // Google Drive uses OAuth tokens — no separate credentials stored
  // Connected = a valid Google OAuth token exists with drive scope
  // ============================================
  loadCredentials() {
    // Try to detect connection from OAuth token store
    try {
      const conn = oauth.getStoredConnection("gmail") || oauth.getStoredConnection("google-drive");
      if (conn?.accessToken) {
        this.connected = true;
        this.accountEmail = conn.email || conn.accountEmail || null;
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

  async testConnection() {
    try {
      this.loadCredentials();
      const token = await this._getAccessToken();
      if (!token)
        return {
          success: false,
          message: "No valid Google OAuth token found. Please reconnect via Gmail setup.",
        };

      const result = await this._driveRequest("files", {
        pageSize: 1,
        fields: "files(id,name)",
        orderBy: "modifiedTime desc",
      });
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Google Drive connected. ${result.files?.length ? `Found files.` : "No files found (empty drive)."}`,
      };
    } catch (e) {
      this.connected = false;
      this.lastError = e.message;
      return {
        success: false,
        message: `Google Drive connection failed: ${e.message}`,
      };
    }
  }

  // ============================================
  // TOOLS
  // ============================================
  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) {
      return {
        error: "Google Drive is not connected. Please set up Google Drive first.",
      };
    }

    try {
      switch (toolName) {
        case "search_files":
          return await this._searchFiles(args || {});
        case "list_files":
          return await this._listFiles(args || {});
        case "get_file_info":
          return await this._getFileInfo(args || {});
        case "create_folder": {
          const body = {
            name: args.name,
            mimeType: "application/vnd.google-apps.folder",
            parents: args.parentId && args.parentId !== "root" ? [args.parentId] : undefined,
          };
          const d = await this._driveWrite("POST", "files", body);
          return {
            success: true,
            folderId: d.id,
            name: d.name,
            message: `Folder "${args.name}" created.`,
          };
        }
        case "delete_file": {
          await this._driveWrite("DELETE", `files/${args.fileId}`);
          return {
            success: true,
            message: `File ${args.fileId} moved to trash.`,
          };
        }
        case "copy_file": {
          const body = {};
          if (args.name) body.name = args.name;
          if (args.parentId) body.parents = [args.parentId];
          const d = await this._driveWrite("POST", `files/${args.fileId}/copy`, body);
          return {
            success: true,
            fileId: d.id,
            name: d.name,
            message: `File copied.`,
          };
        }
        case "share_file": {
          const body = {
            type: "user",
            role: args.role || "reader",
            emailAddress: args.email,
          };
          await this._driveWrite("POST", `files/${args.fileId}/permissions`, body, { sendNotificationEmail: "true" });
          return {
            success: true,
            message: `File ${args.fileId} shared with ${args.email} as ${args.role || "reader"}.`,
          };
        }
        case "move_file": {
          // Get current parents first
          const info = await this._driveRequest(`files/${args.fileId}`, {
            fields: "parents",
          });
          const oldParents = (info.parents || []).join(",");
          const d = await this._driveWrite(
            "PATCH",
            `files/${args.fileId}`,
            {},
            {
              addParents: args.newParentId,
              removeParents: oldParents,
              fields: "id,name,parents",
            },
          );
          return {
            success: true,
            fileId: d.id,
            name: d.name,
            newParents: d.parents,
            message: `File moved.`,
          };
        }
        case "sync_now":
          return await this._syncNow();
        case "sync_status":
          return await this._syncStatus();
        default:
          return { error: `Unknown Google Drive tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Google Drive error: ${e.message}` };
    }
  }

  /** Lazy handle on the shared Calendar/Drive sync engine (cache-first reads). */
  _calendarSyncEngine() {
    try {
      return typeof this.calendarSyncProvider === "function" ? this.calendarSyncProvider() : null;
    } catch (_) {
      return null;
    }
  }

  /** Incremental Drive sync into the local mirror (agent-callable). */
  async _syncNow() {
    const sync = this._calendarSyncEngine();
    if (!sync) return { success: false, error: "Drive sync engine unavailable." };
    try {
      const r = await sync.syncDrive({});
      return {
        success: true,
        mode: r.mode,
        added: r.added,
        updated: r.updated,
        removed: r.removed,
        total: r.total,
        message:
          "Drive mirror refreshed (" +
          r.mode +
          ") - " +
          r.added +
          " added, " +
          r.updated +
          " updated, " +
          r.removed +
          " removed, " +
          r.total +
          " cached.",
      };
    } catch (e) {
      return { success: false, error: "Drive sync failed: " + e.message };
    }
  }

  /** Report mirror freshness without touching the network (read-only). */
  async _syncStatus() {
    const sync = this._calendarSyncEngine();
    if (!sync || typeof sync.getStats !== "function") {
      return { success: false, error: "Drive sync engine unavailable." };
    }
    try {
      const stats = sync.getStats();
      const src = (stats.sources || []).find((s) => s.key === "drive:changes") || null;
      const lastSyncAt = src && src.lastSyncAt ? src.lastSyncAt : null;
      const ageMinutes = lastSyncAt ? Math.round((Date.now() - lastSyncAt) / 60000) : null;
      return {
        success: true,
        source: "drive:changes",
        files: stats.files,
        lastSyncAt,
        ageMinutes,
        mode: src ? src.mode : null,
        hasToken: !!(src && src.hasToken),
        stale: lastSyncAt ? ageMinutes > 180 : true,
        message: lastSyncAt
          ? "Drive mirror: " + stats.files + " files, last synced " + ageMinutes + " min ago."
          : "Drive mirror: " + stats.files + " files, never synced.",
      };
    } catch (e) {
      return { success: false, error: "Drive sync status failed: " + e.message };
    }
  }

  async _searchFiles({ query, limit = 10, fileType = "" }) {
    if (!query) return { success: false, error: "Search query is required." };

    const sync = this._calendarSyncEngine();
    // The mirror indexes file NAMES only (no fullText) → skip when a mime filter is applied.
    const cached = fileType
      ? null
      : calendarCache.cachedDriveFiles(sync, { query, limit, friendlyMime: (m) => this._friendlyMime(m) });
    if (cached) return cached;

    // Build Drive query string
    let q = `name contains '${query.replace(/'/g, "\\'")}' or fullText contains '${query.replace(/'/g, "\\'")}'`;
    const MIME_MAP = {
      document: "application/vnd.google-apps.document",
      spreadsheet: "application/vnd.google-apps.spreadsheet",
      presentation: "application/vnd.google-apps.presentation",
      pdf: "application/pdf",
      folder: "application/vnd.google-apps.folder",
    };
    if (fileType && MIME_MAP[fileType.toLowerCase()]) {
      q += ` and mimeType = '${MIME_MAP[fileType.toLowerCase()]}'`;
    }
    q += ` and trashed = false`;

    const result = await this._driveRequest("files", {
      q,
      pageSize: Math.min(limit, 50),
      fields: "files(id,name,mimeType,modifiedTime,webViewLink,size)",
      orderBy: "modifiedTime desc",
    });

    calendarCache.scheduleRefresh(sync, "drive", {});
    return {
      success: true,
      query,
      files: (result.files || []).map((f) => ({
        id: f.id,
        name: f.name,
        type: this._friendlyMime(f.mimeType),
        modified: f.modifiedTime,
        link: f.webViewLink,
        size: f.size ? `${Math.round(Number(f.size) / 1024)}KB` : null,
      })),
      total: (result.files || []).length,
    };
  }

  async _listFiles({ limit = 10, orderBy = "modifiedTime desc", folderId = "root" }) {
    const q = folderId === "root" ? `trashed = false` : `'${folderId}' in parents and trashed = false`;

    const result = await this._driveRequest("files", {
      q,
      pageSize: Math.min(limit, 50),
      fields: "files(id,name,mimeType,modifiedTime,webViewLink)",
      orderBy,
    });

    return {
      success: true,
      files: (result.files || []).map((f) => ({
        id: f.id,
        name: f.name,
        type: this._friendlyMime(f.mimeType),
        modified: f.modifiedTime,
        link: f.webViewLink,
      })),
      total: (result.files || []).length,
    };
  }

  async _getFileInfo({ fileId }) {
    if (!fileId) return { success: false, error: "fileId is required." };
    const f = await this._driveRequest(`files/${fileId}`, {
      fields: "id,name,mimeType,modifiedTime,createdTime,webViewLink,size,owners,description,parents",
    });
    return {
      success: true,
      id: f.id,
      name: f.name,
      type: this._friendlyMime(f.mimeType),
      created: f.createdTime,
      modified: f.modifiedTime,
      link: f.webViewLink,
      size: f.size ? `${Math.round(Number(f.size) / 1024)}KB` : null,
      owner: f.owners?.[0]?.displayName || null,
      description: f.description || null,
    };
  }

  _friendlyMime(mimeType) {
    const MAP = {
      "application/vnd.google-apps.document": "Google Doc",
      "application/vnd.google-apps.spreadsheet": "Google Sheet",
      "application/vnd.google-apps.presentation": "Google Slides",
      "application/vnd.google-apps.folder": "Folder",
      "application/pdf": "PDF",
      "image/jpeg": "JPEG Image",
      "image/png": "PNG Image",
    };
    return MAP[mimeType] || mimeType || "File";
  }
}

module.exports = GoogleDriveConnector;
