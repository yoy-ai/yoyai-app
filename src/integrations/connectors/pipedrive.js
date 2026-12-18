// ============================================
// YOYAI Pipedrive Connector
// Auth: API Token (query param)
// Tools: list_deals, list_persons, create_deal, create_person, search
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class PipedriveConnector extends BaseConnector {
  constructor() {
    super("pipedrive", {
      name: "Pipedrive",
      category: "ecommerce",
      authType: "token",
      description: "Manage deals, persons, and search in Pipedrive CRM.",
      requiredFields: [
        {
          key: "apiToken",
          label: "API Token",
          type: "password",
          placeholder: "abc123...",
          help: "Pipedrive → Settings → Personal → API Token",
        },
      ],
      tools: [
        {
          name: "list_deals",
          description: "List recent Pipedrive deals.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of deals to return", default: 20 },
            },
            required: [],
          },
        },
        {
          name: "list_persons",
          description: "List persons/contacts in Pipedrive.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of persons to return", default: 20 },
            },
            required: [],
          },
        },
        {
          name: "create_deal",
          description: "Create a new deal in Pipedrive.",
          parameters: {
            type: "object",
            properties: {
              title: { type: "string", description: "Deal title" },
              value: { type: "number", description: "Deal value (amount)" },
              currency: { type: "string", description: "Currency code (e.g., USD, AUD)", default: "USD" },
              stage_id: { type: "number", description: "Pipelines stage ID" },
              person_id: { type: "number", description: "Associated person ID" },
            },
            required: ["title"],
          },
        },
        {
          name: "create_person",
          description: "Create a new person/contact in Pipedrive.",
          parameters: {
            type: "object",
            properties: {
              name: { type: "string", description: "Person name" },
              email: { type: "string", description: "Email address" },
              phone: { type: "string", description: "Phone number" },
            },
            required: ["name"],
          },
        },
        {
          name: "search",
          description: "Search for deals, persons, or organizations.",
          parameters: {
            type: "object",
            properties: {
              term: { type: "string", description: "Search term" },
              item_type: { type: "string", description: "Type: deal, person, or org", default: "deal" },
            },
            required: ["term"],
          },
        },
      ],
    });
  }

  // Pipedrive API helper (token as query param)
  _apiRequest(method, endpoint, data = null) {
    return new Promise((resolve, reject) => {
      const postData = data ? JSON.stringify(data) : "";
      const queryParams = `api_token=${this.credentials.apiToken}`;
      const separator = endpoint.includes("?") ? "&" : "?";

      const options = {
        hostname: "api.pipedrive.com",
        path: `/v1/${endpoint}${separator}${queryParams}`,
        method: method,
        headers: {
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
            if (res.statusCode >= 400 || json.error) {
              reject(new Error(json.error || json.message || `HTTP ${res.statusCode}`));
            } else {
              resolve(json);
            }
          } catch (e) {
            reject(new Error("Invalid Pipedrive API response"));
          }
        });
      });

      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Pipedrive API timeout"));
      });

      if (method !== "GET" && postData) req.write(postData);
      req.end();
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.apiToken) {
        return { success: false, message: "Pipedrive API token is required." };
      }
      const me = await this._apiRequest("GET", "users/me");
      return { success: true, message: `Connected as ${me.data?.name || "User"}` };
    } catch (e) {
      return { success: false, message: `Pipedrive connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.apiToken) {
      return { error: "Pipedrive is not configured. Please add your API token." };
    }

    try {
      switch (toolName) {
        case "list_deals":
          return await this._listDeals(args.limit || 20);
        case "list_persons":
          return await this._listPersons(args.limit || 20);
        case "create_deal":
          return await this._createDeal(args);
        case "create_person":
          return await this._createPerson(args);
        case "search":
          return await this._search(args);
        default:
          return { error: `Unknown Pipedrive tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Pipedrive error: ${e.message}` };
    }
  }

  async _listDeals(limit) {
    const data = await this._apiRequest("GET", `deals?limit=${Math.min(limit, 100)}`);
    const deals = (data.data || []).map((d) => ({
      id: d.id,
      title: d.title,
      value: d.value,
      currency: d.currency,
      status: d.status,
      stage: d.stage_name,
      owner: d.owner_name,
    }));
    return { success: true, deals, total: deals.length };
  }

  async _listPersons(limit) {
    const data = await this._apiRequest("GET", `persons?limit=${Math.min(limit, 100)}`);
    const persons = (data.data || []).map((p) => ({
      id: p.id,
      name: p.name,
      email: p.email?.[0]?.value,
      phone: p.phone?.[0]?.value,
      owner: p.owner_name,
    }));
    return { success: true, persons, total: persons.length };
  }

  async _createDeal(args) {
    const payload = { title: args.title };
    if (args.value) payload.value = args.value;
    if (args.currency) payload.currency = args.currency;
    if (args.stage_id) payload.stage_id = args.stage_id;
    if (args.person_id) payload.person_id = args.person_id;

    const result = await this._apiRequest("POST", "deals", payload);
    return {
      success: true,
      deal: { id: result.data?.id, title: result.data?.title },
      message: `Deal "${args.title}" created.`,
    };
  }

  async _createPerson(args) {
    const payload = { name: args.name };
    if (args.email) payload.email = args.email;
    if (args.phone) payload.phone = args.phone;

    const result = await this._apiRequest("POST", "persons", payload);
    return {
      success: true,
      person: { id: result.data?.id, name: result.data?.name },
      message: `Person "${args.name}" created.`,
    };
  }

  async _search(args) {
    const term = encodeURIComponent(args.term);
    const itemType = args.item_type || "deal";
    const data = await this._apiRequest("GET", `searchResults?term=${term}&item_type=${itemType}`);
    const results = (data.data || []).map((r) => ({
      id: r.id,
      title: r.title || r.name,
      type: r.type,
    }));
    return { success: true, results, total: results.length };
  }
}

module.exports = PipedriveConnector;
