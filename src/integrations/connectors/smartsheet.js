// ============================================
// YOYAI Smartsheet Connector
// Project tracking, grid databases, automations
// Auth: API Token
// API: https://smartsheet.redoc.ly/
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class SmartsheetConnector extends BaseConnector {
  constructor() {
    super("smartsheet", {
      name: "Smartsheet",
      category: "productivity",
      authType: "apikey",
      description: "Manage sheets, rows, columns and automations in Smartsheet for project tracking.",
      requiredFields: [
        {
          key: "apiToken",
          label: "API Token",
          type: "password",
          placeholder: "xxx...",
          help: "Smartsheet → Account → Apps & Integrations → API Access → Generate new access token.",
        },
      ],
      tools: [
        {
          name: "list_sheets",
          description: "List all sheets in your account.",
          parameters: {
            type: "object",
            properties: { limit: { type: "number", default: 50 } },
            required: [],
          },
        },
        {
          name: "get_sheet",
          description: "Get sheet data including all rows and columns.",
          parameters: {
            type: "object",
            properties: { sheetId: { type: "string" } },
            required: ["sheetId"],
          },
        },
        {
          name: "add_row",
          description: "Add a new row to a sheet.",
          parameters: {
            type: "object",
            properties: {
              sheetId: { type: "string" },
              cells: {
                type: "array",
                description: "Array of {columnId, value} objects",
              },
              toTop: { type: "boolean", default: false },
            },
            required: ["sheetId", "cells"],
          },
        },
        {
          name: "update_row",
          description: "Update cells in an existing row.",
          parameters: {
            type: "object",
            properties: {
              sheetId: { type: "string" },
              rowId: { type: "string" },
              cells: {
                type: "array",
                description: "Array of {columnId, value} objects",
              },
            },
            required: ["sheetId", "rowId", "cells"],
          },
        },
        {
          name: "delete_row",
          description: "Delete a row from a sheet.",
          parameters: {
            type: "object",
            properties: {
              sheetId: { type: "string" },
              rowId: { type: "string" },
            },
            required: ["sheetId", "rowId"],
          },
        },
        {
          name: "search",
          description: "Search for text across all sheets.",
          parameters: {
            type: "object",
            properties: { query: { type: "string" } },
            required: ["query"],
          },
        },
        {
          name: "get_columns",
          description: "List all columns in a sheet.",
          parameters: {
            type: "object",
            properties: { sheetId: { type: "string" } },
            required: ["sheetId"],
          },
        },
        {
          name: "add_comment",
          description: "Add a discussion comment to a row.",
          parameters: {
            type: "object",
            properties: {
              sheetId: { type: "string" },
              rowId: { type: "string" },
              comment: { type: "string" },
            },
            required: ["sheetId", "rowId", "comment"],
          },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const post = body ? JSON.stringify(body) : "";
      const opts = {
        hostname: "api.smartsheet.com",
        port: 443,
        path: `/2.0${path}`,
        method,
        headers: {
          Authorization: `Bearer ${this.credentials?.apiToken || ""}`,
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
            if (res.statusCode === 401) return reject(new Error("Invalid Smartsheet API token."));
            if (res.statusCode >= 400) return reject(new Error(json.message || `Smartsheet error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Smartsheet API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Smartsheet API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiToken) return { success: false, message: "API Token is required." };
      const d = await this._request("GET", "/users/me");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Smartsheet connected: ${d.firstName} ${d.lastName} (${d.email})`,
      };
    } catch (e) {
      return { success: false, message: `Smartsheet: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Smartsheet is not connected." };
    try {
      switch (toolName) {
        case "list_sheets": {
          const d = await this._request("GET", `/sheets?pageSize=${args.limit || 50}`);
          return {
            success: true,
            total: d.totalCount,
            sheets: (d.data || []).map((s) => ({
              id: s.id,
              name: s.name,
              rows: s.rows,
              permalink: s.permalink,
              modifiedAt: s.modifiedAt,
            })),
          };
        }
        case "get_sheet": {
          const d = await this._request("GET", `/sheets/${args.sheetId}`);
          const cols = (d.columns || []).reduce((m, c) => {
            m[c.id] = c.title;
            return m;
          }, {});
          const rows = (d.rows || []).map((r) => {
            const obj = { id: String(r.id), rowNumber: r.rowNumber };
            (r.cells || []).forEach((c) => {
              if (cols[c.columnId]) obj[cols[c.columnId]] = c.value;
            });
            return obj;
          });
          return {
            success: true,
            sheetId: args.sheetId,
            name: d.name,
            columns: Object.values(cols),
            rowCount: rows.length,
            rows: rows.slice(0, 50),
          };
        }
        case "add_row": {
          const row = { toTop: args.toTop || false, cells: args.cells };
          const d = await this._request("POST", `/sheets/${args.sheetId}/rows`, [row]);
          return {
            success: true,
            rowId: d.result?.[0]?.id,
            rowNumber: d.result?.[0]?.rowNumber,
            message: "Row added.",
          };
        }
        case "update_row": {
          const d = await this._request("PUT", `/sheets/${args.sheetId}/rows`, [
            { id: parseInt(args.rowId, 10), cells: args.cells },
          ]);
          return {
            success: true,
            updated: d.result?.length,
            message: `Row ${args.rowId} updated.`,
          };
        }
        case "delete_row": {
          await this._request("DELETE", `/sheets/${args.sheetId}/rows?rowIds=${args.rowId}`);
          return { success: true, message: `Row ${args.rowId} deleted.` };
        }
        case "search": {
          const d = await this._request("GET", `/search?query=${encodeURIComponent(args.query)}`);
          return {
            success: true,
            query: args.query,
            results: (d.results || []).slice(0, 20).map((r) => ({
              objectType: r.objectType,
              sheetId: r.parentObjectId,
              rowId: r.rowId,
              text: r.text,
            })),
          };
        }
        case "get_columns": {
          const d = await this._request("GET", `/sheets/${args.sheetId}/columns`);
          return {
            success: true,
            columns: (d.data || []).map((c) => ({
              id: c.id,
              title: c.title,
              type: c.type,
              primary: c.primary,
            })),
          };
        }
        case "add_comment": {
          const d = await this._request("POST", `/sheets/${args.sheetId}/rows/${args.rowId}/discussions`, {
            comment: { text: args.comment },
          });
          return {
            success: true,
            discussionId: d.result?.id,
            commentId: d.result?.comments?.[0]?.id,
            message: "Comment added.",
          };
        }
        default:
          return { error: `Unknown Smartsheet tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Smartsheet error: ${e.message}` };
    }
  }
}

module.exports = SmartsheetConnector;
