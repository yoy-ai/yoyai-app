const logger = require("../runtime/logger.js");
// [AME C202 2026-10-22] Extracted from src/main.js C-zone (was L1219-1236) — function-ref DI, no host closure.
function initAgentRuntime(deps, aiProcessor) {
  try {
    const { AgentRuntime } = require("../ai/runtime");
    const rt = new AgentRuntime({
      loadConfig: deps.loadConfig,
      memorySystem: deps.memorySystem,
      toolExecutor: deps.toolExecutor,
      dataDir: deps.DATA_DIR,
      mainWindow: deps.mainWindow,
      aiProcessor,
    });
    logger.debug("[Main] Agent runtime initialized");
    return rt;
  } catch (e) {
    console.log("[Main] Agent runtime init error:", e.message);
    return null;
  }
}
module.exports = { initAgentRuntime };
