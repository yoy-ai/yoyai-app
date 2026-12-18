/**
 * Tool Definitions Catalog
 * Extracted from tool-executor.js - Phase 2
 * [AME u210] domain batches split to ./tool-definitions/ (byte-verbatim, sha-verified, gate-checked)
 */

// [DEBT 2026-11-13] Bound for the MCP injection catch below: the signal must
// exist, but a broken MCP server must not emit on every getToolDefinitions().
let mcpSchemaFailureReported = false;

function getToolDefinitions() {
  const defs = [
    ...require("./tool-definitions/catalog-desktop"),
    ...require("./tool-definitions/catalog-docs"),
    ...require("./tool-definitions/catalog-diagrams"),
    ...require("./tool-definitions/catalog-system-web"),
    ...require("./tool-definitions/catalog-browser-gov"),
    // [V6 P2 2026-11-09] index-layer callback — a topic card carries a span;
    // this reads the permanent archive behind it. Kept OUT of the byte-pinned
    // catalog-* files so no sha gate is disturbed.
    {
      type: "function",
      function: {
        name: "recall_original",
        description:
          "Read back the ORIGINAL conversation behind a topic card. Use this whenever a card's GOAL/DECISIONS/FACTS are relevant but not detailed enough, or the user refers to something older than the recent window. Cards carry a span like [[CARD HOME #12-58 ...]] — pass that topic_id plus from_index/to_index. Returns real turns (user + AI), never summaries.",
        parameters: {
          type: "object",
          properties: {
            topic_id: {
              type: "string",
              description: 'Topic id exactly as it appears in the card, e.g. "HOME".',
            },
            from_index: { type: "integer", description: "First record index from the card span (#from)." },
            to_index: { type: "integer", description: "Last record index from the card span (#to)." },
            from_ts: { type: "integer", description: "Alternative to index range: start epoch ms." },
            to_ts: { type: "integer", description: "Alternative to index range: end epoch ms." },
            max_chars: {
              type: "integer",
              description: "Payload cap (default 24000). Narrow the span rather than raising this.",
            },
          },
          required: ["topic_id"],
        },
      },
    },
    // [win-sync w1138c] read_qrcode was a GHOST: the executor case (tool-executor.js:495), the read-only mode
    // list (executor-prelude-family.js:214) and src/security/qr-decoder.js all shipped — but no declaration
    // existed here, so the model could never call it. Declared next to the other read-only media readers.
    {
      type: "function",
      function: {
        name: "read_qrcode",
        description:
          "Decode a QR code from a LOCAL image file (PNG/JPG) and return its text content. Use when the user shows or references an image containing a QR code and asks what it says, where it points, or to extract the payload. Read-only: it never fetches the URL it decodes.",
        parameters: {
          type: "object",
          properties: {
            path: {
              type: "string",
              description: "Absolute path to the image file containing the QR code.",
            },
          },
          required: ["path"],
        },
      },
    },
    // [win-sync w1131a] Model-facing task list: the plan becomes a visible artifact instead of narration.
    {
      type: "function",
      function: {
        name: "todo_write",
        description:
          "Replace your task list for the current job. Use it for any multi-step work: add tasks as you discover them, flip status to in_progress when starting and completed when done. The list is shown to the user as progress. Pass an empty array to clear it. Do not narrate the list mechanically in replies — just keep it true.",
        parameters: {
          type: "object",
          properties: {
            todos: {
              type: "array",
              maxItems: 20,
              items: {
                type: "object",
                properties: {
                  content: { type: "string", description: "What needs doing (one line)." },
                  status: { type: "string", enum: ["pending", "in_progress", "completed"], description: "Defaults to pending." },
                  priority: { type: "string", enum: ["low", "medium", "high"] },
                },
                required: ["content"],
              },
            },
          },
          required: ["todos"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "todo_read",
        description: "Read the current task list.",
        parameters: { type: "object", properties: {} },
      },
    },
    // [V6 P3 2026-11-09] Honest memory numbers. Boss's complaint was "記憶力好似
    // 差咗" with no way to check it — this makes the real percentage answerable.
    // Kept out of the byte-pinned catalog-* files so no sha gate is disturbed.
    {
      type: "function",
      function: {
        name: "memory_status",
        description:
          "Report REAL memory-usage numbers for this conversation: percentage of the context budget actually used, tokens spent vs budget, how many turns are archived, and the per-tier breakdown (verbatim/condensed/summary/topic). Use when the user asks how much memory or context is in use, whether memory is degrading, or what they would get at a different context window.",
        parameters: {
          type: "object",
          properties: {
            budget_tokens: {
              type: "integer",
              description:
                "Optional live recompute for this token budget (e.g. 826500 for a 1M window at heavy profile). Requires topic_id.",
            },
            topic_id: {
              type: "string",
              description: 'Topic id, e.g. "HOME". Required for a live recompute.',
            },
          },
        },
      },
    },
  ];

  // ── MCP Plugin Tools (injected from running MCP servers) ──
  if (global.mcpManager) {
    try {
      const mcpSchemas = global.mcpManager.getToolSchemasForLLM();
      for (const s of mcpSchemas) {
        defs.push({
          type: "function",
          function: {
            name: s.name,
            description: s.description || "MCP tool: " + s.name,
            parameters: s.inputSchema || { type: "object", properties: {} },
          },
        });
      }
    } catch (e) {
      // Was an empty catch: an MCP schema failure silently dropped tools from the
      // model-facing catalog with zero trace. Bounded to one emit per process.
      if (!mcpSchemaFailureReported) {
        mcpSchemaFailureReported = true;
        require("../runtime/logger").warn(
          "[tool-definitions] MCP tool schemas unavailable; continuing without them: " + (e && e.message),
        );
      }
    }
  }

  return defs;
}

// ============================================
// TOOL SYSTEM PROMPT
// ============================================

module.exports = { getToolDefinitions };
