// ============================================
// YOYAI Dropbox Connector
// Auth: Access Token
// Tools: list_files, upload_file, download_file, search_files, get_space_usage
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class DropboxConnector extends BaseConnector {
  constructor() {
    super("dropbox", {
      name: "Dropbox",
      category: "apps",
      authType: "apikey",
      description: "Manage files in Dropbox - list, upload, download, and search files.",
      requiredFields: [
        {
          key: "accessToken",
          label: "Access Token",
          type: "password",
          placeholder: "access token",
          help: "Dropbox → App Console → Your App → Generate access token",
        },
      ],
      tools: [
        {
          name: "list_files",
          description: "List files in a Dropbox folder.",
          parameters: {
            type: "object",
            properties: {
              path: { type: "string", description: "Folder path (e.g., / or /Documents)", default: "" },
            },
            required: [],
          },
        },
        {
          name: "upload_file",
          description: "Upload a file to Dropbox.",
          parameters: {
            type: "object",
            properties: {
              path: { type: "string", description: "Destination path including filename" },
              content: { type: "string", description: "File content as base64 or text" },
              mode: { type: "string", description: "add, overwrite, or update", default: "add" },
            },
            required: ["path", "content"],
          },
        },
        {
          name: "download_file",
          description: "Download a file from Dropbox.",
          parameters: {
            type: "object",
            properties: {
              path: { type: "string", description: "Full path to the file" },
            },
            required: ["path"],
          },
        },
        {
          name: "search_files",
          description: "Search for files in Dropbox.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string", description: "Search query string" },
              path: { type: "string", description: "Optional folder to search in" },
            },
            required: ["query"],
          },
        },
        {
          name: "get_space_usage",
          description: "Get Dropbox storage space usage.",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
  }

  _apiRequest(method, endpoint, data = null) {
    return new Promise((resolve, reject) => {
      const options = {
        hostname: "api.dropboxapi.com",
        path: `/2${endpoint}`,
        method: method,
        headers: {
          Authorization: `Bearer ${this.credentials.accessToken}`,
          "Content-Type": "application/json",
        },
      };

      const req = https.request(options, (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => {
          // For download endpoints, body may be binary
          if (endpoint === "/files/download") {
            resolve({
              contentType: res.headers["content-type"],
              content: body,
              contentDisposition: res.headers["content-disposition"],
            });
            return;
          }

          try {
            const json = body ? JSON.parse(body) : {};
            if (res.statusCode >= 400) {
              reject(new Error(json.error_summary || json.error?.[".tag"] || `HTTP ${res.statusCode}`));
            } else {
              resolve(json);
            }
          } catch (e) {
            reject(new Error("Invalid API response"));
          }
        });
      });

      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("API timeout"));
      });

      if (data && method !== "GET") req.write(JSON.stringify(data));
      req.end();
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.accessToken) {
        return { success: false, message: "Access token is required." };
      }
      const result = await this._apiRequest("POST", "/users/get_current_account", null);
      return { success: true, message: `Connected! Account: ${result.name?.display_name || result.email}` };
    } catch (e) {
      return { success: false, message: `Dropbox connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.accessToken) {
      return { error: "Dropbox is not configured. Please add your access token." };
    }

    try {
      switch (toolName) {
        case "list_files":
          return await this._listFiles(args.path || "");
        case "upload_file":
          return await this._uploadFile(args.path, args.content, args.mode);
        case "download_file":
          return await this._downloadFile(args.path);
        case "search_files":
          return await this._searchFiles(args.query, args.path);
        case "get_space_usage":
          return await this._getSpaceUsage();
        default:
          return { error: `Unknown Dropbox tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Dropbox error: ${e.message}` };
    }
  }

  async _listFiles(path) {
    const data = { path: path || "" };
    const result = await this._apiRequest("POST", "/files/list_folder", data);
    const files = (result.entries || []).map((f) => ({
      id: f.id,
      name: f.name,
      path: f.path_display,
      type: f[".tag"],
      size: f.size,
    }));
    return { success: true, files, total: files.length };
  }

  async _uploadFile(path, content, mode) {
    // Note: For real implementation, would need content-type header adjustment for binary
    const data = { path: path, mode: mode || "add", contents: content, autorename: true };
    const result = await this._apiRequest("POST", "/files/upload", data);
    return {
      success: true,
      file: { id: result.id, name: result.name, path: result.path_display },
      message: `File uploaded.`,
    };
  }

  async _downloadFile(path) {
    const data = { path: path };
    const result = await this._apiRequest("POST", "/files/download", data);
    return { success: true, content: result.content, contentType: result.contentType };
  }

  async _searchFiles(query, path) {
    const data = {
      query: query,
      options: { path: path || "" },
    };
    const result = await this._apiRequest("POST", "/files/search_v2", data);
    const files = (result.matches || []).map((m) => ({
      id: m.metadata?.metadata?.id,
      name: m.metadata?.metadata?.name,
      path: m.metadata?.metadata?.path_display,
      type: m.metadata?.metadata?.[".tag"],
    }));
    return { success: true, files, total: files.length };
  }

  async _getSpaceUsage() {
    const result = await this._apiRequest("POST", "/users/get_space_usage", null);
    return {
      success: true,
      usage: {
        used: result.used,
        allocated: result.allocation?.allocated,
        percentUsed: ((result.used / result.allocation?.allocated) * 100).toFixed(2),
      },
    };
  }
}

module.exports = DropboxConnector;
