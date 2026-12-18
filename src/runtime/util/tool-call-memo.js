"use strict";
/**
 * Tool-call idempotency within a run.
 *
 * Why: the reference implementation records every tool action by `(sessionId, toolCallId)` and, on a repeat of the same
 * call, returns the recorded result instead of executing again (`WorkerControls.submitResult`). That makes a model
 * retry harmless. YOY has no such record: if the SDK or the provider replays a tool call — after a transient stream
 * error, an abort, or a provider that re-emits the same block — a mutating tool runs twice. That is a duplicated file
 * write, a duplicated send, a duplicated PR.
 *
 * The rule this implements is narrow on purpose: the SAME toolCallId inside the SAME run is the same action. A genuine
 * second call gets a new id from the SDK and is not affected. Errors are never cached, so a retry after a failure
 * really retries.
 */

const DEFAULT_MAX_ENTRIES = 500;

function createToolCallMemo({ maxEntries = DEFAULT_MAX_ENTRIES } = {}) {
  const seen = new Map(); // key -> result (insertion-ordered; oldest evicted first)

  function remember(key, value) {
    if (seen.size >= maxEntries) {
      const oldest = seen.keys().next().value;
      seen.delete(oldest);
    }
    seen.set(key, value);
    return value;
  }

  return {
    get(key) {
      return seen.has(key) ? { hit: true, value: seen.get(key) } : { hit: false };
    },
    remember,
    size: () => seen.size,
    clear: () => seen.clear(),
  };
}

/**
 * Wrap tools so a repeated toolCallId inside one run replays its result instead of re-executing.
 * Returns { tools, stats } so the caller can report how often replay happened — a silent replay is itself a
 * measurement problem.
 */
function wrapToolsWithCallMemo(tools, { runId, memo, enabled = true } = {}) {
  if (!tools || typeof tools !== "object" || !enabled) {
    return { tools, stats: { replayed: 0, cached: 0 } };
  }
  const store = memo || createToolCallMemo();
  const stats = { replayed: 0, cached: 0 };
  const out = {};

  for (const [name, tool] of Object.entries(tools)) {
    if (!tool || typeof tool.execute !== "function") {
      out[name] = tool;
      continue;
    }
    const original = tool.execute;
    out[name] = {
      ...tool,
      execute: async (input, ctx) => {
        const callId = ctx && ctx.toolCallId;
        if (!callId) return original(input, ctx); // no id to dedupe on: behave exactly as before

        const key = `${runId || "run"}:${callId}`;
        const hit = store.get(key);
        if (hit.hit) {
          stats.replayed += 1;
          return hit.value;
        }

        const result = await original(input, ctx);
        // A thrown error propagates above this line and is never cached, so retries after failure still retry.
        if (result && typeof result === "object" && result.error) return result; // failures are not outcomes
        store.remember(key, result);
        stats.cached += 1;
        return result;
      },
    };
  }

  return { tools: out, stats };
}

module.exports = { createToolCallMemo, wrapToolsWithCallMemo };
