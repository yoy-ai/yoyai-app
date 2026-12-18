// ============================================
// YOYAI Salesforce Connector
// Auth: Access Token + Instance URL
// Tools: list_accounts, list_opportunities, create_lead, search_records, get_account
// ============================================

const BaseConnector = require("../base-connector");

class SalesforceConnector extends BaseConnector {
  constructor() {
    super("salesforce", {
      name: "Salesforce",
      category: "ecommerce",
      authType: "oauth2",
      description: "Manage accounts, opportunities, leads, and search records in Salesforce CRM.",
      requiredFields: [
        {
          key: "accessToken",
          label: "Access Token",
          type: "password",
          placeholder: "OAuth access token",
          help: "Salesforce → Setup → App Manager → Connected App → OAuth Settings",
        },
        {
          key: "instanceUrl",
          label: "Instance URL",
          type: "text",
          placeholder: "https://yourorg.my.salesforce.com",
          help: "Your Salesforce instance URL (e.g., https://yourorg.my.salesforce.com)",
        },
      ],
      tools: [
        {
          name: "list_accounts",
          description: "List Salesforce accounts. Returns name, industry, phone, and ID.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of accounts to return (max 100)", default: 10 },
            },
            required: [],
          },
        },
        {
          name: "list_opportunities",
          description: "List sales opportunities. Shows name, amount, stage, and close date.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of opportunities to return (max 100)", default: 10 },
            },
            required: [],
          },
        },
        {
          name: "create_lead",
          description: "Create a new lead in Salesforce.",
          parameters: {
            type: "object",
            properties: {
              firstName: { type: "string", description: "Lead first name" },
              lastName: { type: "string", description: "Lead last name" },
              company: { type: "string", description: "Company name" },
              email: { type: "string", description: "Email address" },
              phone: { type: "string", description: "Phone number" },
            },
            required: ["lastName", "company"],
          },
        },
        {
          name: "search_records",
          description: "Search for records using SOSL or SOQL.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string", description: "SOSL or SOQL query string" },
            },
            required: ["query"],
          },
        },
        {
          name: "get_account",
          description: "Get details of a specific account by ID.",
          parameters: {
            type: "object",
            properties: {
              accountId: { type: "string", description: "Salesforce Account ID (001...)" },
            },
            required: ["accountId"],
          },
        },
      ],
    });
  }

  _apiRequest(method, endpoint, data = null) {
    const instanceUrl = this.credentials?.instanceUrl?.replace(/\/$/, "");
    if (!instanceUrl) {
      return Promise.reject(new Error("Instance URL is required"));
    }
    const urlObj = new URL(`${instanceUrl}/services/data/v59.0/${endpoint}`);
    const options = {
      hostname: urlObj.hostname,
      path: urlObj.pathname + urlObj.search,
      method,
      headers: {
        Authorization: `Bearer ${this.credentials.accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
    };
    return this._requestJson(options, {
      payload: data ? JSON.stringify(data) : "",
      invalidMsg: "Invalid API response",
      timeoutMsg: "API timeout",
      errorOf: BaseConnector.errorOfEnvelope("message", "error.message"),
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.accessToken) {
        return { success: false, message: "Access token is required." };
      }
      if (!this.credentials?.instanceUrl) {
        return { success: false, message: "Instance URL is required." };
      }
      const result = await this._apiRequest("GET", "sobjects");
      return { success: true, message: `Connected! Found ${result.sobjects?.length || 0} object types.` };
    } catch (e) {
      return { success: false, message: `Salesforce connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.accessToken || !this.credentials?.instanceUrl) {
      return { error: "Salesforce is not configured. Please add your access token and instance URL." };
    }

    try {
      switch (toolName) {
        case "list_accounts":
          return await this._listAccounts(args.limit || 10);
        case "list_opportunities":
          return await this._listOpportunities(args.limit || 10);
        case "create_lead":
          return await this._createLead(args);
        case "search_records":
          return await this._searchRecords(args.query);
        case "get_account":
          return await this._getAccount(args.accountId);
        default:
          return { error: `Unknown Salesforce tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Salesforce error: ${e.message}` };
    }
  }

  async _listAccounts(limit) {
    const query = `SELECT Id, Name, Industry, Phone, BillingCity FROM Account ORDER BY CreatedDate DESC LIMIT ${Math.min(limit, 100)}`;
    const result = await this._apiRequest("GET", `query?q=${encodeURIComponent(query)}`);
    const accounts = (result.records || []).map((a) => ({
      id: a.Id,
      name: a.Name,
      industry: a.Industry,
      phone: a.Phone,
      city: a.BillingCity,
    }));
    return { success: true, accounts, total: result.totalSize || accounts.length };
  }

  async _listOpportunities(limit) {
    const query = `SELECT Id, Name, Amount, StageName, CloseDate FROM Opportunity ORDER BY CreatedDate DESC LIMIT ${Math.min(limit, 100)}`;
    const result = await this._apiRequest("GET", `query?q=${encodeURIComponent(query)}`);
    const opportunities = (result.records || []).map((o) => ({
      id: o.Id,
      name: o.Name,
      amount: o.Amount ? `$${o.Amount}` : null,
      stage: o.StageName,
      closeDate: o.CloseDate,
    }));
    return { success: true, opportunities, total: result.totalSize || opportunities.length };
  }

  async _createLead(args) {
    const data = {
      LastName: args.lastName,
      Company: args.company,
    };
    if (args.firstName) data.FirstName = args.firstName;
    if (args.email) data.Email = args.email;
    if (args.phone) data.Phone = args.phone;

    const result = await this._apiRequest("POST", "sobjects/Lead", data);
    return { success: true, leadId: result.id, message: `Lead "${args.lastName}" created.` };
  }

  async _searchRecords(searchQuery) {
    const result = await this._apiRequest("GET", `search?q=${encodeURIComponent(searchQuery)}`);
    return { success: true, records: result.records || [], total: result.totalSize || 0 };
  }

  async _getAccount(accountId) {
    const result = await this._apiRequest("GET", `sobjects/Account/${accountId}`);
    return {
      success: true,
      account: {
        id: result.Id,
        name: result.Name,
        industry: result.Industry,
        phone: result.Phone,
        billingCity: result.BillingCity,
        website: result.Website,
      },
    };
  }
}

module.exports = SalesforceConnector;
