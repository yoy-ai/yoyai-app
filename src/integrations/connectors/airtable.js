// ============================================
// YOYAI Airtable Connector
// Auth: Personal Access Token
// Tools: list_bases, list_records, create_record, update_record, search_records
// ============================================

const BaseConnector = require("../base-connector");

// Single owner for baseId/tableName (was 4 hand-copies); fresh object per call prevents cross-mutation.
const _airtableTableParams = () => ({
  baseId: { type: "string", description: "Airtable Base ID (app...)" },
  tableName: { type: "string", description: "Table name" },
});

// Shared success envelope for _listRecords/_searchRecords (was 2 byte-identical copies).
const _airtableRecordsResult = (result) => {
  const records = (result.records || []).map((r) => ({ id: r.id, createdTime: r.createdTime, fields: r.fields }));
  return { success: true, records, total: records.length };
};

class AirtableConnector extends BaseConnector {
  constructor() {
    super("airtable", {
      name: "Airtable",
      category: "business",
      authType: "apikey",
      description: "Manage bases, records, and tables in Airtable. Create, read, update, and search data.",
      requiredFields: [
        {
          key: "apiToken",
          label: "Personal Access Token",
          type: "password",
          placeholder: "pat...",
          help: "Airtable → Developer Hub → Personal Access Tokens",
        },
      ],
      tools: [
        {
          name: "list_bases",
          description: "List all Airtable bases accessible by the token.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_records",
          description: "List records from a specific table in a base.",
          parameters: {
            type: "object",
            properties: {
              ..._airtableTableParams(),
              limit: { type: "number", description: "Max records to return (max 100)", default: 10 },
            },
            required: ["baseId", "tableName"],
          },
        },
        {
          name: "create_record",
          description: "Create a new record in an Airtable table.",
          parameters: {
            type: "object",
            properties: {
              ..._airtableTableParams(),
              fields: {
                type: "object",
                description: "Record fields as JSON object",
              },
            },
            required: ["baseId", "tableName", "fields"],
          },
        },
        {
          name: "update_record",
          description: "Update an existing record in Airtable.",
          parameters: {
            type: "object",
            properties: {
              ..._airtableTableParams(),
              recordId: { type: "string", description: "Record ID (rec...)" },
              fields: { type: "object", description: "Fields to update as JSON object" },
            },
            required: ["baseId", "tableName", "recordId", "fields"],
          },
        },
        {
          name: "search_records",
          description: "Search for records in a table by field value.",
          parameters: {
            type: "object",
            properties: {
              ..._airtableTableParams(),
              field: { type: "string", description: "Field name to search" },
              value: { type: "string", description: "Value to search for" },
            },
            required: ["baseId", "tableName", "field", "value"],
          },
        },
      ],
    });
  }

  _apiRequest(method, endpoint, data = null) {
    const options = {
      hostname: "api.airtable.com",
      path: `/v0/${endpoint}`,
      method: method,
      headers: {
        Authorization: `Bearer ${this.credentials.apiToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
    };
    return this._requestJson(options, {
      payload: data ? JSON.stringify(data) : "",
      errorOf: BaseConnector.errorOfEnvelope("error.message", "message"),
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.apiToken) {
        return { success: false, message: "API token is required." };
      }
      const result = await this._apiRequest("GET", "meta/bases");
      return { success: true, message: `Connected! Found ${result.bases?.length || 0} bases.` };
    } catch (e) {
      return { success: false, message: `Airtable connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.apiToken) {
      return { error: "Airtable is not configured. Please add your API token." };
    }

    try {
      switch (toolName) {
        case "list_bases":
          return await this._listBases();
        case "list_records":
          return await this._listRecords(args.baseId, args.tableName, args.limit || 10);
        case "create_record":
          return await this._createRecord(args.baseId, args.tableName, args.fields);
        case "update_record":
          return await this._updateRecord(args.baseId, args.tableName, args.recordId, args.fields);
        case "search_records":
          return await this._searchRecords(args.baseId, args.tableName, args.field, args.value);
        default:
          return { error: `Unknown Airtable tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Airtable error: ${e.message}` };
    }
  }

  async _listBases() {
    const result = await this._apiRequest("GET", "meta/bases");
    const bases = (result.bases || []).map((b) => ({
      id: b.id,
      name: b.name,
      permissionLevel: b.permissionLevel,
    }));
    return { success: true, bases, total: bases.length };
  }

  async _listRecords(baseId, tableName, limit) {
    const result = await this._apiRequest(
      "GET",
      `${baseId}/${encodeURIComponent(tableName)}?maxRecords=${Math.min(limit, 100)}`,
    );
    return _airtableRecordsResult(result);
  }

  async _createRecord(baseId, tableName, fields) {
    const result = await this._apiRequest("POST", `${baseId}/${encodeURIComponent(tableName)}`, { fields });
    return { success: true, recordId: result.id, message: `Record created.` };
  }

  async _updateRecord(baseId, tableName, recordId, fields) {
    const result = await this._apiRequest("PATCH", `${baseId}/${encodeURIComponent(tableName)}/${recordId}`, {
      fields,
    });
    return { success: true, recordId: result.id, message: `Record updated.` };
  }

  async _searchRecords(baseId, tableName, field, value) {
    const formula = `SEARCH("${value}", {${field}})`;
    const result = await this._apiRequest(
      "GET",
      `${baseId}/${encodeURIComponent(tableName)}?filterByFormula=${encodeURIComponent(formula)}`,
    );
    return _airtableRecordsResult(result);
  }
}

module.exports = AirtableConnector;
