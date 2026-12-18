// ── AME Re-entry Protocol injection ── extracted from agent.js _runInner (AME C289, zero behaviour change) ──
// A fresh, stateless session resumes the active mission with ZERO cold-start
// drift: reads the durable MissionStore ledger (G1) + cursor, compiles a
// compact brief. Best-effort: any error → "" (never fatal). Lazy require stays
// INSIDE the function so no top-level circular dep is introduced (matches the
// original inline require). Same pattern as ./health-injection.js (C288) —
// caller appends AFTER buildSystemPrompt so the 3-min prompt cache stays valid.
const logger = require("../logger");

function getReentryInjectionBrief(dataDir) {
  try {
    const { getReentryInjection } = require("../ame/reentry-inject");
    const _reentry = getReentryInjection(dataDir);
    if (_reentry && _reentry.injection) {
      logger.info(`[AME] Re-entry brief injected (${_reentry.injection.length} chars, gate=${_reentry.gate.gate})`);
      return _reentry.injection;
    }
  } catch (e) {
    logger.debug(`[AME] Re-entry injection skipped: ${e.message}`);
  }
  return "";
}

module.exports = { getReentryInjectionBrief };
