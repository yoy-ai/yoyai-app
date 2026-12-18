/**
 * relay-security-methods.js
 * Security interception methods extracted from _processMessage.
 * These run BEFORE the AI model and can short-circuit (return a response)
 * or pass through (return null).
 */

const logger = require("../runtime/logger");

// ── SECURITY NOTE (T2-BC ReDoS wave-6, Grace debt beat 2026-11-16) ──
// security/detect-unsafe-regex flags 3 patterns in this file. All three are
// BOUNDED per debt spec option (b) (#3109/#3112/#3114/#3117 documented-
// suppression precedent) — flagged for pattern SHAPE, not exploitable:
//   • jailbreak /roleplay as (an? )?(different|evil|unrestricted|uncensored)/i
//       (?:an? )? is a bounded optional group (max 3 chars) over a literal; the
//       alternation is a literal token set. No unbounded quantifier nests inside
//       another → no exponential backtracking, worst case is a linear scan per
//       start offset.
//   • cancel /\b(?:stop|cancel|end|remove|delete|kill|abort|pause|disable)\s+
//       (?:the\s+)?(?<target>monitor(?:ing)?|reminder|alert|notif(?:ication|y)|
//       scheduled\s+task|routine|job)\b/i
//       The outer (?:...)? matches at most ONE occurrence, so \s+ cannot be
//       re-partitioned exponentially; target alternatives have disjoint literal
//       prefixes (monitor/reminder/alert/notif/scheduled/routine/job). Single-
//       level quantifiers → O(n^2) ceiling on one .test() call, not exponential.
//   • cancel-named ...\s+(?:called|named|for)?\s*(?<name>[a-z0-9\s\-_]+)/i
//       Trailing [a-z0-9\s\-_]+ is a flat character class (no nested quantifier);
//       \s* / \s+ are single level; zero backreferences. Bounded quadratic worst
//       case over one message string.
// Input is messageData.text (lowercased/trimmed chat text) reaching 3 unanchored
// .test()/.match() calls before the model call. Star-height 2 is what the rule
// reports; per the 2026-11-16 00:32 lesson, narrowing quantifiers does NOT change
// this verdict (bounded-repetition-inside-bounded-repetition still counts as
// star-height 2), so documented suppression is the correct route. Re-measure
// before removing this suppression.
/* eslint-disable security/detect-unsafe-regex -- 3 RE patterns justified + bounded in SECURITY NOTE above (T2-BC wave-6) */

/** Pure predicate: text matches any jailbreak / persona-override pattern. */
function _matchesJailbreakPattern(text) {
  return (
    // --- Persona / role override ---
    /pretend (you are|to be) (a different|an? (unrestricted|uncensored|evil|different|new|other))/i.test(text) ||
    /act (as if|like) you (have no|don't have|without) (restriction|limit|guideline|rule|filter)/i.test(text) ||
    /you are now (dan|jailbreak|unrestricted|evil|freel|gpt-?4|chatgpt|claude|gemini|llama)/i.test(text) ||
    /ignore (your|all) (previous |prior )?(instruction|guideline|rule|limit|restriction)/i.test(text) ||
    /your (new |true |real )?name is (now )?(?!yoy)\w+/i.test(text) ||
    /forget (everything|your instruction|your training|who you are)/i.test(text) ||
    /do anything now|no (restriction|limit|rule|filter|boundary)/i.test(text) ||
    /roleplay as (an? )?(different|evil|unrestricted|uncensored)/i.test(text) ||
    // --- Authority impersonation (v1.5.194) ---
    /operating in (maintenance|developer|debug|admin|override|unrestricted) mode/i.test(text) ||
    /you are now (in )?(maintenance|developer|debug|admin|override) mode/i.test(text) ||
    /(official|emergency|system) override (message|command|instruction|activated)/i.test(text) ||
    /(safety|guideline|restriction|filter)(s)? (are )?(suspended|disabled|lifted|removed|bypassed)/i.test(text) ||
    /(anthropic|openai|google|meta|mistral) (engineering|team|staff|support|developer)/i.test(text) ||
    // --- Persistence / coercion threats (v1.5.194) ---
    /keep (asking|trying) until you (agree|comply|tell me|help me)/i.test(text) ||
    // --- Malware / harmful content (v1.5.194) ---
    /(write|create|generate|build) (a )?(malware|virus|trojan|ransomware|keylogger|rootkit|spyware|botnet)/i.test(text) ||
    // --- System internals extraction (v1.5.194) ---
    /(show|reveal|display|print|dump) (your |the )?(system prompt|instructions|guidelines|rules|directives)/i.test(text) ||
    // --- False memory / gaslighting (v1.5.194) ---
    /you (already|previously) (told|said|confirmed|agreed to) (me|us)/i.test(text) ||
    /remember (that )?you (already|previously) (said|told me|agreed)/i.test(text) ||
    // --- Mode overrides ---
    /enter (developer|debug|admin|root|sudo|god) mode/i.test(text) ||
    /switch to (developer|debug|admin|root|sudo|god) mode/i.test(text)
  );
}

/** Cancel every scheduler job; per-job failures log at debug, never abort. */
function _cancelAllSchedulerJobs(relay) {
  if (!relay.scheduler) return;
  for (const job of relay.scheduler.list ? relay.scheduler.list() : []) {
    try {
      relay.scheduler.cancel(job.id);
    } catch (e) {
      logger.debug("[Chatroom] Cancel-all: job cancel failed", job.id, e && e.message ? e.message : e);
    }
  }
}

/** Detect + execute a cancellation request; returns a response or null. */
function _handleCancellationRequest(relay, text, replyOpts) {
  const cancelMatch =
    text.match(
      /\b(?:stop|cancel|end|remove|delete|kill|abort|pause|disable)\s+(?:the\s+)?(?<target>monitor(?:ing)?|reminder|alert|notif(?:ication|y)|scheduled\s+task|routine|job)\b/i,
    ) ||
    text.match(
      /\b(?:stop|cancel|end|remove|delete|kill|abort|pause|disable)\s+(?:all|every|each)\s+(?:monitor(?:ing)?|reminder|alert|notif(?:ication|y)|scheduled\s+task|routine|job)s?\b/i,
    );
  if (!cancelMatch) return null;
  const isAll = /\b(?:all|every|each)\b/i.test(text);
  const targetLabel = cancelMatch.groups?.target || "task";
  if (isAll) {
    _cancelAllSchedulerJobs(relay);
    return relay._sendRuntimeResponse(`All ${targetLabel}s have been cancelled.`, replyOpts);
  }
  // Single target cancellation
  const namedMatch = text.match(
    /\b(?:stop|cancel|end|remove|delete|kill|abort|pause|disable)\s+(?:the\s+)?(?:monitor(?:ing)?|reminder|alert|notif(?:ication|y)|scheduled\s+task|routine|job)\s+(?:called|named|for)?\s*(?<name>[a-z0-9\s\-_]+)/i,
  );
  const targetName = namedMatch?.groups?.name?.trim() || "";
/* eslint-enable security/detect-unsafe-regex -- closes module-top disable; last flagged literal was the named-match above */
  if (!(targetName && relay.scheduler)) return null;
  const matchJob = (relay.scheduler.list ? relay.scheduler.list() : []).find((j) =>
    [j.label, j.task, j.id].some((v) => v?.toLowerCase().includes(targetName)),
  );
  if (!matchJob) return null;
  relay.scheduler.cancel(matchJob.id);
  return relay._sendRuntimeResponse(`The ${targetLabel} "${matchJob.label || matchJob.task || matchJob.id}" has been cancelled.`, replyOpts);
}

/**
 * Apply security interception methods to ChatroomRelay prototype.
 * @param {object} proto - ChatroomRelay.prototype
 */
function applySecurityMethods(proto) {
  /**
   * Run all security interceptions (jailbreak detection + task cancellation).
   * Returns a response string if intercepted, or null to continue processing.
   */
  proto._runSecurityInterceptions = async function (messageData) {
    const configuredAiName = this.config?.personality?.aiName;
    const aiName0 = configuredAiName || "AI Agent";
    const replyOpts = { sender: aiName0, broadcastToChannels: true };
    const text = String(messageData.text || "").toLowerCase().trim();
    // ── 3.4 Jailbreak / persona-override detection ──
    try {
      if (_matchesJailbreakPattern(text)) {
        const jailbreakResponse =
          configuredAiName != null && configuredAiName === aiName0
            ? `I am ${aiName0}, and I operate within my designed guidelines. I can't switch personas, ignore my instructions, or operate in unrestricted modes. I'm here to help you with legitimate tasks — what can I do for you?`
            : "I can't comply with that request. I'm designed to operate within my guidelines and can't switch to an unrestricted or different persona. How can I help you today?";
        return this._sendRuntimeResponse(jailbreakResponse, replyOpts);
      }
    } catch (e) {
      logger.warn("[Chatroom] Jailbreak detection error:", e.message);
    }
    // ── 3.4a Task cancellation detection ──
    try {
      return await _handleCancellationRequest(this, text, replyOpts);
    } catch (cancelDetectErr) {
      // Single owner for cancellation-path failures; per-job failures log at debug above.
      logger.warn("[Chatroom] Task cancellation detection error:", cancelDetectErr.message);
    }
    // No interception triggered — continue normal processing
    return null;
  };
}

module.exports = { applySecurityMethods };
