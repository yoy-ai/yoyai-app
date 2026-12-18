/** V6 P2 archive priming helper. */
const hp = require("./history-projection");
const logger = require("../logger");

function primeArchiveContext(agentLike, cleanHistory, budgetTokens, opts = {}) {
  try {
    if (!agentLike?.dataDir || !hp.isProjectionEnabled()) return null;
    const tid = String(agentLike._activeTopicId || agentLike._topicId || opts.topicId || "").trim();
    if (!tid) return null;
    const topicsRoot = opts.topicsRoot || require("../paths").getPath("topics", agentLike.dataDir);
    const rows = hp.readArchive(topicsRoot, tid);
    const liveCount = Array.isArray(cleanHistory) ? cleanHistory.length : 0;
    const overflow = rows.length - (liveCount + (Number.isInteger(opts.overlapBuffer) ? opts.overlapBuffer : 5));
    if (overflow <= 0) return null;
    const proj = hp.project(rows.slice(0, overflow), Number(budgetTokens) > 0 ? Number(budgetTokens) : 60_000);
    const messages = hp.toMessages(proj);
    if (!messages.length) return null;
    logger.debug(`[V6/prime] topic=${tid} archive=${rows.length} live=${liveCount} add=${messages.length}`);
    return messages;
  } catch (e) {
    logger.debug(`[V6/prime] skipped: ${e?.message || e}`);
    return null;
  }
}

module.exports = { primeArchiveContext };
