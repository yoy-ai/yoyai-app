/**
 * aco-emergency-reset.js — [AME C277] extracted verbatim from agent.js (_runInner phase-1, L867-895).
 * ACO safety fallback: at 95% context utilization, save WARRIOR_WAKEUP snapshot + signal trim-to-5.
 * Pattern follows C275/C276: module receives agent + acoResult + history; call-site keeps control flow.
 */
const logger = require("../logger");

function emergencyContextReset(agent, acoResult, history) {
  if (acoResult.needsReset) {
    logger.warn(`[ACO] ⚠️ EMERGENCY RESET — saving WARRIOR_WAKEUP + trimming to 5 turns (${acoResult.resetReason})`);
    try {
      if (agent._scm?.sessionBridge) {
        const snapshot = agent._scm.sessionBridge.formatAsWakeupMd(
          {
            sessionTitle: "Emergency Context Reset",
            topicCards: acoResult.topicCards || [],
            messageCount: history.length,
            userMood: "neutral",
            openQuestions: [],
            missions: [],
          },
          history,
        );
        if (snapshot && agent.dataDir) {
          const path = require("path");
          const { getPath } = require("../paths");
          const wakeupPath = path.join(getPath("memoryContext", agent.dataDir), "projects", "WARRIOR_WAKEUP.md");
          const dir = path.dirname(wakeupPath);
          if (!require("fs").existsSync(dir)) require("fs").mkdirSync(dir, { recursive: true });
          require("fs").writeFileSync(wakeupPath, snapshot, "utf8");
          logger.warn(`[ACO] WARRIOR_WAKEUP saved → next turn injects session continuity`);
        }
      }
    } catch (e) {
      logger.warn(`[ACO] WARRIOR_WAKEUP save failed: ${e.message}`);
    }
  }
}

module.exports = { emergencyContextReset };
