// engine-tool-methods.js - tool-execution family split from engine.js (AME C635)
// 3 methods via prototype-wiring mixin (house style cf. C32 yoy-link-device-methods):
// _sanitizeToolResultForModel / _executeTool / _getAvailableTools.
// Bodies byte-verbatim from engine.js @ 42b304c97 (L646-765); only signature lines
// adapted to assignment form. logger is the only module dep.

const logger = require("../runtime/logger.js");

function applyEngineToolMethods(AIEngine) {
  AIEngine.prototype._sanitizeToolResultForModel = function (toolName, result) {
    const safe = result && typeof result === "object" ? JSON.parse(JSON.stringify(result)) : result;

    if (safe && typeof safe === "object" && toolName === "generate_image") {
      const hadImageUrl = typeof safe.imageUrl === "string" && safe.imageUrl.length > 0;
      const fileRef = safe.filePath || safe.fileUrl || safe.localPath || null;
      const shortMsg =
        safe.message && typeof safe.message === "string"
          ? safe.message
              .replace(/!\[Generated Image\]\([^)]*\)/g, "[Generated image attached in YOY chat]")
              .slice(0, 500)
          : "Generated image attached in YOY chat.";
      delete safe.imageUrl;
      safe.message = shortMsg;
      safe.modelSafeSummary = {
        generated: !!safe.success,
        deliveredInChat: hadImageUrl,
        fileRef,
      };
    }

    return safe;
  };

  AIEngine.prototype._executeTool = async function (toolName, args, toolCallLog) {
    const startTime = Date.now();

    this.telemetry.logEvent(
      "tool_called",
      {
        toolName,
        argsSummary: Object.keys(args || {}),
        securityState: this.securityConfig?.lockedMode ? "locked" : "unlocked",
      },
      { process: "tool-executor" },
    );
    if (this.onToolCall) this.onToolCall(toolName, args);

    let result = { error: "Tool executor not available" };

    if (this.toolExecutor) {
      try {
        const execFn = this.toolExecutor.executeTool || this.toolExecutor.execute;
        const toolPromise = execFn.call(this.toolExecutor, toolName, args);
        // Slow tools need extended timeouts — media gen (2-5 min queues), deep research,
        // document creation with embedded charts, browser automation, planning.
        const SLOW_TOOLS = new Set([
          "generate_video",
          "edit_video",
          "generate_image",
          "edit_image",
          "generate_music",
          "research_topic",
          "create_document",
          "create_pdf",
          "create_spreadsheet",
          "web_navigate",
          "web_click",
          "web_type",
          "web_screenshot",
          "plan_project",
          "generate_video",
          "edit_image",
          "create_diagram",
          "create_diagram_drawio",
          "open_url",
          "web_search",
          "desktop_agent",
          "use_app",
          "automate_browser",
        ]);
        const toolTimeoutMs = SLOW_TOOLS.has(toolName) ? 360000 : 60000;
        const timeoutPromise = new Promise((_, reject) =>
          setTimeout(() => reject(new Error(`Tool timed out (${toolTimeoutMs / 1000}s)`)), toolTimeoutMs),
        );
        result = await Promise.race([toolPromise, timeoutPromise]);
      } catch (e) {
        result = { success: false, error: e.message || "Tool execution failed" };
      }
    }

    const durationMs = Date.now() - startTime;
    const modelSafeResult = this._sanitizeToolResultForModel(toolName, result);
    toolCallLog.push({ tool: toolName, args, result, modelSafeResult, durationMs, timestamp: Date.now() });

    this.telemetry.logEvent(
      "tool_result_received",
      {
        toolName,
        resultType: result?.error ? "error" : result?.success ? "success" : typeof result,
        success: !!result?.success,
        outputSummary: result?.message || result?.error || null,
        durationMs,
      },
      { process: "tool-executor", status: result?.success ? "success" : "fail" },
    );
    if (this.onToolResult) this.onToolResult(toolName, result, durationMs);

    logger.debug(`[Engine] Tool ${toolName}: ${durationMs}ms — ${JSON.stringify(modelSafeResult).substring(0, 100)}`);
    return { raw: result, modelSafe: modelSafeResult };
  };

  AIEngine.prototype._getAvailableTools = function () {
    if (!this.toolExecutor) return [];

    try {
      if (typeof this.toolExecutor.getEnabledToolDefinitions === "function") {
        return this.toolExecutor.getEnabledToolDefinitions() || [];
      }
      if (typeof this.toolExecutor.getToolDefinitions === "function") {
        return this.toolExecutor.getToolDefinitions() || [];
      }
      if (typeof this.toolExecutor.getAvailableTools === "function") {
        return this.toolExecutor.getAvailableTools() || [];
      }
    } catch (e) {
      logger.debug("[Engine] Tool definitions error:", e.message);
    }
    return [];
  };
}

module.exports = { applyEngineToolMethods };
