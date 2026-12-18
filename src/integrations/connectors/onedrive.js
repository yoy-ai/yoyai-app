// ============================================
// YOYAI OneDrive Connector
// Microsoft Graph API — requires Microsoft OAuth app credentials
// Auth: Microsoft OAuth (same app as Outlook/Calendar)
// ============================================

const BaseConnector = require("../base-connector");
const oauth = require("../oauth");

class OneDriveConnector extends BaseConnector {
  constructor() {
    super("onedrive", {
      name: "OneDrive",
      category: "files",
      authType: "oauth2",
      description: "Microsoft OneDrive file storage via Microsoft Graph API.",
      requiredFields: [],
      tools: [
        {
          name: "list_files",
          description: "List files in OneDrive.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              folderId: { type: "string", default: "root" },
            },
            required: [],
          },
        },
        {
          name: "search_files",
          description: "Search files in OneDrive.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string" },
              limit: { type: "number", default: 10 },
            },
            required: ["query"],
          },
        },
        {
          name: "create_folder",
          description: "Create a folder in OneDrive.",
          parameters: {
            type: "object",
            properties: {
              name: { type: "string" },
              parentId: { type: "string", default: "root" },
            },
            required: ["name"],
          },
        },
        {
          name: "upload_file",
          description: "Upload a text file to OneDrive.",
          parameters: {
            type: "object",
            properties: {
              name: { type: "string" },
              content: { type: "string" },
              parentId: { type: "string", default: "root" },
            },
            required: ["name", "content"],
          },
        },
        {
          name: "delete_file",
          description: "Delete a file or folder from OneDrive.",
          parameters: {
            type: "object",
            properties: { fileId: { type: "string" } },
            required: ["fileId"],
          },
        },
        {
          name: "get_file_info",
          description: "Get metadata/details of a file or folder by item ID.",
          parameters: {
            type: "object",
            properties: { itemId: { type: "string" } },
            required: ["itemId"],
          },
        },
        {
          name: "download_file",
          description: "Get the download URL for a file.",
          parameters: {
            type: "object",
            properties: { itemId: { type: "string" } },
            required: ["itemId"],
          },
        },
        {
          name: "move_file",
          description: "Move a file to a different folder.",
          parameters: {
            type: "object",
            properties: {
              itemId: { type: "string" },
              destinationFolderId: { type: "string" },
            },
            required: ["itemId", "destinationFolderId"],
          },
        },
        {
          name: "copy_file",
          description: "Copy a file to a destination folder with a new name.",
          parameters: {
            type: "object",
            properties: {
              itemId: { type: "string" },
              destinationFolderId: { type: "string" },
              newName: { type: "string" },
            },
            required: ["itemId", "destinationFolderId", "newName"],
          },
        },
        {
          name: "share_file",
          description: "Create an anonymous view link for a file.",
          parameters: {
            type: "object",
            properties: { itemId: { type: "string" } },
            required: ["itemId"],
          },
        },
      ],
    });
  }

  loadCredentials() {
    try {
      const conn =
        oauth.getStoredConnection("microsoft") ||
        oauth.getStoredConnection("onedrive") ||
        oauth.getStoredConnection("outlook");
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

  async _getToken() {
    return (
      (await oauth.getValidAccessToken("microsoft").catch(() => null)) ||
      (await oauth.getValidAccessToken("outlook").catch(() => null))
    );
  }

  _fetch(url, opts = {}) {
    // INTEGR-05 fix: default 20s timeout on every Graph call (bare fetch had none)
    if (!opts.signal) opts.signal = AbortSignal.timeout(20000);
    return fetch(url, opts);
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
      const res = await this._fetch("https://graph.microsoft.com/v1.0/me/drive", {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(20000),
      });
      if (res.status === 401)
        return {
          success: false,
          message: "Microsoft token expired. Please reconnect.",
        };
      if (res.ok) {
        const data = await res.json();
        this.connected = true;
        this.accountEmail = data.owner?.user?.displayName || null;
        this.lastValidatedAt = new Date().toISOString();
        return {
          success: true,
          message: `OneDrive connected. Storage: ${data.quota ? Math.round((data.quota.used / 1073741824) * 10) / 10 + "GB used" : "available"}`,
        };
      }
      return {
        success: false,
        message: `OneDrive returned status ${res.status}`,
      };
    } catch (e) {
      return { success: false, message: `OneDrive test failed: ${e.message}` };
    }
  }

  // ---- shared single owners (exact-duplicate collapse) --------------------

  _graphUrl(path) {
    return `https://graph.microsoft.com/v1.0/me/drive/${path}`;
  }

  _drivePath(id) {
    return !id || id === "root" ? "root" : `items/${id}`;
  }

  _graphErr(e, status) {
    return e.error?.message || status;
  }

  _fileSummary(f) {
    return {
      id: f.id,
      name: f.name,
      type: f.folder ? "Folder" : "File",
      modified: f.lastModifiedDateTime,
      link: f.webUrl,
    };
  }

  _itemSummary(f) {
    return { id: f.id, name: f.name, link: f.webUrl };
  }

  // ---- one owner per tool -------------------------------------------------

  async _toolSearchFiles(args, headers) {
    const res = await this._fetch(this._graphUrl(`root/search(q='${encodeURIComponent(args.query)}')`), {
      headers,
    });
    if (!res.ok) {
      const e = await res.json().catch(() => ({}));
      return { error: `Search error: ${this._graphErr(e, res.status)}` };
    }
    const data = await res.json();
    return {
      success: true,
      files: (data.value || []).slice(0, args?.limit || 10).map((f) => this._fileSummary(f)),
    };
  }

  async _toolListFiles(args, headers) {
    const folder = this._drivePath(args?.folderId);
    const res = await this._fetch(
      this._graphUrl(`${folder}/children?$top=${args?.limit || 20}&$orderby=lastModifiedDateTime+desc`),
      { headers, signal: AbortSignal.timeout(20000) },
    );
    if (!res.ok) {
      const e = await res.json().catch(() => ({}));
      return { error: `List files error: ${this._graphErr(e, res.status)}` };
    }
    const data = await res.json();
    return {
      success: true,
      files: (data.value || []).map((f) => this._fileSummary(f)),
    };
  }

  async _toolCreateFolder(args, headers) {
    if (!args?.name) return { error: "name is required" };
    const parent = this._drivePath(args?.parentId);
    const res = await this._fetch(this._graphUrl(`${parent}/children`), {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: args.name,
        folder: {},
        "@microsoft.graph.conflictBehavior": "rename",
      }),
    });
    if (!res.ok) {
      const e = await res.json();
      return { error: `Create folder error: ${this._graphErr(e, res.status)}` };
    }
    const folder = await res.json();
    return { success: true, folder: this._itemSummary(folder) };
  }

  async _toolUploadFile(args, _headers, token) {
    if (!args?.name || !args?.content) return { error: "name and content are required" };
    const parent = this._drivePath(args?.parentId);
    const res = await this._fetch(
      this._graphUrl(`${parent}:/${encodeURIComponent(args.name)}:/content`),
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "text/plain",
        },
        body: args.content,
      },
    );
    if (!res.ok) return { error: `Upload error: ${res.status}` };
    const file = await res.json();
    return { success: true, file: this._itemSummary(file) };
  }

  async _toolDeleteFile(args, headers) {
    if (!args?.fileId) return { error: "fileId is required" };
    const res = await this._fetch(this._graphUrl(`items/${args.fileId}`), {
      method: "DELETE",
      headers,
    });
    return res.status === 204
      ? { success: true, message: "File deleted." }
      : { error: `Delete error: ${res.status}` };
  }

  async _toolGetFileInfo(args, headers) {
    if (!args?.itemId) return { error: "itemId is required" };
    const res = await this._fetch(this._graphUrl(`items/${args.itemId}`), {
      headers,
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) return { error: `Get file info error: ${res.status}` };
    const f = await res.json();
    return {
      success: true,
      file: {
        id: f.id,
        name: f.name,
        size: f.size,
        type: f.folder ? "Folder" : "File",
        modified: f.lastModifiedDateTime,
        link: f.webUrl,
        mimeType: f.file?.mimeType,
      },
    };
  }

  async _toolDownloadFile(args, headers) {
    if (!args?.itemId) return { error: "itemId is required" };
    const res = await this._fetch(this._graphUrl(`items/${args.itemId}`), {
      headers,
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) return { error: `Download file error: ${res.status}` };
    const f = await res.json();
    return {
      success: true,
      downloadUrl: f["@microsoft.graph.downloadUrl"] || null,
      name: f.name,
      size: f.size,
      message: "Use downloadUrl to download the file content.",
    };
  }

  async _toolMoveFile(args, headers) {
    if (!args?.itemId || !args?.destinationFolderId)
      return { error: "itemId and destinationFolderId are required" };
    const res = await this._fetch(this._graphUrl(`items/${args.itemId}`), {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        parentReference: { id: args.destinationFolderId },
      }),
    });
    if (!res.ok) {
      const e = await res.json();
      return { error: `Move error: ${this._graphErr(e, res.status)}` };
    }
    const f = await res.json();
    return {
      success: true,
      file: this._itemSummary(f),
      message: "File moved.",
    };
  }

  async _toolCopyFile(args, headers) {
    if (!args?.itemId || !args?.destinationFolderId || !args?.newName)
      return {
        error: "itemId, destinationFolderId, and newName are required",
      };
    const res = await this._fetch(this._graphUrl(`items/${args.itemId}/copy`), {
      method: "POST",
      headers,
      body: JSON.stringify({
        parentReference: { id: args.destinationFolderId },
        name: args.newName,
      }),
    });
    return res.status === 202
      ? {
          success: true,
          message: `Copy of file initiated as "${args.newName}".`,
        }
      : { error: `Copy error: ${res.status}` };
  }

  async _toolShareFile(args, headers) {
    if (!args?.itemId) return { error: "itemId is required" };
    const res = await this._fetch(this._graphUrl(`items/${args.itemId}/createLink`), {
      method: "POST",
      headers,
      body: JSON.stringify({ type: "view", scope: "anonymous" }),
    });
    if (!res.ok) {
      const e = await res.json();
      return { error: `Share error: ${this._graphErr(e, res.status)}` };
    }
    const d = await res.json();
    return {
      success: true,
      shareLink: d.link?.webUrl,
      type: d.link?.type,
      scope: d.link?.scope,
    };
  }

  // Thin dispatcher: auth + registry lookup — no per-tool branches here.
  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "OneDrive not connected." };
    try {
      const token = await this._getToken();
      if (!token) return { error: "Microsoft token not available. Please reconnect." };
      const headers = {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      };
      const handler = OneDriveConnector.TOOL_HANDLERS[toolName];
      if (!handler) return { error: `Unknown tool: ${toolName}` };
      return await handler.call(this, args, headers, token);
    } catch (e) {
      return { error: `OneDrive error: ${e.message}` };
    }
  }
}

// Single dispatch registry — one owner per tool name (single-owner rule).
OneDriveConnector.TOOL_HANDLERS = {
  search_files: OneDriveConnector.prototype._toolSearchFiles,
  list_files: OneDriveConnector.prototype._toolListFiles,
  create_folder: OneDriveConnector.prototype._toolCreateFolder,
  upload_file: OneDriveConnector.prototype._toolUploadFile,
  delete_file: OneDriveConnector.prototype._toolDeleteFile,
  get_file_info: OneDriveConnector.prototype._toolGetFileInfo,
  download_file: OneDriveConnector.prototype._toolDownloadFile,
  move_file: OneDriveConnector.prototype._toolMoveFile,
  copy_file: OneDriveConnector.prototype._toolCopyFile,
  share_file: OneDriveConnector.prototype._toolShareFile,
};

module.exports = OneDriveConnector;
