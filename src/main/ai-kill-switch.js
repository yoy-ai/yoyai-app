const logger = require("../runtime/logger.js");
// AI Kill Switch — FAIL-SAFE: Boss can disable AI remotely.
// Extracted from src/main.js [AME C440]; single owner of the aiEnabled flag.
// Body verbatim; console.log diagnostics kept byte-identical.

function createAiKillSwitch({ loadConfig } = {}) {
  let aiEnabled = true; // Default: enabled

  // Load kill switch from config
  function loadKillSwitch() {
    try {
      const config = loadConfig();
      aiEnabled = config.aiEnabled !== false;
      logger.debug("AI Enabled:", aiEnabled);
    } catch (e) {
      console.log("Kill switch load error:", e);
      aiEnabled = true; // Default to enabled
    }
  }

  return {
    loadKillSwitch,
    get aiEnabled() {
      return aiEnabled;
    },
    set aiEnabled(v) {
      aiEnabled = v;
    },
  };
}

module.exports = { createAiKillSwitch };
