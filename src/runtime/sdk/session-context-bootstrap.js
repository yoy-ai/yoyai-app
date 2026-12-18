/**
 * session-context-bootstrap.js — [AME C276] extracted verbatim from agent.js L843-L858.
 * §3 Build context: fresh-session detection + stale topic-card clear + P2 memoryLoader
 * fire-and-forget (never blocks a turn). Returns freshSession boolean for downstream
 * gates (graduatedSummarizer / buildMessages fresh-session branches).
 */

const logger = require("../logger");

function bootstrapSessionContext(agent, history) {
  const { isNewSession } = require("./context");
  const freshSession = isNewSession(history);

  // v29 fix: Clear stale topic cards from ingestion when starting a fresh QA session
  if (freshSession) {
    agent._topicCards = [];
  }
  // Phase 2 — load relevant memories at session start (fire-and-forget, non-blocking)
  if (freshSession && agent._p2) {
    setImmediate(() =>
      agent._p2.memoryLoader
        .loadSessionStart()
        .catch((e) => logger.debug("[SDK:Agent] memoryLoader error:", e.message)),
    );
  }

  return freshSession;
}

module.exports = { bootstrapSessionContext };
