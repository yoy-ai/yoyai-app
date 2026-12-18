// ============================================
// YOYAI Zendesk Connector
// Auth: Basic auth (email/apiToken)
// Tools: list_tickets, create_ticket, get_ticket, search_tickets, add_comment
// ============================================

const BaseConnector = require("../base-connector");

class ZendeskConnector extends BaseConnector {
  constructor() {
    super("zendesk", {
      name: "Zendesk",
      category: "ecommerce",
      authType: "token",
      description: "Manage support tickets, search tickets, and add comments in Zendesk.",
      requiredFields: [
        {
          key: "email",
          label: "Email",
          type: "email",
          placeholder: "admin@company.com",
          help: "Your Zendesk email address",
        },
        {
          key: "apiToken",
          label: "API Token",
          type: "password",
          placeholder: "xxx...",
          help: "Zendesk Admin → Apps and integrations → APIs → Zendesk API → Token",
        },
        {
          key: "subdomain",
          label: "Subdomain",
          type: "text",
          placeholder: "company",
          help: "Your Zendesk subdomain (e.g., company.zendesk.com)",
        },
      ],
      tools: [
        {
          name: "list_tickets",
          description: "List recent support tickets. Returns ID, subject, status, requester.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of tickets to return (max 100)", default: 10 },
            },
            required: [],
          },
        },
        {
          name: "get_ticket",
          description: "Get details of a specific ticket by ID.",
          parameters: {
            type: "object",
            properties: {
              ticket_id: { type: "number", description: "Ticket ID to retrieve" },
            },
            required: ["ticket_id"],
          },
        },
        {
          name: "create_ticket",
          description: "Create a new support ticket.",
          parameters: {
            type: "object",
            properties: {
              subject: { type: "string", description: "Ticket subject" },
              description: { type: "string", description: "Ticket description" },
              requester_name: { type: "string", description: "Name of the requester" },
              priority: { type: "string", description: "Priority: urgent, high, normal, low", default: "normal" },
            },
            required: ["subject", "description", "requester_name"],
          },
        },
        {
          name: "search_tickets",
          description: "Search tickets using Zendesk query syntax.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string", description: 'Search query (e.g., "status:open type:ticket")' },
            },
            required: ["query"],
          },
        },
        {
          name: "add_comment",
          description: "Add a comment to an existing ticket.",
          parameters: {
            type: "object",
            properties: {
              ticket_id: { type: "number", description: "Ticket ID to comment on" },
              body: { type: "string", description: "Comment body" },
              public: { type: "boolean", description: "Make comment public to requester", default: true },
            },
            required: ["ticket_id", "body"],
          },
        },
      ],
    });
  }

  _apiRequest(method, endpoint, data = null) {
    const subdomain = this.credentials.subdomain;
    const auth = Buffer.from(`${this.credentials.email}/token:${this.credentials.apiToken}`).toString("base64");
    const postData = data ? JSON.stringify(data) : "";
    const options = {
      hostname: `${subdomain}.zendesk.com`,
      path: `/api/v2/${endpoint}`,
      method: method,
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
    };
    if (method === "GET" && postData) {
      options.path += "?" + postData;
    }
    return this._requestJson(options, {
      payload: postData,
      invalidMsg: "Invalid Zendesk response",
      timeoutMsg: "Zendesk API timeout",
      errorOf: BaseConnector.errorOfEnvelope("error.message", "message"),
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.email || !this.credentials?.apiToken || !this.credentials?.subdomain) {
        return { success: false, message: "Email, API token, and subdomain are required." };
      }
      const result = await this._apiRequest("GET", "users/me.json");
      return { success: true, message: `Connected! User: ${result.user.name}` };
    } catch (e) {
      return { success: false, message: `Zendesk connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.email || !this.credentials?.apiToken || !this.credentials?.subdomain) {
      return { error: "Zendesk is not configured. Please add your credentials." };
    }

    try {
      switch (toolName) {
        case "list_tickets":
          return await this._listTickets(args.limit || 10);
        case "get_ticket":
          return await this._getTicket(args.ticket_id);
        case "create_ticket":
          return await this._createTicket(args);
        case "search_tickets":
          return await this._searchTickets(args.query);
        case "add_comment":
          return await this._addComment(args);
        default:
          return { error: `Unknown Zendesk tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Zendesk error: ${e.message}` };
    }
  }

  async _listTickets(limit) {
    const data = await this._apiRequest("GET", `tickets.json?limit=${Math.min(limit, 100)}`);
    const tickets = data.tickets.map((t) => ({
      id: t.id,
      subject: t.subject,
      status: t.status,
      requester_id: t.requester_id,
      created_at: new Date(t.created_at).toLocaleDateString(),
    }));
    return { success: true, tickets, total: data.tickets.length };
  }

  async _getTicket(ticketId) {
    const data = await this._apiRequest("GET", `tickets/${ticketId}.json`);
    const t = data.ticket;
    return {
      success: true,
      ticket: {
        id: t.id,
        subject: t.subject,
        status: t.status,
        description: t.description,
        priority: t.priority,
        created_at: t.created_at,
      },
    };
  }

  async _createTicket(args) {
    const ticket = {
      ticket: {
        subject: args.subject,
        comment: { body: args.description },
        requester: { name: args.requester_name },
        priority: args.priority || "normal",
      },
    };
    const data = await this._apiRequest("POST", "tickets.json", ticket);
    return { success: true, ticket_id: data.ticket.id, message: `Ticket #${data.ticket.id} created.` };
  }

  async _searchTickets(query) {
    const encodedQuery = encodeURIComponent(query);
    const data = await this._apiRequest("GET", `search.json?query=${encodedQuery}`);
    const tickets = data.results.map((t) => ({
      id: t.id,
      subject: t.subject,
      status: t.status,
      type: t.type,
    }));
    return { success: true, tickets, total: data.results.length };
  }

  async _addComment(args) {
    const data = {
      ticket: {
        comment: { body: args.body, public: args.public !== false },
        status: "pending",
      },
    };
    await this._apiRequest("PUT", `tickets/${args.ticket_id}.json`, data);
    return { success: true, message: `Comment added to ticket #${args.ticket_id}` };
  }
}

module.exports = ZendeskConnector;
