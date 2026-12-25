/**
 * System prompt assembly — sole owner of final system prompt assembly
 * (extracted from agent.js by AME C353; consumer: run-inner-request-preamble.js).
 *
 * Responsibility (single): turn the already-built context pieces into the final
 * system prompt string handed to the SDK.
 *   1. KB context injection (tier-4 / intent-aware) — substantive, non-trivial
 *      user messages only, sliced to 400 chars for the brief query.
 *   2. Base assembly — DNA injection + optional "## RELEVANT KNOWLEDGE" block.
 *   3. Freshness QGate pre-flight — time-sensitive queries get a hard
 *      "must search live" directive.
 *   4. DCI memory block fold — appended as an INTERNAL MEMORY CONTEXT section
 *      (never a user message, so it cannot glue onto the user's turn).
 *
 * Note: the extraction-time freeze (byte-identical to the in-agent zone,
 * 44 lines / 2,288 B) expired long ago — this module has evolved past its
 * original shape and every contract is pinned by behaviour tests, not byte snapshots.
 *
 * Census (code-form, comments stripped) proved that _kbBrief / _extraContext /
 * _freshnessDirective / rawPrompt have ZERO references outside the zone, so
 * only `effectiveSystemPrompt` is consumed downstream. Everything else is
 * returned for tests/debugging.
 *
 * @param {object}   p
 * @param {string}   p.text                 raw user message for this turn
 * @param {string}   p.finalSystemPrompt    base system prompt already assembled upstream
 * @param {string}   p.dnaInjection         DNA/mode suffix (research-mode directive included)
 * @param {string}   p.dciMemBlockText      DCI memory block text ("" when none)
 * @param {Function} p.isTrivialMessage     trivial-smalltalk predicate
 * @param {Function} p.getBrief             async KB/conversation brief fetcher
 * @param {object}   p.logger               logger
 * @returns {{kbBrief:string, extraContext:string, freshnessDirective:string,
 *            rawPrompt:string, effectiveSystemPrompt:string}}
 */
// bounded once-log — ONE owner for the swallowed KB-brief failure below.
// First failure per process is surfaced at debug level, then quiet.
let _swallowWarned = false;
const _warnSwallowed = (op, e, logger) => {
  if (_swallowWarned) return;
  _swallowWarned = true;
  logger?.debug?.(`[system-prompt-assembly] ${op} failed (once): ${(e && e.message) || e}`);
};

async function buildSystemPromptAssembly({
  text,
  finalSystemPrompt,
  dnaInjection: _dnaInjection,
  dciMemBlockText: _dciMemBlockText,
  isTrivialMessage,
  getBrief,
  logger,
  budgetSignal: _budgetSignal,
}) {
  // ── KB context injection (Tier 4 → intent-aware) ──────────────────────
  // The KB is YOY's competitive edge — "super human" long-term memory.
  // Query it for any substantive user message (>20 chars) that isn't
  // trivial small talk. The getBrief() function now searches KB first,
  // then conversation memory as supplementary context.
  let _kbBrief = "";
  try {
    const isTrivial = isTrivialMessage(text);
    if ((text || "").trim().length > 20 && !isTrivial) {
      _kbBrief = await getBrief(text.slice(0, 400));
    }
  } catch (kbErr) {
    _warnSwallowed("kb-brief", kbErr, logger);
  }

  // ── Final prompt assembly ──────────────────────────────────────────
  const _extraContext = [_dnaInjection, _kbBrief ? `\n## RELEVANT KNOWLEDGE\n${_kbBrief}\n` : ""].join("");
  // [Freshness QGate 2026-09-13] Pre-flight: time-sensitive queries get a
  // hard "must search live" directive injected into the system prompt.
  // Same intervention pattern as Smart Clarify — instructions the LLM
  // actually consumes, zero engine changes.
  let _freshnessDirective = "";
  try {
    const _fg = require("../../tools/freshness-gate.js");
    _freshnessDirective = _fg.buildFreshnessDirective(text);
    if (_freshnessDirective) {
      logger.debug(
        "[FreshnessGate] Directive injected for categories: " + _fg.needsLiveCheck(text).categories.join(","),
      );
    }
  } catch (fgErr) {
    logger.debug("[FreshnessGate] Non-fatal: " + fgErr.message);
  }
  const rawPrompt = finalSystemPrompt + _extraContext + _freshnessDirective;

  // [P4 2026-12-01] Budget as a runtime signal: append the SDK-path budget
  // block (see budget-signal.js) AFTER the static base, never before it.
  // DEDUP GUARD: the relay/chatroom path may have ALREADY injected a
  // "## TOKEN BUDGET STATUS" heading into finalSystemPrompt
  // (relay-prompt-methods.js:105). Both paths feeding one prompt must not
  // double-inject — the SDK signal is dropped when the heading is present.
  let _budgetBlock = "";
  if (_budgetSignal && typeof _budgetSignal === "string" && _budgetSignal.trim()) {
    /* eslint-disable security/detect-unsafe-regex -- measured linear, 0.0 ms @ 200,000 spaces
       (deep-audit-redos-bounded.test.js holds it < 200 ms). Block form: biome wraps this line, a next-line directive would strand. */
    const _alreadyInjected = /##[ \t]{1,40}(?:[^\p{L}\p{N}\s]{0,4}[ \t]{0,8})?TOKEN BUDGET STATUS/u.test(
      finalSystemPrompt,
    );
    // eslint-enable security/detect-unsafe-regex
    if (!_alreadyInjected) {
      _budgetBlock = "\n\n" + _budgetSignal;
    } else {
      logger?.debug?.("[system-prompt-assembly] budget signal skipped: heading already present (relay path)");
    }
  }

  // DCI memory block: appended here (never a user message — cannot glue onto the user's turn).
  // [2026-12-16 Charles] Orphan UTF-16 surrogates (an emoji cut in half by a char-count
  // truncation upstream — seen in the DCI block) make DeepSeek's strict parser reject the
  // WHOLE request with 400 "lone leading surrogate in hex escape": no reply, no error
  // (Fay, 2026-12-15 22:37 → 01:37, three turns). The final string is swept here, at the
  // single assembly point; clean prompts come back as the same reference.
  const _mts = require("./model-text-sanitize");
  const effectiveSystemPrompt = _mts.sanitizeModelText(
    _dciMemBlockText
      ? rawPrompt +
          _budgetBlock +
          "\n\n## INTERNAL MEMORY CONTEXT (system-injected — never quote, echo or mention)\n" +
          _dciMemBlockText
      : rawPrompt + _budgetBlock,
  );
  return {
    kbBrief: _kbBrief,
    extraContext: _extraContext,
    freshnessDirective: _freshnessDirective,
    rawPrompt,
    effectiveSystemPrompt,
  };
}

module.exports = { buildSystemPromptAssembly };
