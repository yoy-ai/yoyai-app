/**
 * YOY SDK Tools Converter
 *
 * Converts connectors' OpenAI function-calling format tool definitions
 * into Vercel AI SDK v6 raw tool format required by agent.js / streamText().
 *
 * Tool naming convention:
 *   Connector defines: { name: 'list_events', ... }
 *   After prefixing:   'google-calendar__list_events'
 *   Separator:         double-underscore (__) between connector ID and tool name
 *
 * SECURITY:
 *   - executeTool() routes through IntegrationManager which enforces credentials
 *   - Tool execution fails gracefully if connector is not connected at call time
 *   - Error strings are capped to prevent context bloat
 */

const { jsonSchema } = require("ai");

const ERROR_CAP = 400; // max chars for tool error strings

/**
 * Convert an array of OpenAI-format tools from one connector to AI SDK v6 format.
 *
 * @param {Array}              openaiTools        — from connector.getTools()
 * @param {IntegrationManager} integrationManager — routes execution to correct connector
 * @param {string}             [connectorId]      — optional: prefix tool names with connector ID
 * @returns {object}                               — { toolName: { description, inputSchema, execute } }
 */
function convertToSDKTools(openaiTools, integrationManager, connectorId = null) {
  if (!Array.isArray(openaiTools) || !openaiTools.length) return {};

  const sdkTools = {};

  for (const tool of openaiTools) {
    // Support BOTH formats:
    //   OpenAI wrapper: { type: "function", function: { name, description, parameters } }
    //   Raw:           { name, description, parameters }
    const fn = tool?.function && typeof tool.function === "object" ? tool.function : tool;
    const rawName = fn?.name || tool?.name;
    if (!rawName) continue;

    // Strip any existing "{connectorId}_" prefix from getTools() to avoid
    // double-prefixing: gmail_send_email → send_email → gmail__send_email
    let toolName = rawName;
    if (connectorId && toolName.startsWith(`${connectorId}_`)) {
      toolName = toolName.slice(connectorId.length + 1);
    }

    // Prefix with connector ID using __ separator (manager splits on __)
    const name = connectorId ? `${connectorId}__${toolName}` : toolName;
    const params = fn?.parameters || tool?.parameters || { type: "object", properties: {} };

    sdkTools[name] = {
      description: fn?.description || tool?.description || `${name} tool`,
      inputSchema: jsonSchema(params),
      execute: async (args) => {
        try {
          const result = await integrationManager.executeTool(name, args);
          if (result === null || result === undefined) return "(no result)";
          if (typeof result === "string") return result;
          return JSON.stringify(result);
        } catch (e) {
          const msg = e.message || String(e);
          return `Error: ${msg.slice(0, ERROR_CAP)}`;
        }
      },
    };
  }

  return sdkTools;
}

/**
 * Convert all tools from all connected connectors at once.
 * Use when building a full integration tool set (e.g. for toolsForTier).
 *
 * @param {IntegrationManager} integrationManager
 * @param {string[]}           [onlyIds]  — optional: limit to specific connector ids
 * @returns {object}                       — merged AI SDK v6 tool set
 */
function convertAllConnectedTools(integrationManager, onlyIds = null) {
  const merged = {};

  for (const [id, connector] of integrationManager.connectors.entries()) {
    if (!connector.connected) continue;
    if (onlyIds && !onlyIds.includes(id)) continue;

    const openaiTools = connector.getTools?.() || [];
    // Prefix each tool name with connector ID using __ separator
    // e.g. "list_events" → "google-calendar__list_events"
    const sdkTools = convertToSDKTools(openaiTools, integrationManager, id);
    Object.assign(merged, sdkTools);
  }

  return merged;
}

module.exports = { convertAllConnectedTools };
