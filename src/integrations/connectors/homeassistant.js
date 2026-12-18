// ============================================
// YOYAI Home Assistant Connector
// Auth: Long-lived access token + server URL
// Tools: list_entities, get_state, call_service, list_automations
// ============================================

const BaseConnector = require("../base-connector");
const http = require("http");
const https = require("https");

class HomeAssistantConnector extends BaseConnector {
  constructor() {
    super("homeassistant", {
      name: "Home Assistant",
      category: "apps",
      authType: "token",
      description: "Control smart home devices, get entity states, and manage automations in Home Assistant.",
      requiredFields: [
        {
          key: "serverUrl",
          label: "Server URL",
          type: "text",
          placeholder: "http://192.168.1.100:8123",
          help: "Your Home Assistant URL (local network)",
        },
        {
          key: "accessToken",
          label: "Long-lived Access Token",
          type: "password",
          placeholder: "eyJxxx...",
          help: "Profile → Long-Lived Access Tokens → Create Token",
        },
      ],
      tools: [
        {
          name: "list_entities",
          description: "List all entities in Home Assistant.",
          parameters: {
            type: "object",
            properties: {
              domain: { type: "string", description: "Filter by domain (e.g., light, switch, sensor)", default: "" },
            },
            required: [],
          },
        },
        {
          name: "get_state",
          description: "Get the state of a specific entity.",
          parameters: {
            type: "object",
            properties: {
              entity_id: { type: "string", description: "Entity ID (e.g., light.living_room)" },
            },
            required: ["entity_id"],
          },
        },
        {
          name: "call_service",
          description: "Call a Home Assistant service (e.g., turn on a light).",
          parameters: {
            type: "object",
            properties: {
              domain: { type: "string", description: "Service domain (e.g., light, switch, automation)" },
              service: { type: "string", description: "Service name (e.g., turn_on, toggle)" },
              entity_id: { type: "string", description: "Target entity ID(s)", default: "" },
              data: { type: "string", description: "Additional service data as JSON string", default: "{}" },
            },
            required: ["domain", "service"],
          },
        },
        {
          name: "list_automations",
          description: "List all automations in Home Assistant.",
          parameters: {
            type: "object",
            properties: {},
            required: [],
          },
        },
      ],
    });
  }

  _apiRequest(method, endpoint, data = null) {
    return new Promise((resolve, reject) => {
      const serverUrl = this.credentials.serverUrl;
      const accessToken = this.credentials.accessToken;

      // Determine which protocol to use
      const isHttps = serverUrl.startsWith("https://");
      const client = isHttps ? https : http;

      // Parse URL to get hostname and port
      const url = new URL(serverUrl);
      const hostname = url.hostname;
      const port = url.port || (isHttps ? 443 : 80);

      const postData = data ? JSON.stringify(data) : "";

      const options = {
        hostname: hostname,
        port: port,
        path: `/api/${endpoint}`,
        method: method,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
      };

      const req = client.request(options, (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => {
          try {
            const json = JSON.parse(body);
            if (res.statusCode >= 400) {
              reject(new Error(BaseConnector.errorOfEnvelope("message", "error.message")(json, res.statusCode)));
            } else {
              resolve(json);
            }
          } catch (e) {
            reject(new Error("Invalid Home Assistant response"));
          }
        });
      });

      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Home Assistant API timeout"));
      });

      if (method !== "GET" && postData) req.write(postData);
      req.end();
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.serverUrl || !this.credentials?.accessToken) {
        return { success: false, message: "Server URL and Access Token are required." };
      }
      const result = await this._apiRequest("GET", "");
      return { success: true, message: `Connected! Home Assistant is running.` };
    } catch (e) {
      return { success: false, message: `Home Assistant connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.serverUrl || !this.credentials?.accessToken) {
      return { error: "Home Assistant is not configured. Please add your server URL and access token." };
    }

    try {
      switch (toolName) {
        case "list_entities":
          return await this._listEntities(args.domain || "");
        case "get_state":
          return await this._getState(args.entity_id);
        case "call_service":
          return await this._callService(args);
        case "list_automations":
          return await this._listAutomations();
        default:
          return { error: `Unknown Home Assistant tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Home Assistant error: ${e.message}` };
    }
  }

  async _listEntities(domain) {
    const endpoint = domain ? `states?filter_entity_id=${domain}` : "states";
    const data = await this._apiRequest("GET", endpoint);
    const entities = data.map((e) => ({
      entity_id: e.entity_id,
      state: e.state,
      attributes: e.attributes,
    }));
    return { success: true, entities, total: entities.length };
  }

  async _getState(entityId) {
    const data = await this._apiRequest("GET", `states/${entityId}`);
    return {
      success: true,
      entity: {
        entity_id: data.entity_id,
        state: data.state,
        attributes: data.attributes,
        last_changed: data.last_changed,
      },
    };
  }

  async _callService(args) {
    let data = { entity_id: args.entity_id };
    if (args.data) {
      try {
        data = { ...data, ...JSON.parse(args.data) };
      } catch (e) {
        // [2026-11-23 scan-success-after-catch] was: /* ignore */ then call the
        // service anyway and report {success:true} — e.g. light.turn_on silently
        // lost brightness and the caller believed it applied. Real failure now:
        // nothing is sent to Home Assistant, caller gets the reason.
        return {
          success: false,
          code: "SERVICE_DATA_INVALID_JSON",
          error: `Service data is not valid JSON: ${e.message}`,
        };
      }
    }

    await this._apiRequest("POST", `services/${args.domain}/${args.service}`, data);
    return { success: true, message: `Service ${args.domain}.${args.service} called.` };
  }

  async _listAutomations() {
    const data = await this._apiRequest("GET", "states");
    const automations = data
      .filter((e) => e.entity_id.startsWith("automation."))
      .map((a) => ({
        entity_id: a.entity_id,
        state: a.state,
        name: a.attributes?.friendly_name,
        last_triggered: a.attributes?.last_triggered,
      }));
    return { success: true, automations, total: automations.length };
  }
}

module.exports = HomeAssistantConnector;
