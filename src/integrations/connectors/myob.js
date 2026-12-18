// ============================================
// YOYAI MYOB Connector
// Auth: Access Token + Company File URI
// Tools: list_invoices, list_contacts, list_accounts, get_company
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class MyobConnector extends BaseConnector {
  constructor() {
    super("myob", {
      name: "MYOB",
      category: "finance",
      authType: "oauth2",
      description: "Manage invoices, contacts, accounts via MYOB AccountRight API.",
      requiredFields: [
        {
          key: "accessToken",
          label: "Access Token",
          type: "password",
          placeholder: "eyJ0eXAi...",
          help: "MYOB OAuth2 access token",
        },
        {
          key: "companyFileUri",
          label: "Company File URI",
          type: "text",
          placeholder: "https://api.myob.com/accountright/...",
          help: "URI of the company file (found in GET /accountright)",
        },
      ],
      tools: [
        {
          name: "list_invoices",
          description: "List invoices from MYOB.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of invoices to return", default: 20 },
            },
            required: [],
          },
        },
        {
          name: "list_contacts",
          description: "List contacts/customers from MYOB.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of contacts to return", default: 20 },
            },
            required: [],
          },
        },
        {
          name: "list_accounts",
          description: "List chart of accounts from MYOB.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of accounts to return", default: 50 },
            },
            required: [],
          },
        },
        {
          name: "get_company",
          description: "Get company file information.",
          parameters: {
            type: "object",
            properties: {},
            required: [],
          },
        },
      ],
    });
  }

  // MYOB API helper
  _apiRequest(method, endpoint, data = null) {
    const postData = data ? JSON.stringify(data) : "";

    const options = {
      hostname: "api.myob.com",
      path: `/accountright/${endpoint}`,
      method: method,
      headers: {
        Authorization: `Bearer ${this.credentials.accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "x-myobapi-key": this.credentials.accessToken,
        "x-myobapi-version": "v2",
      },
    };

    return this._requestJson(options, {
      payload: postData,
      invalidMsg: "Invalid MYOB API response",
      timeoutMsg: "MYOB API timeout",
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.accessToken || !this.credentials?.companyFileUri) {
        return { success: false, message: "Access token and company file URI are required." };
      }
      // Extract company file ID from URI
      const companyFileId = this.credentials.companyFileUri.split("/").pop();
      const company = await this._apiRequest("GET", `${companyFileId}`);
      return { success: true, message: `Connected! Company: ${company.Name || company.name || "Connected"}` };
    } catch (e) {
      return { success: false, message: `MYOB connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.accessToken || !this.credentials?.companyFileUri) {
      return { error: "MYOB is not configured. Please add access token and company file URI." };
    }

    try {
      const companyFileId = this.credentials.companyFileUri.split("/").pop();
      switch (toolName) {
        case "list_invoices":
          return await this._listInvoices(companyFileId, args.limit || 20);
        case "list_contacts":
          return await this._listContacts(companyFileId, args.limit || 20);
        case "list_accounts":
          return await this._listAccounts(companyFileId, args.limit || 50);
        case "get_company":
          return await this._getCompany(companyFileId);
        default:
          return { error: `Unknown MYOB tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `MYOB error: ${e.message}` };
    }
  }

  async _listInvoices(companyFileId, limit) {
    const data = await this._apiRequest("GET", `${companyFileId}/Invoice/Service?$top=${limit}`);
    const invoices = (data.Items || []).map((i) => ({
      id: i.ID,
      number: i.Number,
      type: i.Type,
      date: i.Date,
      customer: i.Customer?.Name,
      total: i.TotalAmount,
      status: i.Status,
    }));
    return { success: true, invoices, total: invoices.length };
  }

  async _listContacts(companyFileId, limit) {
    const data = await this._apiRequest("GET", `${companyFileId}/Contact/Employee?$top=${limit}`);
    const contacts = (data.Items || []).map((c) => ({
      id: c.ID,
      name: c.Name,
      type: c.Type,
      email: c.EmailAddress,
      phone: c.Phone1,
    }));
    return { success: true, contacts, total: contacts.length };
  }

  async _listAccounts(companyFileId, limit) {
    const data = await this._apiRequest("GET", `${companyFileId}/Account?$top=${limit}`);
    const accounts = (data.Items || []).map((a) => ({
      id: a.ID,
      name: a.Name,
      number: a.AccountNumber,
      type: a.AccountType,
      isActive: a.IsActive,
    }));
    return { success: true, accounts, total: accounts.length };
  }

  async _getCompany(companyFileId) {
    const company = await this._apiRequest("GET", `${companyFileId}`);
    return {
      success: true,
      company: {
        id: company.ID,
        name: company.Name,
        libraryId: company.LibraryPath,
        fileVersion: company.FileVersion,
      },
    };
  }
}

module.exports = MyobConnector;
