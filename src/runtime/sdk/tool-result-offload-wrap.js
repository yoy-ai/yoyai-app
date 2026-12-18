"use strict";
/**
 * Tool Result Offload Wrap [AME C296]
 * Extracted from src/runtime/sdk/agent.js — Tool Result Offloader wiring block.
 * Wraps every tool execute(): results over threshold are offloaded to disk;
 * the LLM receives a compact pointer + preview instead of the full content.
 * Adds the read_offloaded_result tool (paged retrieval). Zero information loss.
 * Gate-前置 + best-effort: on any wiring failure returns tools untouched, never fatal.
 */
const {
  offload: offloadToolResult,
  retrievePaged: retrieveOffloadedPaged,
  resetTurnBudget: resetOffloadTurnBudget,
  getThreshold: getOffloadThreshold,
} = require("./tool-result-offloader");
const { z } = require("zod");

function applyToolResultOffloadWrap({ tools, logger } = {}) {
  try {
    resetOffloadTurnBudget(); // [P0] fresh aggregate preview budget for this turn
    const threshold = getOffloadThreshold("green", 4000); // [LATENCY FIX] was 1500 — mid-size results (grep with context) were forced into offload+read-back round trips (each +30-60s LLM step)
    const wrapped = {};
    for (const [tName, tDef] of Object.entries(tools || {})) {
      if (tDef && typeof tDef.execute === "function") {
        const origExec = tDef.execute;
        wrapped[tName] = { ...tDef };
        wrapped[tName].execute = async function (...args) {
          const result = await origExec.apply(this, args);
          const off = offloadToolResult(tName, result, threshold);
          return off.offloaded ? off.result : result;
        };
      } else {
        wrapped[tName] = tDef;
      }
    }
    // Add read_offloaded_result tool so LLM can retrieve full content
    wrapped.read_offloaded_result = {
      description:
        "Retrieve the full content of a tool result that was offloaded to disk to save context space. Use the offloadId from the offload pointer message.",
      inputSchema: z.object({
        offloadId: z.string().describe("The offload ID from the [PACKED OFFLOADED] pointer message"),
        offset: z
          .number()
          .optional()
          .describe("[PAGED] char offset to start reading from (for hasMore=true continuation)"),
        maxChars: z.number().optional().describe("[PAGED] max chars to return per call (default 12000, cap 24000)"),
      }),
      execute: async (args) => {
        // [LATENCY FIX] paged retrieval caps context injection (12K chars default).
        const r = retrieveOffloadedPaged(args.offloadId, args.offset, args.maxChars);
        return r;
      },
    };
    if (logger && typeof logger.debug === "function") {
      logger.debug(
        `[SDK:Agent] Tool Result Offloader active. Threshold: ${threshold} tokens. Tools: ${Object.keys(wrapped).length}`,
      );
    }
    return wrapped;
  } catch (e) {
    // Best-effort: wiring failure must never fatal the agent build path.
    if (logger && typeof logger.warn === "function") {
      logger.warn(`[SDK:Agent] Tool Result Offloader wrap skipped: ${e.message}`);
    }
    return tools;
  }
}

module.exports = { applyToolResultOffloadWrap };
