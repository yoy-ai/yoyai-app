"use strict";
/**
 * executor-knowledge-query-family.js — [2026-12-05 block_run W8-followup]
 *
 * Dispatch arms for the read-only knowledge/memory query trio:
 *   memory_query · query_knowledge · list_knowledge
 *
 * WHY THIS EXISTS: block_run's WHITELIST admitted the trio (they are live at
 * the SDK layer — APP-level verified 2026-12-05), but every block_run action
 * routes through tool-executor.executeTool() (block-run.js header contract).
 * Without executor arms the whitelist entries would be DEAD — the gate would
 * pass and the run would die in _caseDynamicDefault with "Tool not
 * implemented". The "no dead entries" contract in
 * src/tests/unit/block-run-whitelist.test.js exists to prevent exactly this.
 *
 * SINGLE SOURCE OF TRUTH: the real implementations are the execute closures
 * in src/runtime/sdk/tool-defs-knowledge.js (memoryQuery / queryKnowledge /
 * listKnowledge). This mixin does NOT copy that logic — it delegates. The
 * require is call-time (r121 idiom: zero module-scope captures), so the
 * SDK-layer module is fully initialised before any tool call resolves here
 * (no load-order circularity).
 *
 * ctx in:  toolName (one of the trio), args (object)
 * ctx out: the def's own return value (user-facing string) or
 *          { success:false, error } on a missing/broken def.
 */

function applyKnowledgeQueryFamily(ToolExecutor) {
  ToolExecutor.prototype._caseKnowledgeQueryFamily = async function (toolName, args) {
    const defs = require("../runtime/sdk/tool-defs-knowledge");
    const impl =
      toolName === "memory_query"
        ? defs.memoryQuery
        : toolName === "query_knowledge"
          ? defs.queryKnowledge
          : defs.listKnowledge;
    if (!impl || typeof impl.execute !== "function") {
      return { success: false, error: `Tool not implemented: ${toolName}` };
    }
    try {
      return await impl.execute(args || {});
    } catch (e) {
      return { success: false, error: `[${toolName}] ${e.message}` };
    }
  };
}

module.exports = { applyKnowledgeQueryFamily };
