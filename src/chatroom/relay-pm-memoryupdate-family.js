/**
 * relay-pm-memoryupdate-family.js - AME C653 knife (Lane 1 chatroom)
 *
 * WHAT MOVED
 * ----------
 * Working-memory update + conversation-save band, byte-verbatim zero-dedent
 * from relay-pm-pipeline.js pre-cut L471-L516 (46L / 2417B, sha256 be93f5c8a5e8d487).
 * Sole reads: messageData.text/.attachments, channelName, aiResponse, and
 * this.{memorySystem, sessionManager, recentAssetHandles}; logger via module
 * require. No ctx locals (no _requestHistoryRef/_requestTopicId/
 * _cleanedUserText) — verified by r62 G6 census (counts unchanged).
 * saveConversation stays fire-and-forget (.catch, un-awaited) exactly as in
 * the host band; working-memory block keeps its swallow-catch (debug log).
 *
 * Seam in host: 2 lines (banner comment + this._pmUpdateWorkingMemory call),
 * applied after the C652 errorhumanize sibling. Guard suites: r62 re-pin
 * (G1 zone 541L / 26600B / sha16 3a3cacc5ae9010e1; G5 part 30345B / 615L).
 */

"use strict";

const logger = require("../runtime/logger");

function applyPmMemoryupdateFamilyMethods(proto) {
  // [AME C653] pre-cut relay-pm-pipeline.js L471-L516, byte-verbatim, zero-dedent
  proto._pmUpdateWorkingMemory = function (channelName, messageData, aiResponse) {
    // 5. Update Active Working Memory + save conversation to Memory System
    if (this.memorySystem?.updateActiveWorkingMemory) {
      try {
        const rawText = String(messageData.text || "");
        const explicitFocusHints = {
          explicitTask: (rawText.match(/^(?:our task is|current task:|we are focused on)\s+(.+)$/i) || [])[1] || null,
          explicitSubtask: (rawText.match(/^(?:current subtask:|new subtask:)\s+(.+)$/i) || [])[1] || null,
          explicitBlocker: (rawText.match(/^(?:blocker:|the blocker is:?|blocked by:)\s+(.+)$/i) || [])[1] || null,
          explicitNextStep:
            (rawText.match(/^(?:next step:|the next step is:?|immediate next step:)\s+(.+)$/i) || [])[1] || null,
          explicitRelease:
            (rawText.match(
              /^(?:the active release is|correction:\s*the active release(?: for this task)? is|active release:)\s+(.+)$/i,
            ) || [])[1] || null,
          explicitFocusText:
            (rawText.match(/^(?:right now we are focused on|we are reviewing|now let['']s focus on|use)\s+(.+)$/i) ||
              [])[1] || null,
        };
        const inferredPatch = this.memorySystem.inferWorkingMemoryPatch
          ? this.memorySystem.inferWorkingMemoryPatch(messageData.text || "", {
              attachments: messageData.attachments || [],
              recentAssetHandles: this.recentAssetHandles || [],
              source: channelName,
              sessionId: this.sessionManager?.getStatus?.().sessionId || "chatroom",
              currentTask: this.sessionManager?.getCurrentTask?.() || null,
              ...explicitFocusHints,
            })
          : {};
        this.memorySystem.updateActiveWorkingMemory({
          ...inferredPatch,
          latestAssistantResponse: aiResponse || "",
          source: channelName,
          sessionId: this.sessionManager?.getStatus?.().sessionId || "chatroom",
        });
      } catch (e) {
        logger.debug("[Chatroom] Active working memory update error:", e.message);
      }
    }

    // PERF FIX: fire-and-forget — do not block sending response to user
    if (this.memorySystem?.saveConversation) {
      this.memorySystem
        .saveConversation(channelName, messageData.text, aiResponse)
        .catch((e) => logger.debug("[Chatroom] Memory save error:", e.message));
      logger.debug("[Chatroom] Conversation save triggered (non-blocking)");
    }
  };
}

module.exports = { applyPmMemoryupdateFamilyMethods };
