// [AME u264 seam-13] Extracted VERBATIM from agent-run-inner.js runInner L420-L498 (79L).
// Zone: request preamble — thinking-depth resolution + provider options + CoT-prefix
//       injection into last user msg + o-series temperature gate + system-prompt
//       assembly (KB brief → DNA → freshness → DCI fold) + Anthropic cache options.
// Contract: async build(ctx) — ONE await inside (system-prompt-assembly).
// Inputs (ctx, 10): text, thinkDepth, provider, modelName, allMessages (in-place
//   CoT mutation — reference), _isSimpleMsg, finalSystemPrompt, _dnaInjection,
//   _dciMemBlockText, isTrivialMessage.
// Outputs (return, 4): providerOptions, isOSeries, effectiveSystemPrompt,
//   _cacheProviderOptions. Zone-local: _effectiveThinkDepth, cotPrefix.
// `this` (._lastSystemPrompt write) preserved via .call(this). SDKAgent/logger/
//   getBrief module-scope here (same dir). zone-sha1 d5a7467d888ef0f1b463d6c65155ff65e7630122
"use strict";

const { splitAnthropicSystem } = require("./anthropic-system-split");
const logger = require("../logger"); // identical specifier + dir as host module scope
const { getBrief } = require("./specialists/memory-keeper");
const SDKAgent = require("./agent").SDKAgent; // lazy-require precedent: host did the same

async function build(ctx) {
  const {
    text,
    thinkDepth,
    provider,
    modelName,
    allMessages,
    _isSimpleMsg,
    finalSystemPrompt,
    _dnaInjection,
    _dciMemBlockText,
    isTrivialMessage,
  } = ctx;
  // >>> ZONE BEGIN (u264 seam-13) — byte-verbatim host L420-L498
  // Universal thinking depth — native API for Claude/OpenAI-o/Gemini-2.5/Ollama; CoT for others
  // For simple messages, skip provider-level thinking activation
  const _effectiveThinkDepth = _isSimpleMsg && thinkDepth < 2 ? 0 : thinkDepth;
  const providerOptions = SDKAgent._buildProviderOptions(provider, modelName, _effectiveThinkDepth);
  // Reset z.ai thinking after request is built (it only applies to the next fetch)
  // The fetch wrapper in providers.js reads the value at request time
  const cotPrefix = SDKAgent._cotPrefix(provider, modelName, _effectiveThinkDepth);

  if (_effectiveThinkDepth > 0) {
    const nativeLabel = providerOptions ? "native" : "CoT-prompt";
    logger.debug(
      `[SDK:Agent] Thinking depth=${_effectiveThinkDepth} (${nativeLabel}) provider=${provider} model=${modelName}`,
    );
  }

  // Inject CoT prefix into last user message for non-native providers
  if (cotPrefix && allMessages.length > 0) {
    const last = allMessages[allMessages.length - 1];
    if (typeof last.content === "string") {
      allMessages[allMessages.length - 1] = { ...last, content: cotPrefix + last.content };
    }
  }

  // ── Temperature: skip for OpenAI reasoning models (o-series + gpt-5 family) ──
  // o1/o3/o4 don't accept temperature; gpt-5 is also a reasoning model — same restriction.
  // Brian Sep 14: gpt-6 family (astra) is ALSO a reasoning model — /v1/responses
  // rejects `temperature` with "Unsupported parameter: 'temperature'". Widen the
  // guard so ALL o-series + gpt-5..9 skip temperature (provider default = 1).
  const isOSeries = require("./reasoning-temperature").isOSeriesModel(provider, modelName);

  // ── maxTokens: removed artificial capping (Boss directive, 2026-05-17) ──
  //    Every LLM provider enforces output limits server-side:
  //    - Anthropic SDK auto-clamps to model's known max
  //    - OpenAI/Google/xAI enforce at API level
  //    - We no longer pass maxTokens — let the SDK use the model's default max.
  //    This eliminates stale registry values capping new/unknown models.

  // ── Item 8: Anthropic prompt caching ─────────────────────────────────────
  // Cache the system prompt as a structured message with cache_control so
  // repeated requests reuse the cached tokens (5-min window, 60-90% cost save).
  // Merge DNA injection into system prompt (zero extra API calls).
  // MUST be declared before useAnthropicCache which references it.
  // ── KB context injection + final prompt assembly ────────────────────
  // [AME C353] Extracted VERBATIM to ./system-prompt-assembly.js
  // (KB brief → DNA/RELEVANT-KNOWLEDGE assembly → freshness QGate → DCI fold).
  // Census proved _kbBrief/_extraContext/_freshnessDirective/rawPrompt are
  // zone-local (0 outside refs); only effectiveSystemPrompt is consumed below.
  // [P4 2026-12-01] Budget as a runtime signal — the SDK path now CONSULTS the
  // budget manager (agent.js _getTokenBudget) and forwards the block into the
  // assembly. Fail-open: any error → "" and the turn proceeds untouched.
  let _budgetSignal = "";
  try {
    const _budgetManager = typeof this._getTokenBudget === "function" ? await this._getTokenBudget() : null;
    _budgetSignal = await require("./budget-signal").buildBudgetSignal(_budgetManager);
  } catch (_budgetErr) {
    logger.debug("[P4] budget signal build failed (non-fatal): " + (_budgetErr && _budgetErr.message));
  }

  const { effectiveSystemPrompt } = await require("./system-prompt-assembly").buildSystemPromptAssembly({
    text,
    finalSystemPrompt,
    dnaInjection: _dnaInjection,
    dciMemBlockText: _dciMemBlockText,
    isTrivialMessage,
    getBrief,
    logger,
    budgetSignal: _budgetSignal,
  });

  // Cache system prompt for next turn's size estimate (used by GraduatedSummarizer)
  this._lastSystemPrompt = effectiveSystemPrompt;

  // AI SDK v6 requirement: system must be a string param, NEVER role:"system" inside messages[].
  // Anthropic caching: providerOptions.anthropic.cacheControl at the streamText call level.
  // SEV-1 (2026-09-23): experimental_providerMetadata was DEAD in SDK 6.0.141 — never sent.
  // Built via SDKAgent._buildCacheOptions() + merged at streamArgs assembly (see _mergeProviderOptions).
  // Bug fix (PR #99): cachedSystemMsg was injected as role:"system" into messages[] which
  // AI SDK v6 schema validation rejects with AI_InvalidPromptError.
  // Anthropic cache eligibility now decided inside _buildCacheOptions() (SEV-1 fix).
  // ── Item 8b [W8 2026-11-04] Anthropic prefix-cache STABILITY ──────────────
  // The full YOY system prompt contains a per-turn dynamic tail (QUERY-AWARE
  // CONTEXT timestamp, memory recall, filtered knowledge, lesson hints, topic
  // map). Attaching cache_control to THAT block meant the cached prefix changed
  // every single turn => Anthropic's prefix cache could never hit => every turn
  // re-paid full input price. Same bug class as the W7 Gemini systemInstruction
  // one. Split it: byte-stable static head stays in `system` (the marker
  // target), dynamic tail folds into the LAST user turn — exactly the layout
  // the OpenAI-compat lane already uses. Zero semantic change; when there is no
  // dynamic heading the prompt is returned untouched (same reference).
  let _systemForWire = effectiveSystemPrompt;
  let _anthropicTailChars = 0;
  if (provider === "anthropic") {
    const _splitAnthropic = splitAnthropicSystem(effectiveSystemPrompt, allMessages);
    if (_splitAnthropic.split) {
      _systemForWire = _splitAnthropic.system;
      _anthropicTailChars = _splitAnthropic.tailChars;
      // Preserve the reference contract: callers hold this same array.
      allMessages.length = 0;
      for (const _m of _splitAnthropic.messages) allMessages.push(_m);
      logger?.info?.(
        `[Engine] Anthropic cache split: static ${_systemForWire.length} chars cached, ` +
          `dynamic tail ${_anthropicTailChars} chars moved into last user turn`,
      );
    }
  }
  const _cacheProviderOptions = SDKAgent._buildCacheOptions(provider, _systemForWire, modelName) || undefined;

  // ── AUTO-CONTINUE (2026-09-14) — never die mid-thought ─────────────────
  // Root cause of "agent stops mid-task, user has to type 'continue'":
  //   1. finishReason="length"/"max_tokens" (output limit) — turn ended with
  //      no continuation; user saw a cut-off answer.
  //   2. Dangling lead-in ("...the following:", "...如下：", bare "-") with
  //      finishReason="stop" and NO tool call — stopWhen treated it as a
  //      complete answer, so the turn died right after the colon.
  // Both are handled inside stopWhen below: instead of exiting, run ONE more
  // step. The partial assistant text is already in message history, so the
  // model simply continues where it stopped. Capped to prevent runaway loops.
  // <<< ZONE END (u264 seam-13)
  return { providerOptions, isOSeries, effectiveSystemPrompt: _systemForWire, _cacheProviderOptions };
}

module.exports = { build };
