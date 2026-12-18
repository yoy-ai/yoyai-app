// ============================================
// YOYAI Trello Connector
// Auth: API Key + Token (query params)
// Tools: list_boards, list_cards, create_card, move_card, add_comment
// ============================================

const BaseConnector = require("../base-connector");

class TrelloConnector extends BaseConnector {
  constructor() {
    super("trello", {
      name: "Trello",
      category: "business",
      authType: "apikey",
      description: "Manage boards, cards, and collaborate with your Trello workspace.",
      requiredFields: [
        {
          key: "apiKey",
          label: "API Key",
          type: "text",
          placeholder: "Your Trello API key",
          help: "Get from https://trello.com/app-key",
        },
        {
          key: "token",
          label: "Token",
          type: "password",
          placeholder: "Your Trello token",
          help: "Generate at the same API key page",
        },
      ],
      tools: [
        {
          name: "list_boards",
          description: "List all boards the user has access to.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_cards",
          description: "List cards on a specific board or list.",
          parameters: {
            type: "object",
            properties: {
              board_id: { type: "string", description: "Trello board ID" },
              list_id: { type: "string", description: "Trello list ID (optional)" },
            },
            required: ["board_id"],
          },
        },
        {
          name: "create_card",
          description: "Create a new card on a Trello list.",
          parameters: {
            type: "object",
            properties: {
              list_id: { type: "string", description: "Trello list ID" },
              name: { type: "string", description: "Card title" },
              description: { type: "string", description: "Card description (optional)" },
            },
            required: ["list_id", "name"],
          },
        },
        {
          name: "move_card",
          description: "Move a card to a different list.",
          parameters: {
            type: "object",
            properties: {
              card_id: { type: "string", description: "Card ID" },
              list_id: { type: "string", description: "Target list ID" },
            },
            required: ["card_id", "list_id"],
          },
        },
        {
          name: "add_comment",
          description: "Add a comment to a card.",
          parameters: {
            type: "object",
            properties: {
              card_id: { type: "string", description: "Card ID" },
              text: { type: "string", description: "Comment text" },
            },
            required: ["card_id", "text"],
          },
        },
      ],
    });
  }

  _apiRequest(method, endpoint, data = null) {
    const queryParams = new URLSearchParams({
      key: this.credentials.apiKey,
      token: this.credentials.token,
      ...(data || {}),
    });

    const options = {
      hostname: "api.trello.com",
      path: `/1/${endpoint}?${queryParams}`,
      method: method,
      headers: {
        Accept: "application/json",
      },
    };

    return this._requestJson(options, {
      errorOf: BaseConnector.errorOfEnvelope("error"),
      invalidMsg: "Invalid Trello response",
      timeoutMsg: "Trello API timeout",
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.apiKey || !this.credentials?.token) {
        return { success: false, message: "API Key and Token are required." };
      }
      const result = await this._apiRequest("GET", "members/me");
      return { success: true, message: `Connected! User: ${result.fullName}` };
    } catch (e) {
      return { success: false, message: `Trello connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.apiKey || !this.credentials?.token) {
      return { error: "Trello is not configured. Please add your API key and token." };
    }

    try {
      switch (toolName) {
        case "list_boards":
          return await this._listBoards();
        case "list_cards":
          return await this._listCards(args);
        case "create_card":
          return await this._createCard(args);
        case "move_card":
          return await this._moveCard(args);
        case "add_comment":
          return await this._addComment(args);
        default:
          return { error: `Unknown Trello tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Trello error: ${e.message}` };
    }
  }

  async _listBoards() {
    const data = await this._apiRequest("GET", "members/me/boards");
    const boards = data.map((b) => ({ id: b.id, name: b.name, url: b.url }));
    return { success: true, boards, total: boards.length };
  }

  async _listCards(args) {
    const endpoint = args.list_id ? `lists/${args.list_id}/cards` : `boards/${args.board_id}/cards`;
    const data = await this._apiRequest("GET", endpoint);
    const cards = data.map((c) => ({ id: c.id, name: c.name, desc: c.desc?.substring(0, 100), list: c.idList }));
    return { success: true, cards, total: cards.length };
  }

  async _createCard(args) {
    const data = await this._apiRequest("POST", "cards", {
      idList: args.list_id,
      name: args.name,
      desc: args.description || "",
    });
    return {
      success: true,
      card: { id: data.id, name: data.name, url: data.url },
      message: `Card "${args.name}" created.`,
    };
  }

  async _moveCard(args) {
    const data = await this._apiRequest("PUT", `cards/${args.card_id}`, { idList: args.list_id });
    return { success: true, card: { id: data.id, list: data.idList }, message: "Card moved successfully." };
  }

  async _addComment(args) {
    const data = await this._apiRequest("POST", `cards/${args.card_id}/actions/comments`, { text: args.text });
    return { success: true, comment: { id: data.id, text: data.data.text }, message: "Comment added." };
  }
}

module.exports = TrelloConnector;
