// ── NerveBus health prompt injection ── extracted from agent.js _runInner (AME C288, zero behaviour change) ──
// Pulls the health snapshot prompt suffix from nerve-endpoints. Best-effort:
// any error → "" (never fatal). Lazy require stays INSIDE the function so no
// top-level circular dep is introduced (matches the original inline require).
// Same pattern as ./user-prefs-injection.js (C285) — caller appends AFTER
// buildSystemPrompt so the 3-min prompt cache stays valid.
const logger = require("../logger");

function getHealthInjection() {
  try {
    const { getHealthPromptInjection } = require("../../chatroom/nerve-endpoints");
    const _healthInject = getHealthPromptInjection();
    if (_healthInject) {
      logger.info(`[NerveBus] Health injected into prompt (${_healthInject.length} chars)`);
      return _healthInject;
    }
  } catch (e) {
    logger.debug(`[NerveBus] Health injection skipped: ${e.message}`);
  }
  return "";
}

module.exports = { getHealthInjection };
