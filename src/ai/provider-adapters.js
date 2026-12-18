/**
 * Provider adapters — OpenAI-compatible + Anthropic HTTP callers.
 *
 * VERBATIM lifted from src/ai/engine.js (AME C512). These two methods
 * were the only remaining inline provider HTTP paths; their ONLY `this`
 * dependency was `this.onStream` (streaming callback), now passed in as
 * `onStream`. `_userRegion` (China/international endpoint switch) is passed
 * in as `userRegion` by the engine facade.
 *
 * Behaviour is byte-identical: the engine facade delegates with the exact
 * same args it always read from `this` / module scope.
 */
const logger = require("../runtime/logger.js");
const { computePromptCacheSplit } = require("./prompt-cache-split");
// [W1110 2026-11-10] Anthropic's minimum cacheable block is 512–4096 TOKENS by
// model family, not a flat character count. This is the SAME source the SDK lane
// has used since W8 (runtime/sdk/agent.js → buildCacheOptions).
const { anthropicMinCacheChars } = require("../runtime/sdk/anthropic-min-cache-tokens");
const { shouldSplitForCache, supportsExplicitCacheParams, supportsCacheKeyHint } = require("./provider-cache-profiles");
const { buildTuningParams, getProviderTuning, assistantReplayContent } = require("./provider-tuning");
const { streamOpenAI, streamAnthropic } = require("./streaming");
const {
  getEndpointForProvider,
  modelSupportsNativePdf,
  shouldUseParallelToolCalls,
  applyReasoningParams,
  buildAnthropicThinking,
  anthropicCacheControl,
  ENDPOINTS,
} = require("./engine-helpers");

// ── callOpenAICompatible single-owner helpers ──────────────────────────────
// [2026-11-18 debt/complexity CC47] Verbatim relocations out of the
// orchestrator; behaviour byte-identical. One owner per mechanism:
// PDF injection / cache split / cache key / cache params / tools params /
// reasoning log / stream envelope / MiniMax business-error guard.

function _injectOpenAiPdfBlocks(messages, provider, model) {
  // For OpenAI models the registry declares capabilities.pdfIn — use that
  // instead of a hardcoded model regex (see modelSupportsNativePdf).
  const rawPdfs = Array.isArray(messages._rawPdfDocuments) ? messages._rawPdfDocuments : [];
  const isOpenAIPdfCapable = modelSupportsNativePdf(provider, model);
  if (rawPdfs.length > 0 && isOpenAIPdfCapable) {
    const msgsForEdit = Array.isArray(messages) ? [...messages] : [];
    const lastUserIdx = [...msgsForEdit]
      .map((m, i) => (m.role === "user" ? i : -1))
      .filter((i) => i >= 0)
      .pop();
    if (lastUserIdx !== undefined) {
      const msg = msgsForEdit[lastUserIdx];
      const fileBlocks = rawPdfs.map((pdf) => ({
        type: "file",
        file: { filename: pdf.name || "document.pdf", file_data: `data:application/pdf;base64,${pdf.rawBase64}` },
      }));
      if (typeof msg.content === "string") {
        msgsForEdit[lastUserIdx] = { ...msg, content: [...fileBlocks, { type: "text", text: msg.content }] };
      } else if (Array.isArray(msg.content)) {
        msgsForEdit[lastUserIdx] = { ...msg, content: [...fileBlocks, ...msg.content] };
      }
      messages = msgsForEdit;
      logger.debug(`[Engine] OpenAI: injected ${rawPdfs.length} raw PDF(s) as native file blocks`);
    }
  }
  return messages;
}

function _applyPromptCacheSplit(messages, provider) {
  // [U4 m-64380a85 2026-10-23] Prompt caching — wire the (previously dead)
  // computePromptCacheSplit: split messages[0] at the earliest dynamic heading
  // (MEMORY RECALL / topic map / timestamps ...). The static prefix stays at
  // messages[0] (byte-stable across turns → provider prefix cache hits + a
  // stable prompt_cache_key); the dynamic tail is re-inserted just before the
  // LAST user message (order: static system → history → dynamic memory →
  // query).
  // [W3 m-579173a6 2026-10-23] Gate unblocked: was hard-pinned to provider
  // "openai"; now registry-driven (provider-cache-profiles.js). Every
  // OpenAI-compatible provider with an AUTOMATIC prefix cache (DeepSeek disk
  // cache, Groq, Z.AI, DashScope implicit, Mistral, xAI, Moonshot, MiniMax,
  // local — wire-verified in the registry's evidence log) gets the split too:
  // their caches key on the literal request prefix, which used to mutate every
  // turn. Providers with NO cache evidence stay byte-identical ("none" mode).
  if (
    shouldSplitForCache(provider) &&
    Array.isArray(messages) &&
    messages.length > 0 &&
    messages[0]?.role === "system" &&
    typeof messages[0].content === "string"
  ) {
    const cacheSplit = computePromptCacheSplit(messages[0].content);
    if (cacheSplit.splitAt > 0) {
      const reordered = [...messages];
      reordered[0] = { role: "system", content: cacheSplit.prefix };
      let insertAt = reordered.length;
      for (let i = reordered.length - 1; i >= 0; i--) {
        if (reordered[i].role === "user") {
          insertAt = i;
          break;
        }
      }
      reordered.splice(insertAt, 0, { role: "system", content: cacheSplit.tail });
      messages = reordered;
      logger.debug(
        `[Engine] Prompt cache split: static ${cacheSplit.prefix.length} chars + dynamic tail ${cacheSplit.tail.length} chars moved before last user message`,
      );
    }
  }
  return messages;
}

function _promptCacheKey(messages) {
  // Build a stable cache key from the static system prompt prefix (first 4096 chars).
  // [U4] After the split above, messages[0] is the byte-stable static prefix, so this
  // hash no longer changes per turn (the old behaviour hashed dynamic content →
  // cache shard thrash → 0% hit rate).
  // Unified with the desktop path (agent.js _cacheRouteKey) so both routes hash the same
  // head length. A longer window is far more representative of the prefix and avoids shard
  // collisions where two different prompts happen to share the same first 100 chars.
  // This routes same-prefix requests to the same cache shard, improving hit rate.
  const firstMsg = Array.isArray(messages) ? messages[0] : null;
  const sysPfx = firstMsg?.role === "system" ? String(firstMsg.content || "").slice(0, 4096) : "";
  const promptCacheKey = sysPfx ? require("crypto").createHash("md5").update(sysPfx, "utf8").digest("hex") : undefined;
  return promptCacheKey;
}

function _applyCacheParams(body, provider, promptCacheKey) {
  // prompt_cache_key (verified live OpenAI param, GPT-5.6+/GPT-6 era):
  // routes same-prefix requests to the same cache shard → higher hit rate.
  // [U4 m-64380a85] Originally gated to provider==="openai" — this is an
  // OpenAI-only param; DeepSeek/GLM-compat endpoints must stay byte-identical
  // (u4 test caught the un-gated injection).
  // [W3 m-579173a6] Gate is now registry-driven (provider-cache-profiles.js):
  // only providers in "explicit" mode may carry OpenAI cache params. "auto"
  // providers (DeepSeek/Groq/Z.AI/...) rely on their automatic prefix cache —
  // the W3 split gives them the byte-stable prefix, params stay off the wire.
  if (promptCacheKey && supportsExplicitCacheParams(provider)) {
    body.prompt_cache_key = promptCacheKey;
    body.prompt_cache_retention = "24h";
  }
  // [W5h m-579173a6] keyed-auto (Cerebras): the chat-completions SCHEMA
  // declares prompt_cache_key as an "optional routing hint... available
  // for all models" and "prompt caching works automatically when this
  // field is omitted" — send the key alone. prompt_cache_retention is NOT
  // in that schema (0 hits) and must never ride this wire.
  if (promptCacheKey && supportsCacheKeyHint(provider)) {
    body.prompt_cache_key = promptCacheKey;
  }
}

function _applyToolsParams(body, tools, provider) {
  if (tools.length > 0) {
    body.tools = tools;
    body.tool_choice = "auto";
    // [W5k m-579173a6] Ollama's OpenAI-compat surface lists tool_choice as
    // an UNSUPPORTED request field (official supported-fields matrix) —
    // drop it for providers that declare suppressToolChoice.
    if (getProviderTuning(provider)?.suppressToolChoice) delete body.tool_choice;
    // [U1 m-64380a85 2026-10-23] OpenAI: parallel tool calls — GPT models default to
    // sequential tool execution, which stalls multi-step agent loops ("says things,
    // stops doing things"). Enabling parallel calls lets batchable tools fire together.
    // Gated to provider==="openai" — other OpenAI-compatible endpoints may 400 on
    // unknown params. GLM/DeepSeek paths untouched.
    if (shouldUseParallelToolCalls(provider)) body.parallel_tool_calls = true;
  }
}

function _logReasoningStream(result) {
  // [W5a] DeepSeek reasoner CoT (delta.reasoning_content) — surfaced by
  // streaming.js as result.reasoningText. fullText stays CoT-free (the
  // DeepSeek API rejects reasoning_content fed back as history), so log
  // the thinking volume instead of dropping it silently.
  if (result.reasoningText) {
    logger.debug(
      `[Engine] Reasoning stream captured: ${result.reasoningText.length} chars (kept out of history per DeepSeek contract)`,
    );
  }
}

function _openAiStreamData(result, provider) {
  const data = {
    choices: [
      {
        message: {
          content: result.fullText,
          tool_calls: result.toolCalls.length > 0 ? result.toolCalls : undefined,
          // [W5f→W5g] Preserved Thinking (kimi-k3 / kimi-k2.7-code /
          // MiniMax-M3.1-Flash): reasoning_content must survive the
          // stream→message reconstruction so the tool-loop push site
          // above can feed it back. Other providers: undefined key —
          // the reconstruction stays byte-identical for them.
          // [W6] Mistral think-replay: assistantReplayContent() rebuilds
          // ContentChunk[] history (ThinkChunk preserved) for mistral;
          // all other providers stay text-only (byte-identical).
          reasoning_content: result.reasoningText || undefined,
        },
        content: assistantReplayContent(
          provider,
          result.mistralThinkChunks && result.mistralThinkChunks.length > 0
            ? [...result.mistralThinkChunks, { type: "text", text: result.fullText }]
            : result.fullText,
          result.fullText || "",
        ),
        finish_reason: result.finishReason || (result.streamComplete ? "stop" : "incomplete"),
        stream_complete: result.streamComplete,
        stream_status: result.streamStatus,
      },
    ],
    usage: result.usage,
    stream_complete: result.streamComplete,
    stream_status: result.streamStatus,
  };
  return data;
}

function _guardMiniMaxBusinessError(provider, data) {
  // [W5g] MiniMax business-error guard: MiniMax returns HTTP 200 with the
  // real status in the body's base_resp object ("业务成功与否需读
  // base_resp.status_code，0 表示成功" — official error-code page). Without
  // this guard a rate-limited/balance-exhausted/param-rejected reply
  // surfaces as an empty 200 "success". Anthropic-compat carriers never
  // have base_resp (undefined ≠ 0 check keeps them byte-identical).
  if (
    (provider === "minimax" || provider === "minimax-cn") &&
    data &&
    typeof data.base_resp === "object" &&
    data.base_resp !== null &&
    data.base_resp.status_code !== 0 &&
    data.base_resp.status_code !== undefined
  ) {
    throw new Error(
      `MiniMax API error ${data.base_resp.status_code}: ${data.base_resp.status_msg || "unknown business error (base_resp)"}`,
    );
  }
}

async function callOpenAICompatible({ apiKey, model, provider, messages, tools, timeout, onStream, userRegion }) {
  const endpoint = getEndpointForProvider(provider, userRegion || "international");

  messages = _injectOpenAiPdfBlocks(messages, provider, model);

  messages = _applyPromptCacheSplit(messages, provider);

  const promptCacheKey = _promptCacheKey(messages);

  const body = { model, messages, stream: !!onStream };
  _applyCacheParams(body, provider, promptCacheKey);
  _applyToolsParams(body, tools, provider);

  // [P1 2026-10-09] GPT-6/o-series: cap deliberation on tool-call turns so
  // reasoning stays decisive instead of minutes-long. Only for provider
  // "openai" — other OpenAI-compatible endpoints may 400 on unknown params.
  // NOTE: never send max_tokens to these models — use max_completion_tokens
  // if a cap is ever needed here (max_tokens hard-errors on reasoning APIs).
  applyReasoningParams(body, provider, model, tools.length);
  // [W5a m-579173a6 2026-10-23] Registry-driven per-provider tuning
  // (provider-tuning.js): documented, provider-specific knobs the generic
  // compat body never set. DeepSeek first — max_tokens pinned to the
  // documented 8K ceiling (server default 4K → finish_reason "length"
  // mid-tool-call → whole turn thrown away by the truncation guard) and
  // temperature 1.0 on tool turns (official coding/analysis guidance).
  // Providers WITHOUT an entry get {} — wire stays byte-identical
  // (u4/W3 zero-regression guarantee, pinned by w5a tests).
  // [W5e] 4th arg: streaming flag — Qwen compatible-mode requires
  // stream_options.include_usage on streamed calls (official examples);
  // buildTuningParams applies it only when isStreaming is true.
  Object.assign(body, buildTuningParams(provider, model, tools.length > 0, !!onStream));

  const payloadJson = JSON.stringify(body);
  logger.debug(
    `[Engine] Request payload: ${payloadJson.length} chars (~${Math.round(payloadJson.length / 4)} tokens) | messages:${messages.length} tools:${tools.length} | provider:${provider} model:${model}`,
  );

  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${apiKey}`,
  };

  const response = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });

  if (onStream && response.ok && response.body) {
    const result = await streamOpenAI(response, onStream, null, null);
    _logReasoningStream(result);
    const data = _openAiStreamData(result, provider);

    return { response: { ok: true, status: 200 }, data };
  }

  const data = await response.json();
  _guardMiniMaxBusinessError(provider, data);

  return { response, data };
}

// ── callAnthropic single-owner helpers ─────────────────────────────────────
// [2026-11-18 debt/complexity CC40] Verbatim relocations out of the
// orchestrator (same lane as the CC47 pass in #3804); behaviour byte-identical.
// One owner per mechanism: PDF injection / system cache split / tools block +
// last-tool cache_control / stream envelope / cache stats capture.

function _injectAnthropicPdfBlocks(nonSystemMsgs, messages) {
  // Inject raw PDF documents natively (Claude supports document type directly)
  const rawPdfs = Array.isArray(messages._rawPdfDocuments) ? messages._rawPdfDocuments : [];
  if (rawPdfs.length > 0) {
    const lastUserIdx = [...nonSystemMsgs]
      .map((m, i) => (m.role === "user" ? i : -1))
      .filter((i) => i >= 0)
      .pop();
    if (lastUserIdx !== undefined) {
      const msg = nonSystemMsgs[lastUserIdx];
      const pdfBlocks = rawPdfs.map((pdf) => ({
        type: "document",
        source: { type: "base64", media_type: "application/pdf", data: pdf.rawBase64 },
      }));
      if (typeof msg.content === "string") {
        nonSystemMsgs[lastUserIdx] = { ...msg, content: [...pdfBlocks, { type: "text", text: msg.content }] };
      } else if (Array.isArray(msg.content)) {
        nonSystemMsgs[lastUserIdx] = { ...msg, content: [...pdfBlocks, ...msg.content] };
      }
      logger.debug(`[Engine] Anthropic: injected ${rawPdfs.length} raw PDF(s) as native document blocks`);
    }
  }
}

function _applyAnthropicSystem(body, systemMsg, model) {
  // Anthropic prompt caching — cache the static system prompt (saves 50–70% on repeated calls)
  // Requires anthropic-beta: prompt-caching-2024-07-31
  // System prompt is stable per agent session → high cache hit rate expected
  if (systemMsg) {
    const sysContent = systemMsg.content || "";
    // [W1110 2026-11-10] Gate on the model's REAL minimum cacheable block.
    // Before: a flat `> 200 chars` gate labelled "Anthropic minimum cacheable
    // block" — but 200 chars ≈ 50 tokens while the actual family minimum is
    // 512 (Opus 5 / Fable) / 1024 (Sonnet) / 2048 (Opus 4.7) / 4096 (Haiku 4.5,
    // Opus 4.5-4.6) TOKENS. Anthropic silently ignores a cache_control marker
    // on a block below that minimum, so this lane emitted dead markers on
    // ordinary short prompts AND on mid-size prompts for the high-minimum
    // families, burning a breakpoint while reporting nothing. The SDK lane
    // fixed exactly this in W8 (buildCacheOptions + history-cache-breakpoint);
    // the two lanes now share one source of truth
    // (runtime/sdk/anthropic-min-cache-tokens.js, 4 chars/token = the same
    // estimate history-cache-breakpoint uses).
    const _minCacheChars = anthropicMinCacheChars(model);
    if (sysContent.length > _minCacheChars) {
      // [P0 latency] Split at the EARLIEST per-turn heading so the cached block
      // is genuinely byte-stable across turns. The previous marker list only
      // knew about MEMORY RECALL / ACTIVE CONTEXT, both of which sit AFTER the
      // per-message recall and the query-filtered knowledge sections — so
      // query-dependent text stayed inside the "cached" block, the prefix
      // changed every turn, and the provider cache never hit. The rule and the
      // full heading list now live in src/ai/prompt-cache-split.js.
      // (DeepSeek/OpenAI/Google also benefit: automatic prefix caching needs the
      // stable part to be the literal prefix.)
      // Pass the SAME token-derived minimum so a prefix shorter than the
      // family minimum never gets a marker either (the split may put the
      // cacheable head below the minimum even when the whole prompt clears it).
      const _split = computePromptCacheSplit(sysContent, _minCacheChars);
      if (_split.splitAt > 0) {
        const _blocks = [{ type: "text", text: _split.prefix }];
        if (_split.cacheable) _blocks[0].cache_control = anthropicCacheControl(model);
        _blocks.push({ type: "text", text: _split.tail });
        body.system = _blocks;
      } else if (_split.cacheable) {
        body.system = [{ type: "text", text: sysContent, cache_control: anthropicCacheControl(model) }];
      } else {
        body.system = sysContent;
      }
    } else {
      body.system = sysContent;
    }
  }
}

function _applyAnthropicTools(body, tools, model) {
  if (tools.length > 0) {
    body.tools = tools.map((t) => ({
      name: t.function.name,
      description: t.function.description,
      input_schema: t.function.parameters,
    }));
    // TOKEN-OPT (2026-10-17): Anthropic recommends cache_control on the LAST
    // tool so the tools block (several thousand tokens) is cached too, not
    // just the system prompt. Est. 5-15% further input-token saving on Anthropic.
    // [W4 m-579173a6] TTL raised via the central anthropicCacheControl helper
    // (1h on 4/5-era, plain ephemeral on legacy) — TTL must be IDENTICAL on
    // every cache_control in one request, so all sites share this helper.
    try {
      body.tools[body.tools.length - 1].cache_control = anthropicCacheControl(model);
    } catch (err) {
      // Silent-failure visibility (W1110 sweep): this catch guards a pure
      // token-optimisation — the request MUST still go out. But if the
      // assignment throws, the 5-15% input-token saving silently vanishes
      // with zero trail. Log bounded (message only, never stringify payloads).
      logger.debug(`[Engine] Anthropic: tools cache_control skipped: ${err && err.message ? err.message : err}`);
    }
  }
}

function _anthropicStreamData(result) {
  const content = [];
  if (result.fullText) content.push({ type: "text", text: result.fullText });
  for (const tb of result.toolUseBlocks || []) {
    content.push({ type: "tool_use", id: tb.id, name: tb.name, input: tb.input });
  }
  return {
    content,
    stop_reason: result.stopReason || (result.streamComplete ? "end_turn" : "incomplete"),
    stream_complete: result.streamComplete,
    stream_status: result.streamStatus,
    usage: result.usage
      ? { input_tokens: result.usage.prompt_tokens, output_tokens: result.usage.completion_tokens }
      : null,
  };
}

function _captureAnthropicCacheStats(data) {
  // Capture Anthropic cache stats for token efficiency logging
  // cache_read_input_tokens = tokens served from cache (not billed at full rate)
  // cache_creation_input_tokens = tokens written to cache this turn
  if (data?.usage) {
    data.usage._cache_read = data.usage.cache_read_input_tokens || 0;
    data.usage._cache_write = data.usage.cache_creation_input_tokens || 0;
  }
}

async function callAnthropic({ apiKey, model, messages, tools, timeout, onStream }) {
  const systemMsg = messages.find((m) => m.role === "system");
  const nonSystemMsgs = messages.filter((m) => m.role !== "system");

  _injectAnthropicPdfBlocks(nonSystemMsgs, messages);

  const body = {
    model: model || "claude-sonnet-4-20250514",
    max_tokens: 8192,
    messages: nonSystemMsgs,
    stream: !!onStream,
  };
  // [2026-10-23 all-provider audit] Thinking cap on tool turns for
  // current-generation Claude reasoning models (budget_tokens 2048 +
  // max_tokens 16384; must exceed budget per Anthropic Thinking docs).
  // Null for legacy models/one-shot — those keep max_tokens 8192 verbatim.
  const _think = buildAnthropicThinking(model, tools.length > 0);
  if (_think) Object.assign(body, _think);
  _applyAnthropicSystem(body, systemMsg, model);
  _applyAnthropicTools(body, tools, model);

  const headers = {
    "Content-Type": "application/json",
    "x-api-key": apiKey,
    "anthropic-version": "2023-06-01",
    "anthropic-beta": "prompt-caching-2024-07-31",
  };

  const response = await fetch(ENDPOINTS.anthropic, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });

  if (onStream && response.ok && response.body) {
    const result = await streamAnthropic(response, onStream, null, null);
    return { response: { ok: true, status: 200 }, data: _anthropicStreamData(result) };
  }

  const data = await response.json();
  _captureAnthropicCacheStats(data);

  return { response, data };
}

// [2026-10-23 all-provider audit] Legacy flatten-to-one-blob bodies REMOVED.
// google/cohere now run through provider-native.js via the shared tool loop
// (see TOOL_PROVIDERS_NATIVE dispatch). These delegates remain ONLY for
// legacy single-shot callers (getChatSummary failover path at L~1050).

module.exports = { callOpenAICompatible, callAnthropic };
