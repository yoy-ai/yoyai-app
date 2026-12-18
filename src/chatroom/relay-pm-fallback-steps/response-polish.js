/**
 * response-polish.js — pm-fallback step (COMPLEXITY BATCH 4, queue row 8.0).
 * Verbatim core @45c8cce62 src/chatroom/relay-pm-fallback.js L221-L287.
 * Entry relay-pm-fallback.js keeps the policy if-conditions; this step owns the body.
 * Prologue destructures reuse the C61 ctx names so the core stays byte-verbatim.
 * Lineage pin: r63 G1 reassembles the zone from BATCH4-CORE markers (byte-exact).
 */
const logger = require("../../runtime/logger");

function polishAndRemember(channelName, messageData, runtimeResult) {
  // [BATCH4-CORE-START verbatim@45c8cce62:L221-L287]
        const aiName = this.config?.personality?.aiName || "AI Agent";
        let aiResponse = this._sanitizeResponse(runtimeResult.response);

        // OQE Phase 2: Assess + Polish response quality (Presentation Scorer + Polisher)
        try {
          if (this.memorySystem?.outputQualityEngine) {
            const _oqeP2 = this.memorySystem.outputQualityEngine.assessAndPolish(aiResponse, {
              query: messageData.text,
              channel: channelName,
              toolsUsed: runtimeResult.toolsUsed || [],
            });
            if (_oqeP2.changes.length > 0) {
              aiResponse = _oqeP2.text;
              logger.debug("[OQE-P2] Polish applied:", _oqeP2.changes.join(", "), "| Score:", _oqeP2.score);
            }
          }
        } catch (_oqeP2Err) {
          console.warn("[OQE-P2] Polish error:", _oqeP2Err.message);
        }

        if (this.memorySystem?.updateActiveWorkingMemory) {
          try {
            const rawText = String(messageData.text || "");
            const explicitFocusHints = {
              explicitTask:
                (rawText.match(/^(?:our task is|current task:|we are focused on)\s+(.+)$/i) || [])[1] || null,
              explicitSubtask: (rawText.match(/^(?:current subtask:|new subtask:)\s+(.+)$/i) || [])[1] || null,
              explicitBlocker: (rawText.match(/^(?:blocker:|the blocker is:?|blocked by:)\s+(.+)$/i) || [])[1] || null,
              explicitNextStep:
                (rawText.match(/^(?:next step:|the next step is:?|immediate next step:)\s+(.+)$/i) || [])[1] || null,
              explicitRelease:
                (rawText.match(
                  /^(?:the active release is|correction:\s*the active release(?: for this task)? is|active release:)\s+(.+)$/i,
                ) || [])[1] || null,
              explicitFocusText:
                (rawText.match(
                  /^(?:right now we are focused on|we are reviewing|now let['']s focus on|use)\s+(.+)$/i,
                ) || [])[1] || null,
            };
            const inferredPatch = this.memorySystem.inferWorkingMemoryPatch
              ? this.memorySystem.inferWorkingMemoryPatch(messageData.text || "", {
                  attachments: messageData.attachments || [],
                  recentAssetHandles: this.recentAssetHandles || [],
                  source: channelName,
                  sessionId: this.sessionManager?.getStatus?.().sessionId || "chatroom",
                  currentTask: this.sessionManager?.getCurrentTask?.() || null,
                  runtimeTask: runtimeResult?.task || null,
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
            logger.debug("[Chatroom] Active working memory update error (runtime path):", e.message);
          }
        }

        // PERF FIX: fire-and-forget — do not block sending response to user
        if (this.memorySystem?.saveConversation) {
          this.memorySystem
            .saveConversation(channelName, messageData.text, aiResponse)
            .catch((e) => logger.debug("[Chatroom] Memory save error (runtime path):", e.message));
        }
  // [BATCH4-CORE-END]
  return { aiName, aiResponse };
}

module.exports = { polishAndRemember };
