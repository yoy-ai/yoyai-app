// ── DCI Memory Injection ── extracted from agent.js _runInner (AME C290W, zero behaviour change) ──
// If the memory system is DCI, pull the memory message for this query to be
// injected as a SEPARATE system message before the user message. This was the
// #1 success factor (81.9% LoCoMo). Best-effort: any error -> null (never
// fatal). Same extraction pattern as ./health-injection.js (C288) and
// ./reentry-injection.js (C289).
const logger = require("../logger");
// The 15-item inject budget lives in ONE place (memory-dci-pure/turn-recall-stash.js)
// so the recall arm and this inject arm can never drift apart into two searches.
const { DCI_INJECT_LIMIT } = require("../../memory-dci-pure/turn-recall-stash");

async function getDciMemoryMsg(agent, text, isTrivial, recallOn) {
  if (!(agent.memorySystem && agent.memorySystem.isDCI)) return null;
  if (!text || text.trim().length <= 5 || isTrivial || !recallOn) return null;
  try {
    const msg = await agent.memorySystem.getMemoryMessageForQuery(text, DCI_INJECT_LIMIT);
    if (msg) {
      logger.debug(
        "[DCI:Inject] Memory message injected (" +
          (typeof msg === "string" ? msg : msg.content || "").length +
          " chars)",
      );
    }
    return msg || null;
  } catch (e) {
    logger.debug("[DCI:Inject] Non-fatal: " + e.message);
    return null;
  }
}

module.exports = { getDciMemoryMsg };
