// ============================================
// YOYAI QuickBooks Connector
// Auth: Access Token + realmId (Bearer)
// Tools: list_invoices, list_customers, create_invoice, get_company_info, list_accounts
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class QuickBooksConnector extends BaseConnector {
  constructor() {
    super("quickbooks", {
      name: "QuickBooks",
      category: "finance",
      authType: "oauth2",
      description: "Manage invoices, customers, and financial data in QuickBooks Online.",
      requiredFields: [
        {
          key: "accessToken",
          label: "Access Token",
          type: "password",
          placeholder: "OAuth2 access token",
          help: "Get from OAuth2 flow or QuickBooks Developer",
        },
        {
          key: "realmId",
          label: "Company ID (realmId)",
          type: "text",
          placeholder: "Your QuickBooks Company ID",
          help: "Found in QuickBooks URL (e.g., 123456789)",
        },
      ],
      tools: [
        {
          name: "list_invoices",
          description: "List recent invoices in the company.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of invoices to return", default: 10 },
            },
            required: [],
          },
        },
        {
          name: "list_customers",
          description: "List customers in QuickBooks.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of customers to return", default: 10 },
            },
            required: [],
          },
        },
        {
          name: "create_invoice",
          description: "Create a new invoice.",
          parameters: {
            type: "object",
            properties: {
              customer_id: { type: "string", description: "Customer ID" },
              line_description: { type: "string", description: "Line item description" },
              amount: { type: "number", description: "Invoice amount" },
            },
            required: ["customer_id", "line_description", "amount"],
          },
        },
        {
          name: "get_company_info",
          description: "Get company information.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_accounts",
          description: "List chart of accounts.",
          parameters: {
            type: "object",
            properties: {
              account_type: {
                type: "string",
                description: "Filter by account type (Bank, Credit Card, Other Current Asset, etc.)",
              },
            },
            required: [],
          },
        },
      ],
    });
  }

  _apiRequest(method, endpoint, data = null) {
    return new Promise((resolve, reject) => {
      const postData = data ? JSON.stringify(data) : "";

      const options = {
        hostname: "quickbooks.api.intuit.com",
        path: `/v3/company/${this.credentials.realmId}/${endpoint}`,
        method: method,
        headers: {
          Authorization: `Bearer ${this.credentials.accessToken}`,
          Accept: "application/json",
          "Content-Type": "application/json",
        },
      };

      const req = https.request(options, (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => {
          try {
            const json = JSON.parse(body);
            if (json.Fault) {
              const error = json.Fault.Error?.[0] || json.Fault.Error;
              reject(new Error(error?.Message || "QuickBooks API error"));
            } else {
              resolve(json);
            }
          } catch (e) {
            reject(new Error("Invalid QuickBooks response"));
          }
        });
      });

      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("QuickBooks API timeout"));
      });

      if (method !== "GET" && postData) req.write(postData);
      req.end();
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.accessToken || !this.credentials?.realmId) {
        return { success: false, message: "Access Token and Company ID are required." };
      }
      const result = await this._apiRequest("GET", "companyinfo/" + this.credentials.realmId);
      return { success: true, message: `Connected! Company: ${result.CompanyInfo.CompanyName}` };
    } catch (e) {
      return { success: false, message: `QuickBooks connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.accessToken || !this.credentials?.realmId) {
      return { error: "QuickBooks is not configured. Please add your Access Token and Company ID." };
    }

    try {
      switch (toolName) {
        case "list_invoices":
          return await this._listInvoices(args.limit || 10);
        case "list_customers":
          return await this._listCustomers(args.limit || 10);
        case "create_invoice":
          return await this._createInvoice(args);
        case "get_company_info":
          return await this._getCompanyInfo();
        case "list_accounts":
          return await this._listAccounts(args.account_type);
        default:
          return { error: `Unknown QuickBooks tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `QuickBooks error: ${e.message}` };
    }
  }

  async _listInvoices(limit) {
    const result = await this._apiRequest("GET", `query?query=select * from Invoice startpos 0 maxresults ${limit}`);
    const invoices = (result.QueryResponse?.Invoice || []).map((inv) => ({
      id: inv.Id,
      number: inv.DocNumber,
      customer: inv.CustomerRef?.name,
      total: inv.TotalAmt,
      balance: inv.Balance,
      date: inv.TxnDate,
      status: inv.Balance > 0 ? "Pending" : "Paid",
    }));
    return { success: true, invoices, total: invoices.length };
  }

  async _listCustomers(limit) {
    const result = await this._apiRequest("GET", `query?query=select * from Customer startpos 0 maxresults ${limit}`);
    const customers = (result.QueryResponse?.Customer || []).map((c) => ({
      id: c.Id,
      name: c.DisplayName,
      email: c.PrimaryEmailAddr?.Address,
      phone: c.PrimaryPhone?.FreeFormNumber,
    }));
    return { success: true, customers, total: customers.length };
  }

  async _createInvoice(args) {
    const invoice = {
      Line: [
        {
          Amount: args.amount,
          DetailType: "SalesItemLineDetail",
          SalesItemLineDetail: {
            ItemRef: { name: "Services" },
          },
          Description: args.line_description,
        },
      ],
      CustomerRef: { value: args.customer_id },
    };
    const result = await this._apiRequest("POST", "invoice", invoice);
    return {
      success: true,
      invoice: { id: result.Invoice.Id, number: result.Invoice.DocNumber, total: result.Invoice.TotalAmt },
      message: `Invoice ${result.Invoice.DocNumber} created.`,
    };
  }

  async _getCompanyInfo() {
    const result = await this._apiRequest("GET", "companyinfo/" + this.credentials.realmId);
    const info = result.CompanyInfo;
    return {
      success: true,
      company: {
        name: info.CompanyName,
        country: info.Country,
        fiscal_year_start: info.FiscalYearStartMonth,
      },
    };
  }

  async _listAccounts(accountType) {
    let query = "select * from Account";
    if (accountType) query += ` where Type='${accountType}'`;
    const result = await this._apiRequest("GET", `query?query=${query}`);
    const accounts = (result.QueryResponse?.Account || []).map((a) => ({
      id: a.Id,
      name: a.Name,
      type: a.AccountType,
      balance: a.CurrentBalance,
    }));
    return { success: true, accounts, total: accounts.length };
  }
}

module.exports = QuickBooksConnector;
