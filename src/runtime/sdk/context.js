/**
 * YOY SDK Runtime — Context Assembler (thin shell)
 * buildSystemPrompt now lives in ./system-prompt-builder.js (C265 P2 knife —
 * 71,304B body + closure head moved verbatim). This file keeps the EXACT
 * module.exports surface agents and tests pin: buildSystemPrompt /
 * buildMessages / isNewSession / cache + section builders, all re-exported.
 * buildMessages lives in ./build-messages.js (C264 P1 knife).
 */

const { buildMessages } = require("./build-messages.js"); // [C264 P1 knife]
const spb = require("./system-prompt-builder.js"); // [C265 P2 knife]
const {
  buildSystemPrompt, _flushSystemPromptCache,
  _hdrSection, _relationshipSection, _emotionalSection, _projectSection,
  _missionSection, _dailySections, _recentFilesSection, _memoryRecallBlock,
} = spb;

// isNewSession kept local (zero closure deps — timestamp math only)

function isNewSession(history = []) {
  if (!history || history.length === 0) return false;
  const last = history[history.length - 1];
  if (!last?.timestamp) return false;

  const lastTime = new Date(last.timestamp).getTime();
  const now = Date.now();
  const gapMs = now - lastTime;
  const gapHours = gapMs / (1000 * 60 * 60);

  const lastDate = new Date(lastTime).toDateString();
  const todayDate = new Date(now).toDateString();

  return gapHours > 4 || lastDate !== todayDate;
}

module.exports = {
  _flushSystemPromptCache,
  buildSystemPrompt,
  buildMessages,
  isNewSession,
  // [P1-B] shared per-turn section builders — exported for tests + future callers
  _hdrSection,
  _relationshipSection,
  _emotionalSection,
  _projectSection,
  _missionSection,
  _dailySections,
  _recentFilesSection,
  _memoryRecallBlock, // [W1110-A106] pinned by a106-memory-recall-cache-parity
  // [Wave 4 Cleanup] Removed: distillDropped, shouldDistill — L4 handles all compression
  // V2.2: HISTORY_BUDGET and MAX_TURNS removed — ACO owns the budget
};
