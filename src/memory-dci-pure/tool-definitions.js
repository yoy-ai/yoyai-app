/**
 * DCI Tools — static tool definitions (memory_search / memory_read / ... )
 *
 * [AME u651] Extracted byte-verbatim from src/memory-dci-pure/tools.js (host was 865L > 800 standard).
 * Pure data only — zero logic, zero deps. DCITools.getToolDefinitions() delegates here,
 * so the definition array every caller sees is identical.
 */

function buildToolDefinitions() {
  return [
    {
      type: "function",
      function: {
        name: "memory_search",
        description:
          "MANDATORY: You MUST call this tool before answering ANY question about the user, their preferences, hobbies, family, work, or past conversations. This is your PRIMARY tool — it searches conversations by keywords AND semantic meaning simultaneously, AND returns matching atomic facts. Always try at least 2 different keyword combinations. NEVER say 'I don't know' without calling this tool first.",
        parameters: {
          type: "object",
          properties: {
            query: {
              type: "string",
              description:
                "Keywords or natural language phrase to search for. Use specific terms from the question. Separate multiple keywords with spaces.",
            },
            max_results: {
              type: "integer",
              description: "Maximum number of matching conversations to return (default: 15, max: 30)",
              default: 15,
            },
            date_range: {
              type: "string",
              description:
                'Optional: Filter results by time period. Supports: "today", "yesterday", "last week", "last month", "last 30 days", month names, YYYY-MM, YYYY-MM-DD.',
            },
          },
          required: ["query"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "memory_read",
        description:
          "Read the FULL content of a specific conversation session. Use this when search results show a relevant session and you need the complete details. Pass the session_id from memory_search results or memory_list. ALWAYS use this after finding a relevant session to get complete context. Shows session facts at top.",
        parameters: {
          type: "object",
          properties: {
            session_id: { type: "string", description: 'The session ID to read (e.g., "session_001")' },
          },
          required: ["session_id"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "memory_list",
        description:
          "List ALL conversation sessions with topic summaries, facts, dates, and previews. Use this FIRST when a question is broad (e.g., 'what pets does Nate have?', 'how many times did they discuss X?'). Shows what topics exist across ALL sessions so you can search strategically.",
        parameters: {
          type: "object",
          properties: {
            limit: {
              type: "integer",
              description: "Maximum sessions to list (default: 200, use higher for large corpora)",
              default: 200,
            },
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "memory_time",
        description:
          'Find conversations from a specific time period. Use when the user asks about something from a specific time (e.g., "what happened last week?", "what did we discuss in May?").',
        parameters: {
          type: "object",
          properties: {
            period: {
              type: "string",
              description:
                'Time period: "today", "yesterday", "last week", "last month", month names, YYYY-MM, YYYY-MM-DD.',
            },
            keywords: {
              type: "string",
              description: "Optional: Filter by keywords within the time period.",
            },
          },
          required: ["period"],
        },
      },
    },
  ];
}

module.exports = { buildToolDefinitions };
