/**
 * relay-pm-intercept.js
 * Z1 gate intercept chain extracted from _processMessage (AME C57 warm-up knife).
 *
 * Byte-verbatim migration of relay.js L3100-3144 @ git pin 180df06f
 * (45 lines / 2,535B / sha256 0cc3f7a95c53e475…):
 *   1. v1.5.151 recently-mentioned filename tracking (filePattern match)
 *   2. Security interception delegate (_runSecurityInterceptions —
 *      early-return contract: non-undefined result short-circuits
 *      _processMessage BEFORE the Z2 mega try, exactly like the old inline
 *      `if (_secResult) return _secResult;`)
 *   3. Semantic intercept detection (_semanticContextHint assignment)
 *
 * State-passing contract (split spec red line 1): the zone mutates two
 * _processMessage closure locals — msgText (read-only) and
 * _semanticContextHint (write). They cross the seam via ctx object:
 *   ctx = { msgText, _semanticContextHint }  — hint read back by the caller.
 *
 * Family pattern: applyPmInterceptMethods(proto) mixin, wired at relay.js
 * bottom apply block (after applyAttachmentMethods).
 */

const logger = require("../runtime/logger");
const SemanticInterceptDetector = require("../runtime/sdk/semantic-intercept-detector");

/**
 * Apply Z1 gate intercept chain to ChatroomRelay prototype.
 * @param {object} proto - ChatroomRelay.prototype
 */
function applyPmInterceptMethods(proto) {
  /**
   * Gate intercept chain: filename tracking → security → semantic detect.
   * Returns a response string if intercepted (early exit), undefined to
   * continue processing (fall-through contract — spec migration mechanism).
   * @param {string} channelName
   * @param {object} messageData
   * @param {{msgText: string, _semanticContextHint: (string|null)}}} ctx
   */
  proto._pmGateInterceptChain = async function (channelName, messageData, ctx) {
    const msgText = ctx.msgText;
    let _semanticContextHint = ctx._semanticContextHint;
    // v1.5.151: Extract and track recently mentioned filenames for type-label resolution
    // Note: msgText already defined above (line 685) as: const msgText = (messageData.text || '').trim();
    const filePattern = /\b[\w-]+\.(pdf|xlsx|xls|docx|doc|png|jpg|jpeg|csv)\b/gi;
    const extractedFiles = msgText.match(filePattern) || [];
    if (extractedFiles.length > 0) {
      this.recentlyMentionedFiles = [...new Set([...extractedFiles, ...this.recentlyMentionedFiles])].slice(0, 20);
      logger.debug(`[Chatroom] Tracked recently mentioned files: ${this.recentlyMentionedFiles.join(", ")}`);
    }

    // Security interceptions (jailbreak + task cancellation) — extracted to relay-security-methods.js
    {
      const _secResult = await this._runSecurityInterceptions(messageData);
      if (_secResult) return _secResult;
    }

    // 3.4c Ambiguous pronoun detection (D5) — REMOVED (Boss directive May 2026)
    // LLM handles ambiguous pronouns naturally via context. Regex was too narrow and
    // produced false positives on valid sentences with mixed pronouns.

    // 3.5 Identity interception — REMOVED (Boss directive May 2026)
    // Hardcoded answer blocked custom personalities. LLM handles "who made you"
    // from system prompt, which respects each instance's custom name/personality.

    // 3.6 Semantic intercept — REWORKED (Boss directive May 2026)
    // No longer short-circuits with stale cached state (was causing "No next step defined yet").
    // Now: detects state queries → injects detected state as context into the LLM message.
    // The LLM answers with current personality + full context, not a cached template.
    _semanticContextHint = null; // re-assign (declared at top of _processMessage)
    try {
      const config = this.config || {};
      const useSemantic = config.interception?.useSemantic !== false;
      if (useSemantic) {
        // Category B (security) — still active and useful
        const detectResult = await SemanticInterceptDetector.detectSemanticIntercept(messageData.text, {
          embeddingService: this.memorySystem?.embeddingService,
          config: config,
        });
        if (detectResult) {
          _semanticContextHint = detectResult.response || null;
          logger.debug("[Chatroom] Semantic intercept: detected — injecting context into LLM");
        }
      }
    } catch (semanticInterceptErr) {
      console.warn("[Chatroom] Semantic intercept error (falling through to model):", semanticInterceptErr.message);
    }
    ctx._semanticContextHint = _semanticContextHint;
    // fall-through: undefined = continue into Z2 pipeline (delegate contract)
  };
}

module.exports = { applyPmInterceptMethods };
