// ============================================
// YOYAI Xero Connector
// Auth: OAuth2 Access Token
// Tools: list_invoices, list_contacts, get_organisation, create_invoice
// ============================================

const BaseConnector = require("../base-connector");

// Local-timezone YYYY-MM-DD (avoid UTC off-by-one-day in +11/+12h zones)
const _localDate = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

class XeroConnector extends BaseConnector {
  constructor() {
    super("xero", {
      name: "Xero",
      category: "finance",
      authType: "apikey",
      description: "Manage invoices, contacts, and organisation data in Xero accounting.",
      requiredFields: [
        {
          key: "accessToken",
          label: "Access Token",
          type: "password",
          placeholder: "OAuth2 access token",
          help: "Xero Developer Portal → My Apps → Secrets → Generate token",
        },
      ],
      tools: [
        {
          name: "list_invoices",
          description: "List recent Xero invoices with status, amount, and contact info.",
          parameters: {
            type: "object",
            properties: {
              status: {
                type: "string",
                description: "Filter by status: DRAFT, SUBMITTED, AUTHORISED, PAID, VOIDED",
                default: "AUTHORISED",
              },
              limit: { type: "number", description: "Number of invoices to return (max 100)", default: 10 },
            },
            required: [],
          },
        },
        {
          name: "list_contacts",
          description: "List Xero contacts with names, emails, and IDs.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of contacts to return (max 100)", default: 10 },
            },
            required: [],
          },
        },
        {
          name: "get_organisation",
          description: "Get Xero organisation details including name, ID, and settings.",
          parameters: {
            type: "object",
            properties: {},
            required: [],
          },
        },
        {
          name: "create_invoice",
          description: "Create a new invoice in Xero.",
          parameters: {
            type: "object",
            properties: {
              contact_name: { type: "string", description: "Contact name or create new" },
              line_description: { type: "string", description: "Line item description" },
              amount: { type: "number", description: "Invoice amount" },
              invoice_number: { type: "string", description: "Optional invoice number" },
              reference: { type: "string", description: "Invoice reference" },
            },
            required: ["contact_name", "line_description", "amount"],
          },
        },
      ],
    });
  }

  _apiRequest(method, endpoint, data = null) {
    const options = {
      hostname: "api.xero.com",
      path: `/api.xro/2.0/${endpoint}`,
      method: method,
      headers: {
        Authorization: `Bearer ${this.credentials.accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
    };

    return this._requestJson(options, {
      payload: data ? JSON.stringify(data) : "",
      invalidMsg: "Invalid Xero API response",
      timeoutMsg: "Xero API timeout",
      errorOf: BaseConnector.errorOfEnvelope("Err.message", "Message", "error"),
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.accessToken) {
        return { success: false, message: "Xero access token is required." };
      }
      const result = await this._apiRequest("GET", "Organisation");
      const org = result.Organisations?.[0];
      if (org) {
        return { success: true, message: `Connected to ${org.Name}!` };
      }
      return { success: false, message: "Could not retrieve organisation info." };
    } catch (e) {
      return { success: false, message: `Xero connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.accessToken) {
      return { error: "Xero is not configured. Please add your access token." };
    }

    try {
      switch (toolName) {
        case "list_invoices":
          return await this._listInvoices(args);
        case "list_contacts":
          return await this._listContacts(args);
        case "get_organisation":
          return await this._getOrganisation();
        case "create_invoice":
          return await this._createInvoice(args);
        default:
          return { error: `Unknown Xero tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Xero error: ${e.message}` };
    }
  }

  async _listInvoices(args) {
    const status = args.status || "AUTHORISED";
    const limit = Math.min(args.limit || 10, 100);
    const result = await this._apiRequest("GET", `Invoices?Statuses=${status}&order=Date DESC&page=1`);
    const invoices = (result.Invoices || []).slice(0, limit).map((inv) => ({
      id: inv.InvoiceID,
      number: inv.InvoiceNumber,
      contact: inv.Contact?.Name,
      date: inv.Date,
      due: inv.DueDate,
      status: inv.Status,
      total: `${inv.CurrencyCode || "AUD"} ${inv.Total}`,
      reference: inv.Reference,
    }));
    return { success: true, invoices, total: invoices.length };
  }

  async _listContacts(args) {
    const limit = Math.min(args.limit || 10, 100);
    const result = await this._apiRequest("GET", `Contacts?order=Name ASC&page=1`);
    const contacts = (result.Contacts || []).slice(0, limit).map((c) => ({
      id: c.ContactID,
      name: c.Name,
      email: c.EmailAddress,
      phone: c.Phones?.[0]?.PhoneNumber,
      isSupplier: c.IsSupplier,
      isCustomer: c.IsCustomer,
    }));
    return { success: true, contacts, total: contacts.length };
  }

  async _getOrganisation() {
    const result = await this._apiRequest("GET", "Organisation");
    const org = result.Organisations?.[0];
    if (!org) return { error: "No organisation found" };
    return {
      success: true,
      organisation: {
        id: org.OrganisationID,
        name: org.Name,
        version: org.Version,
        edition: org.Edition,
        baseCurrency: org.BaseCurrency,
        countryCode: org.CountryCode,
        fiscalYearStart: org.FiscalYearStartMonth,
        createdDate: org.CreatedDateUTC,
      },
    };
  }

  async _createInvoice(args) {
    const invoice = {
      Type: "ACCREC",
      Contact: { Name: args.contact_name },
      LineItems: [
        {
          Description: args.line_description,
          Quantity: 1,
          UnitAmount: args.amount,
          AccountCode: "200", // Sales
        },
      ],
      Date: _localDate(),
      DueDate: _localDate(new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)),
      Status: "DRAFT",
    };
    if (args.invoice_number) invoice.InvoiceNumber = args.invoice_number;
    if (args.reference) invoice.Reference = args.reference;

    const result = await this._apiRequest("POST", "Invoices", { Invoices: [invoice] });
    const created = result.Invoices?.[0];
    if (created && !created.HasErrors) {
      return {
        success: true,
        invoice: { id: created.InvoiceID, number: created.InvoiceNumber, status: created.Status },
        message: `Invoice ${created.InvoiceNumber} created.`,
      };
    }
    const err = created?.ValidationErrors?.[0]?.Message || "Failed to create invoice";
    return { error: err };
  }
}

module.exports = XeroConnector;
