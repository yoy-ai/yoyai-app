// ============================================
// YOYAI Google Sheets Connector
// Auth: API Key (read-only)
// Tools: read_sheet, list_sheets, get_values
// ============================================

const BaseConnector = require("../base-connector");

class GoogleSheetsConnector extends BaseConnector {
  constructor() {
    super("google-sheets", {
      name: "Google Sheets",
      category: "business",
      authType: "apikey",
      description: "Read data from Google Sheets using API key (read-only).",
      requiredFields: [
        {
          key: "apiKey",
          label: "API Key",
          type: "password",
          placeholder: "AIza...",
          help: "Google Cloud Console → APIs & Services → Credentials → API Key with Sheets API enabled",
        },
        {
          key: "spreadsheetId",
          label: "Spreadsheet ID",
          type: "text",
          placeholder: "1BxiMVs0XRA5nFMd...",
          help: "From the spreadsheet URL: docs.google.com/spreadsheets/d/{THIS_PART}/edit",
        },
      ],
      tools: [
        {
          name: "read_sheet",
          description: "Read all data from a specific sheet/tab.",
          parameters: {
            type: "object",
            properties: {
              sheetName: { type: "string", description: "Name of the sheet/tab to read (e.g., Sheet1)" },
            },
            required: ["sheetName"],
          },
        },
        {
          name: "list_sheets",
          description: "List all sheets/tabs in the spreadsheet.",
          parameters: {
            type: "object",
            properties: {},
            required: [],
          },
        },
        {
          name: "get_values",
          description: "Get a specific range of cells (A1 notation).",
          parameters: {
            type: "object",
            properties: {
              range: { type: "string", description: "Cell range in A1 notation (e.g., Sheet1!A1:B10)" },
            },
            required: ["range"],
          },
        },
      ],
    });
  }

  // Google Sheets API helper
  _apiRequest(method, endpoint, data = null) {
    return this._requestJson(
      {
        hostname: "sheets.googleapis.com",
        path: `/v4/${endpoint}`,
        method,
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
      },
      {
        payload: data ? JSON.stringify(data) : "",
        errorOf: BaseConnector.errorOfEnvelope("error.message"),
        invalidMsg: "Invalid Google Sheets API response",
        timeoutMsg: "Google Sheets API timeout",
      },
    );
  }

  async testConnection() {
    try {
      if (!this.credentials?.apiKey || !this.credentials?.spreadsheetId) {
        return { success: false, message: "API key and spreadsheet ID are required." };
      }
      const data = await this._apiRequest(
        "GET",
        `spreadsheets/${this.credentials.spreadsheetId}?key=${this.credentials.apiKey}`,
      );
      return {
        success: true,
        message: `Connected! Spreadsheet: "${data.properties?.title || "Untitled"}" (${data.sheets?.length || 0} sheets)`,
      };
    } catch (e) {
      return { success: false, message: `Google Sheets connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.apiKey || !this.credentials?.spreadsheetId) {
      return { error: "Google Sheets is not configured. Please add API key and spreadsheet ID." };
    }

    try {
      switch (toolName) {
        case "read_sheet":
          return await this._readSheet(args.sheetName);
        case "list_sheets":
          return await this._listSheets();
        case "get_values":
          return await this._getValues(args.range);
        default:
          return { error: `Unknown Google Sheets tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Google Sheets error: ${e.message}` };
    }
  }

  async _readSheet(sheetName) {
    const range = encodeURIComponent(`${sheetName}!A1:Z1000`);
    const data = await this._apiRequest(
      "GET",
      `spreadsheets/${this.credentials.spreadsheetId}/values/${range}?key=${this.credentials.apiKey}`,
    );

    const rows = data.values || [];
    if (rows.length === 0) {
      return { success: true, data: [], message: "Sheet is empty" };
    }

    const headers = rows[0];
    const rowsData = rows.slice(1).map((row) => {
      const obj = {};
      headers.forEach((h, i) => {
        obj[h] = row[i] || "";
      });
      return obj;
    });

    return { success: true, data: rowsData, headers, totalRows: rowsData.length };
  }

  async _listSheets() {
    const data = await this._apiRequest(
      "GET",
      `spreadsheets/${this.credentials.spreadsheetId}?key=${this.credentials.apiKey}`,
    );
    const sheets = (data.sheets || []).map((s) => ({
      title: s.properties?.title,
      index: s.properties?.index,
      rowCount: s.properties?.gridProperties?.rowCount,
      columnCount: s.properties?.gridProperties?.columnCount,
    }));
    return { success: true, sheets, total: sheets.length };
  }

  async _getValues(range) {
    const data = await this._apiRequest(
      "GET",
      `spreadsheets/${this.credentials.spreadsheetId}/values/${range}?key=${this.credentials.apiKey}`,
    );
    const values = data.values || [];
    return { success: true, values, totalRows: values.length };
  }
}

module.exports = GoogleSheetsConnector;
