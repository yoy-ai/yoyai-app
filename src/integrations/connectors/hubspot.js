// ============================================
// YOYAI HubSpot Connector
// Auth: Private App Access Token
// Tools: list_contacts, list_deals, create_contact, create_deal, search_contacts
// ============================================

const BaseConnector = require("../base-connector");

class HubSpotConnector extends BaseConnector {
  constructor() {
    super("hubspot", {
      name: "HubSpot",
      category: "ecommerce",
      authType: "apikey",
      description: "Manage CRM contacts, deals, and sales pipeline in HubSpot.",
      requiredFields: [
        {
          key: "accessToken",
          label: "Private App Access Token",
          type: "password",
          placeholder: "pat-na1-xxx",
          help: "HubSpot Settings → Integrations → Private Apps → Select app → Access token",
        },
      ],
      tools: [
        {
          name: "list_contacts",
          description: "List recent HubSpot contacts with name, email, and properties.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of contacts to return (max 100)", default: 10 },
            },
            required: [],
          },
        },
        {
          name: "list_deals",
          description: "List HubSpot deals with stage, amount, and close date.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of deals to return (max 100)", default: 10 },
              stage: {
                type: "string",
                description: "Filter by deal stage (e.g., appointmentscheduled, qualifiedtobuy, closedwon)",
              },
            },
            required: [],
          },
        },
        {
          name: "create_contact",
          description: "Create a new contact in HubSpot.",
          parameters: {
            type: "object",
            properties: {
              email: { type: "string", description: "Contact email" },
              firstname: { type: "string", description: "First name" },
              lastname: { type: "string", description: "Last name" },
              phone: { type: "string", description: "Phone number" },
            },
            required: ["email"],
          },
        },
        {
          name: "create_deal",
          description: "Create a new deal in HubSpot.",
          parameters: {
            type: "object",
            properties: {
              dealname: { type: "string", description: "Deal name" },
              amount: { type: "number", description: "Deal amount" },
              dealstage: {
                type: "string",
                description: "Deal stage (default: appointmentscheduled)",
                default: "appointmentscheduled",
              },
              closedate: { type: "string", description: "Expected close date (YYYY-MM-DD)" },
            },
            required: ["dealname"],
          },
        },
        {
          name: "search_contacts",
          description: "Search contacts by name or email query.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string", description: "Search query (name or email)" },
              limit: { type: "number", description: "Number of results (max 20)", default: 10 },
            },
            required: ["query"],
          },
        },
      ],
    });
  }

  _apiRequest(method, endpoint, data = null) {
    const options = {
      hostname: "api.hubapi.com",
      path: `/crm/v3/${endpoint}`,
      method,
      headers: {
        Authorization: `Bearer ${this.credentials.accessToken}`,
        "Content-Type": "application/json",
      },
    };
    return this._requestJson(options, {
      payload: data ? JSON.stringify(data) : "",
      invalidMsg: "Invalid HubSpot API response",
      timeoutMsg: "HubSpot API timeout",
      errorOf: BaseConnector.errorOfEnvelope("message", "error.message"),
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.accessToken) {
        return { success: false, message: "HubSpot access token is required." };
      }
      const result = await this._apiRequest("GET", "objects/contacts?limit=1");
      return { success: true, message: `Connected! Found ${result.total} contacts.` };
    } catch (e) {
      return { success: false, message: `HubSpot connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.accessToken) {
      return { error: "HubSpot is not configured. Please add your access token." };
    }

    try {
      switch (toolName) {
        case "list_contacts":
          return await this._listContacts(args);
        case "list_deals":
          return await this._listDeals(args);
        case "create_contact":
          return await this._createContact(args);
        case "create_deal":
          return await this._createDeal(args);
        case "search_contacts":
          return await this._searchContacts(args);
        default:
          return { error: `Unknown HubSpot tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `HubSpot error: ${e.message}` };
    }
  }

  async _listContacts(args) {
    const limit = Math.min(args.limit || 10, 100);
    const result = await this._apiRequest(
      "GET",
      `objects/contacts?limit=${limit}&properties=firstname,lastname,email,phone,company`,
    );
    const contacts = (result.results || []).map((c) => ({
      id: c.id,
      firstName: c.properties.firstname,
      lastName: c.properties.lastname,
      email: c.properties.email,
      phone: c.properties.phone,
      company: c.properties.company,
      created: c.createdAt?.split("T")[0],
    }));
    return { success: true, contacts, total: contacts.length };
  }

  async _listDeals(args) {
    const limit = Math.min(args.limit || 10, 100);
    let url = `objects/deals?limit=${limit}&properties=dealname,amount,dealstage,closedate,pipeline`;
    if (args.stage) url += `&dealstage=${args.stage}`;
    const result = await this._apiRequest("GET", url);
    const deals = (result.results || []).map((d) => ({
      id: d.id,
      name: d.properties.dealname,
      amount: d.properties.amount ? `$${d.properties.amount}` : null,
      stage: d.properties.dealstage,
      closeDate: d.properties.closedate,
      pipeline: d.properties.pipeline,
      created: d.createdAt?.split("T")[0],
    }));
    return { success: true, deals, total: deals.length };
  }

  async _createContact(args) {
    const data = {
      properties: {
        email: args.email,
        firstname: args.firstname || "",
        lastname: args.lastname || "",
        phone: args.phone || "",
      },
    };
    const result = await this._apiRequest("POST", "objects/contacts", data);
    return {
      success: true,
      contact: { id: result.id, email: result.properties.email },
      message: `Contact "${args.email}" created.`,
    };
  }

  async _createDeal(args) {
    const data = {
      properties: {
        dealname: args.dealname,
        amount: args.amount ? args.amount.toString() : "",
        dealstage: args.dealstage || "appointmentscheduled",
        closedate: args.closedate || "",
        pipeline: "default",
      },
    };
    const result = await this._apiRequest("POST", "objects/deals", data);
    return {
      success: true,
      deal: { id: result.id, name: result.properties.dealname },
      message: `Deal "${args.dealname}" created.`,
    };
  }

  async _searchContacts(args) {
    const limit = Math.min(args.limit || 10, 20);
    const data = {
      filterGroups: [
        {
          filters: [
            {
              propertyName: "email",
              operator: "CONTAINS_TOKEN",
              value: args.query,
            },
          ],
        },
      ],
      limit: limit,
    };
    const result = await this._apiRequest("POST", "objects/contacts/search", data);
    const contacts = (result.results || []).map((c) => ({
      id: c.id,
      firstName: c.properties.firstname,
      lastName: c.properties.lastname,
      email: c.properties.email,
      phone: c.properties.phone,
    }));
    return { success: true, contacts, total: contacts.length };
  }
}

module.exports = HubSpotConnector;
