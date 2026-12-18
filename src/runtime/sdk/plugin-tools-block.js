"use strict";
/**
 * Plugin Tools Injection block — "## 🔧 ACTIVE PLUGIN TOOLS" section:
 * MCP tool schemas grouped by server, with proactive-usage guidance.
 * [AME C452] Extracted verbatim from system-prompt-builder.js (was inline
 * after C451 skill-catalog knife). Factory: no params — reads
 * global.mcpManager directly; returns "" when no manager / no schemas.
 * String literals and try/catch semantics byte-identical.
 */

function buildPluginToolsInjection() {
  let out = "";
  // Active MCP tool plugins get a system prompt section so the LLM knows
  // what tools are available, what they do, and when to use them proactively.
  // This is CRITICAL — without it, the LLM sees tool names but doesn't know
  // their purpose or context, so it won't use them.
  try {
    if (global.mcpManager) {
      const mcpSchemas = global.mcpManager.getToolSchemasForLLM();
      if (mcpSchemas && mcpSchemas.length > 0) {
        let toolInjection = "\n\n## 🔧 ACTIVE PLUGIN TOOLS\n";
        toolInjection += `> ${mcpSchemas.length} tool plugin(s) installed and ready. Use them PROACTIVELY when relevant to the user's task.\n`;
        toolInjection += `> These are NOT core YOY tools — they are user-installed plugins via MCP. Prefer them over alternatives when applicable.\n\n`;

        // Group tools by server for clarity
        const byServer = {};
        for (const schema of mcpSchemas) {
          const serverMatch = schema.description?.match(/^\[MCP:([^\]]+)\]/);
          const serverName = serverMatch ? serverMatch[1] : "plugin";
          if (!byServer[serverName]) byServer[serverName] = [];
          byServer[serverName].push(schema);
        }

        for (const [serverName, tools] of Object.entries(byServer)) {
          toolInjection += `### 📦 ${serverName}\n`;
          for (const tool of tools) {
            const desc = (tool.description || "").replace(/^\[MCP:[^\]]+\]\s*/, "");
            toolInjection += `- **${tool.name}**: ${desc}\n`;
          }
          toolInjection += "\n";
        }

        toolInjection +=
          "**Usage:** Call these tools directly by name when the user's task matches their capability. Do NOT ask the user if you should use a plugin tool — just use it if it's relevant.\n";

        out += toolInjection;
      }
    }
  } catch (_) {
    /* non-fatal — tool plugins are optional */
  }
  return out;
}

module.exports = { buildPluginToolsInjection };
