// ============================================
// YOYAI Miro Connector
// Collaborative whiteboard platform — 60M+ users
// Auth: OAuth 2.0 Access Token
// API: https://developers.miro.com/reference/api-reference
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class MiroConnector extends BaseConnector {
  constructor() {
    super("miro", {
      name: "Miro",
      category: "projects",
      authType: "apikey",
      description:
        "Create and manage Miro whiteboards: add sticky notes, cards, shapes and text, list boards and manage members.",
      requiredFields: [
        {
          key: "accessToken",
          label: "Access Token",
          type: "password",
          placeholder: "your-access-token",
          help: "miro.com/app/settings/user-profile/apps → Manage apps → Create App → Generate OAuth token with boards:read and boards:write scopes",
        },
      ],
      tools: [
        {
          name: "list_boards",
          description: "List Miro boards.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              query: { type: "string" },
            },
            required: [],
          },
        },
        {
          name: "get_board",
          description: "Get details of a board.",
          parameters: {
            type: "object",
            properties: { boardId: { type: "string" } },
            required: ["boardId"],
          },
        },
        {
          name: "create_board",
          description: "Create a new Miro board.",
          parameters: {
            type: "object",
            properties: {
              name: { type: "string" },
              description: { type: "string" },
            },
            required: ["name"],
          },
        },
        {
          name: "list_items",
          description: "List items on a board.",
          parameters: {
            type: "object",
            properties: {
              boardId: { type: "string" },
              limit: { type: "number", default: 50 },
            },
            required: ["boardId"],
          },
        },
        {
          name: "create_sticky_note",
          description: "Create a sticky note on a board.",
          parameters: {
            type: "object",
            properties: {
              boardId: { type: "string" },
              content: { type: "string" },
              color: {
                type: "string",
                enum: [
                  "light_yellow",
                  "light_green",
                  "cyan",
                  "pink",
                  "light_pink",
                  "orange",
                  "light_blue",
                  "red",
                  "violet",
                  "gray",
                ],
                default: "light_yellow",
              },
              x: { type: "number", default: 0 },
              y: { type: "number", default: 0 },
            },
            required: ["boardId", "content"],
          },
        },
        {
          name: "create_card",
          description: "Create a card item on a board.",
          parameters: {
            type: "object",
            properties: {
              boardId: { type: "string" },
              title: { type: "string" },
              description: { type: "string" },
              dueDate: { type: "string", description: "ISO 8601 date" },
              x: { type: "number", default: 0 },
              y: { type: "number", default: 0 },
            },
            required: ["boardId", "title"],
          },
        },
        {
          name: "create_text",
          description: "Add a text block on a board.",
          parameters: {
            type: "object",
            properties: {
              boardId: { type: "string" },
              content: { type: "string" },
              x: { type: "number", default: 0 },
              y: { type: "number", default: 0 },
            },
            required: ["boardId", "content"],
          },
        },
        {
          name: "delete_item",
          description: "Delete an item from a board.",
          parameters: {
            type: "object",
            properties: {
              boardId: { type: "string" },
              itemId: { type: "string" },
            },
            required: ["boardId", "itemId"],
          },
        },
        {
          name: "list_members",
          description: "List members of a board.",
          parameters: {
            type: "object",
            properties: { boardId: { type: "string" } },
            required: ["boardId"],
          },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "api.miro.com",
        port: 443,
        path: `/v2${path}`,
        method,
        headers: {
          Authorization: `Bearer ${this.credentials?.accessToken || ""}`,
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": "YOY-AI/1.0",
        },
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            if (res.statusCode === 204) return resolve({});
            const json = JSON.parse(data);
            if (res.statusCode === 401) return reject(new Error("Invalid or expired Miro access token."));
            if (res.statusCode === 403)
              return reject(new Error("Insufficient Miro permissions. Ensure boards:read and boards:write scopes."));
            if (res.statusCode >= 400)
              return reject(new Error(json.message || json.type || `Miro error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Miro API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Miro API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.accessToken) return { success: false, message: "Access Token is required." };
      const d = await this._request("GET", "/boards?limit=1");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Miro connected. ${d.total || 0} boards found.`,
      };
    } catch (e) {
      return { success: false, message: `Miro: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Miro is not connected." };
    try {
      switch (toolName) {
        case "list_boards": {
          let q = `?limit=${args.limit || 20}`;
          if (args.query) q += `&query=${encodeURIComponent(args.query)}`;
          const d = await this._request("GET", `/boards${q}`);
          return {
            success: true,
            boards: (d.data || []).map((b) => ({
              id: b.id,
              name: b.name,
              description: b.description,
              viewLink: b.viewLink,
              createdAt: b.createdAt,
            })),
          };
        }
        case "get_board": {
          const d = await this._request("GET", `/boards/${args.boardId}`);
          return {
            success: true,
            board: {
              id: d.id,
              name: d.name,
              description: d.description,
              viewLink: d.viewLink,
              owner: d.owner?.name,
              createdAt: d.createdAt,
            },
          };
        }
        case "create_board": {
          const d = await this._request("POST", "/boards", {
            name: args.name,
            description: args.description || "",
          });
          return {
            success: true,
            board: { id: d.id, name: d.name, viewLink: d.viewLink },
          };
        }
        case "list_items": {
          const d = await this._request("GET", `/boards/${args.boardId}/items?limit=${args.limit || 50}`);
          return {
            success: true,
            items: (d.data || []).map((i) => ({
              id: i.id,
              type: i.type,
              content: i.data?.content || i.data?.title,
              position: i.position,
            })),
          };
        }
        case "create_sticky_note": {
          const body = {
            data: { content: args.content, shape: "square" },
            style: { fillColor: args.color || "light_yellow" },
            position: { x: args.x || 0, y: args.y || 0 },
          };
          const d = await this._request("POST", `/boards/${args.boardId}/sticky_notes`, body);
          return {
            success: true,
            item: { id: d.id, type: d.type, content: d.data?.content },
          };
        }
        case "create_card": {
          const body = {
            data: { title: args.title, description: args.description || "" },
            position: { x: args.x || 0, y: args.y || 0 },
          };
          if (args.dueDate) body.data.dueDate = args.dueDate;
          const d = await this._request("POST", `/boards/${args.boardId}/cards`, body);
          return {
            success: true,
            item: { id: d.id, type: d.type, title: d.data?.title },
          };
        }
        case "create_text": {
          const body = {
            data: { content: args.content },
            position: { x: args.x || 0, y: args.y || 0 },
          };
          const d = await this._request("POST", `/boards/${args.boardId}/texts`, body);
          return { success: true, item: { id: d.id, type: d.type } };
        }
        case "delete_item": {
          await this._request("DELETE", `/boards/${args.boardId}/items/${args.itemId}`);
          return {
            success: true,
            message: `Item ${args.itemId} deleted from board.`,
          };
        }
        case "list_members": {
          const d = await this._request("GET", `/boards/${args.boardId}/members`);
          return {
            success: true,
            members: (d.data || []).map((m) => ({
              id: m.id,
              name: m.name,
              email: m.email,
              role: m.role,
            })),
          };
        }
        default:
          return { error: `Unknown Miro tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Miro error: ${e.message}` };
    }
  }
}

module.exports = MiroConnector;
