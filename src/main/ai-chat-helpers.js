/**
 * [AME C226 2026-10-23] cluster-R knife-C: chatWithAI + memory family — extracted from src/main.js L483-553 + L555-629.
 * ctx live-getters keep main.js top-level `let toolExecutor` (L477) / `let MEMORY_DIR` (L256) the single source
 * of truth (C224 chatroom-relay-state idiom; bodies byte-verbatim, only let-bound identifiers go through ctx).
 * Callers unchanged: ipc/qa-nerve-zone-registration ctx bag (was main.js L653-655) + main.js getter bag L1053.
 */
const logger = require("../runtime/logger.js");

module.exports = function registerAiChatHelpers(ctx) {
  const { loadConfig, performAPIRequest, relayState, fs, path } = ctx;

  // [debt L199 CC33] single-owner: NightShift fire-and-forget trigger hook —
  // [NightShift U1, m-mvwmqblg] goodnight offer / 通宵開工 confirm / 唔使 decline.
  // Never blocks, never throws: the chat path must never see NightShift
  // errors or latency.
  function _fireNightShiftChatHook(message) {
    try {
      require("../runtime/nightshift/runtime-wiring").nightShiftChatHook(message);
    } catch (e) {
      /* non-fatal by contract */
    }
  }

  // [debt L199 CC33] single-owner: decide whether tool definitions ride on
  // this request (only if not fully locked, OR if trusted source).
  function _collectToolsForRequest() {
    if (!ctx.toolExecutor) {
      return null;
    }
    const config = loadConfig();
    const sec = config.security || { lockedMode: true };
    // Check if current source is trusted (bypasses lock check)
    const isTrusted = ctx.toolExecutor._isTrustedSource ? ctx.toolExecutor._isTrustedSource() : false;
    // Send tool definitions only if NOT locked AND at least one tool is enabled, or request
    // is from a trusted source (owner/cron). BUG-4 fix: web_search was wrongly gated behind
    // sec.openUrls (browser-open control) — it is an API tool, available whenever
    // lockedMode=false; sec.webSearch defaults true (core capability, not a PC permission).
    const _webSearchEnabled = !sec.lockedMode && sec.webSearch !== false;
    const hasAnyToolEnabled =
      isTrusted ||
      _webSearchEnabled ||
      (!sec.lockedMode && (sec.shell || sec.fileAccess || sec.screenCapture || sec.inputControl || sec.openUrls));
    if (hasAnyToolEnabled) {
      const tools = ctx.toolExecutor.getToolDefinitions();
      logger.debug(
        "[MAIN] Sending",
        tools ? tools.length : 0,
        "tool definitions to API",
        isTrusted ? "(trusted source)" : "",
      );
      return tools;
    }
    logger.debug("[MAIN] No tools sent - locked:", sec.lockedMode, "no tools enabled");
    return null;
  }

  // [debt L199 CC33] single-owner: run the AI-requested tool calls and append
  // their summary to the response.
  async function _executeAndAppendToolCalls(result) {
    if (!(result?.toolCalls && result.toolCalls.length > 0 && ctx.toolExecutor)) {
      return;
    }
    logger.debug("[MAIN] AI requested tool calls:", result.toolCalls.length);
    const toolResults = [];
    for (const call of result.toolCalls) {
      const toolResult = await ctx.toolExecutor.executeTool(call.name, call.args);
      toolResults.push({ name: call.name, result: toolResult });
      logger.debug(
        `[MAIN] Tool ${call.name}:`,
        toolResult.success ? "SUCCESS" : `BLOCKED/FAILED: ${toolResult.error}`,
      );
    }
    // Append tool results to AI response
    let toolSummary = "\n\n";
    for (const tr of toolResults) {
      if (tr.result.blocked) {
        toolSummary += `${tr.result.error}\n`;
      } else if (tr.result.success) {
        toolSummary += `? ${tr.name}: ${tr.result.message || tr.result.stdout || "Done"}\n`;
      } else {
        toolSummary += `? ${tr.name} failed: ${tr.result.error}\n`;
      }
    }
    if (result.response) {
      result.response += toolSummary;
    } else {
      result.response = toolSummary.trim();
    }
  }

  // ChatWithAI - Direct call without queue
  async function chatWithAI(message, apiKey, model = "MiniMax-M2.5-128K", systemMessage = null, provider = null) {
    logger.debug("chatWithAI called:", { message: message?.substring(0, 20), model, provider });
    _fireNightShiftChatHook(message);
    const tools = _collectToolsForRequest();
    // API call with optional tools - pass provider for correct endpoint routing
    const result = await performAPIRequest(message, apiKey, model, systemMessage, tools, provider);
    // Wave 2: capture token usage from this direct-call path (fallback when relay unavailable)
    if (result?.usage) {
      relayState._yoyLastUsage = result.usage;
    }
    await _executeAndAppendToolCalls(result);
    return result;
  }

  function saveMemory(conversation) {
    try {
      const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
      const file = path.join(ctx.MEMORY_DIR, `conversation-${timestamp}.json`);
      fs.writeFileSync(file, JSON.stringify(conversation, null, 2));
      return { success: true, file };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  function loadMemory(limit = 10) {
    try {
      const files = fs
        .readdirSync(ctx.MEMORY_DIR)
        .filter((f) => f.endsWith(".json"))
        .sort()
        .reverse()
        .slice(0, limit);

      // W58: one corrupt memory file used to abort the whole .map, and the outer
      // catch returned [] — a single torn write made ALL memory look empty with
      // zero diagnostics. Tolerate per file and report the count.
      const loaded = [];
      let corrupt = 0;
      for (const f of files) {
        try {
          loaded.push(JSON.parse(fs.readFileSync(path.join(ctx.MEMORY_DIR, f), "utf8")));
        } catch (e) {
          corrupt++;
          // Log AT the failure site: the ratchet (W50) treats a body with no
          // logging/rethrow as a swallowed catch, and per-file context is more
          // useful than a bare count anyway.
          console.warn(`[memory] unreadable memory file ${f}: ${e.message}`);
        }
      }
      if (corrupt) {
        console.warn(`[memory] loadMemory skipped ${corrupt}/${files.length} corrupt file(s)`);
      }
      return loaded;
    } catch (e) {
      return [];
    }
  }

  function searchMemory(query) {
    try {
      const files = fs.readdirSync(ctx.MEMORY_DIR).filter((f) => f.endsWith(".json"));
      const results = [];

      // W1110-A139: mirror loadMemory's W58 tolerance here. searchMemory used to
      // skip unreadable/corrupt files in total silence, so "nothing matches the
      // query" and "every memory file is torn" were indistinguishable — the same
      // failure class W58 fixed for loadMemory but left open on this sibling path.
      let corrupt = 0;
      for (const f of files) {
        try {
          const content = fs.readFileSync(path.join(ctx.MEMORY_DIR, f), "utf8");
          if (content.toLowerCase().includes(query.toLowerCase())) {
            results.push(JSON.parse(content));
          }
        } catch (e) {
          // intentional best-effort: one bad file must not kill the search, but
          // it must leave a trace (W50 ratchet: log at the failure site).
          corrupt++;
          console.warn(`[memory] searchMemory skipped ${f}: ${e.message}`);
        }
      }
      if (corrupt) {
        console.warn(`[memory] searchMemory skipped ${corrupt}/${files.length} file(s)`);
      }
      return results;
    } catch (e) {
      console.warn(`[memory] searchMemory failed: ${e.message}`);
      return [];
    }
  }

  return { chatWithAI, saveMemory, loadMemory, searchMemory };
};
