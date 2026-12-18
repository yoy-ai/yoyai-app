// ============================================
// YOYAI Monday.com Connector
// Auth: API Token (GraphQL)
// Tools: list_boards, list_items, create_item, update_item
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class MondayConnector extends BaseConnector {
  constructor() {
    super("monday", {
      name: "Monday.com",
      category: "business",
      authType: "token",
      description: "Manage boards and items in Monday.com using GraphQL API.",
      requiredFields: [
        {
          key: "apiToken",
          label: "API Token",
          type: "password",
          placeholder: "eyJxxx...",
          help: "Monday.com Profile → Admin → API → Personal API Token",
        },
      ],
      tools: [
        {
          name: "list_boards",
          description: "List all boards in your Monday.com account.",
          parameters: {
            type: "object",
            properties: {},
            required: [],
          },
        },
        {
          name: "list_items",
          description: "List items (rows) in a specific board.",
          parameters: {
            type: "object",
            properties: {
              board_id: { type: "number", description: "Board ID to list items from" },
              limit: { type: "number", description: "Number of items to return", default: 50 },
            },
            required: ["board_id"],
          },
        },
        {
          name: "create_item",
          description: "Create a new item in a board.",
          parameters: {
            type: "object",
            properties: {
              board_id: { type: "number", description: "Board ID to create item in" },
              item_name: { type: "string", description: "Name of the new item" },
              column_values: { type: "string", description: "JSON string of column values", default: "{}" },
            },
            required: ["board_id", "item_name"],
          },
        },
        {
          name: "update_item",
          description: "Update an item's column values.",
          parameters: {
            type: "object",
            properties: {
              board_id: { type: "number", description: "Board ID" },
              item_id: { type: "number", description: "Item ID to update" },
              column_values: { type: "string", description: "JSON string of column values to update" },
            },
            required: ["board_id", "item_id", "column_values"],
          },
        },
      ],
    });
  }

  _apiRequest(query, variables = {}) {
    return new Promise((resolve, reject) => {
      const postData = JSON.stringify({ query, variables });

      const options = {
        hostname: "api.monday.com",
        path: "/v2",
        method: "POST",
        headers: {
          Authorization: this.credentials.apiToken,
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
              reject(new Error(json.errors[0]?.message || "GraphQL error"));
            } else if (res.statusCode >= 400) {
              reject(new Error(`HTTP ${res.statusCode}`));
            } else {
              resolve(json.data);
            }
          } catch (e) {
            reject(new Error("Invalid Monday.com response"));
          }
        });
      });

      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Monday.com API timeout"));
      });

      req.write(postData);
      req.end();
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.apiToken) {
        return { success: false, message: "Monday.com API token is required." };
      }
      const result = await this._apiRequest("{ me { name } }");
      return { success: true, message: `Connected! User: ${result.me.name}` };
    } catch (e) {
      return { success: false, message: `Monday.com connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.apiToken) {
      return { error: "Monday.com is not configured. Please add your API token." };
    }

    try {
      switch (toolName) {
        case "list_boards":
          return await this._listBoards();
        case "list_items":
          return await this._listItems(args.board_id, args.limit || 50);
        case "create_item":
          return await this._createItem(args);
        case "update_item":
          return await this._updateItem(args);
        default:
          return { error: `Unknown Monday.com tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Monday.com error: ${e.message}` };
    }
  }

  async _listBoards() {
    const query = `query { boards { id name state type } }`;
    const data = await this._apiRequest(query);
    const boards = data.boards?.map((b) => ({ id: b.id, name: b.name, state: b.state, type: b.type })) || [];
    return { success: true, boards, total: boards.length };
  }

  async _listItems(boardId, limit) {
    const query = `query($boardId: [ID!], $limit: Int) { boards(ids: $boardId) { items_page(limit: $limit) { items { id name state column_values { id value text } } } } } }`;
    const data = await this._apiRequest(query, { boardId: [boardId.toString()], limit });
    const items =
      data.boards?.[0]?.items_page?.items?.map((i) => ({
        id: i.id,
        name: i.name,
        state: i.state,
      })) || [];
    return { success: true, items, total: items.length };
  }

  async _createItem(args) {
    let columnValues = args.column_values || "{}";
    if (typeof columnValues === "string") {
      try {
        columnValues = JSON.parse(columnValues);
      } catch (e) {
        columnValues = {};
      }
    }

    const query = `mutation($boardId: ID!, $itemName: String!, $columnValues: JSON) { create_item(board_id: $boardId, item_name: $itemName, column_values: $columnValues) { id name } }`;
    const data = await this._apiRequest(query, {
      boardId: args.board_id.toString(),
      itemName: args.item_name,
      columnValues: JSON.stringify(columnValues),
    });
    return { success: true, item_id: data.create_item.id, message: `Item "${args.item_name}" created.` };
  }

  async _updateItem(args) {
    let columnValues = args.column_values;
    if (typeof columnValues === "string") {
      try {
        columnValues = JSON.parse(columnValues);
      } catch (e) {
        columnValues = {};
      }
    }

    const query = `mutation($boardId: ID!, $itemId: ID!, $columnValues: JSON!) { change_multiple_column_values(board_id: $boardId, item_id: $itemId, column_values: $columnValues) { id } }`;
    await this._apiRequest(query, {
      boardId: args.board_id.toString(),
      itemId: args.item_id.toString(),
      columnValues: JSON.stringify(columnValues),
    });
    return { success: true, message: `Item ${args.item_id} updated.` };
  }
}

module.exports = MondayConnector;
