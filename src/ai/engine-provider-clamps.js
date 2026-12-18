/**
 * YOY AI Engine — per-provider clamp rules (COMPLEXITY BATCH 4, debt row 8.0).
 * Carved byte-verbatim from engine.js _callProvider (L218–639, was sonarjs
 * cognitive-complexity 144) on 2026-11-17. One function per provider family
 * over a shared ctx; family rounds return either { continueRound: true,
 * consecutiveNoToolTurns? } (next tool round) or the final
 * { response, usage } object unchanged — _callProvider keeps ordering +
 * error envelope. Behaviour pinned by p26-u002 / w5f-moonshot / r68.
 */
const logger = require("../runtime/logger.js");
// [win-sync w1132b] tool-result images: the engine path is text-only for `role:"tool"`, so a screenshot
// would reach the model as a file PATH it then describes from memory. This module owns extraction + the two
// provider shapes (Anthropic tool_result blocks, OpenAI follow-up user message).
const toolVision = require("../runtime/vision/tool-result-image");
const visionDetector = require("./vision-detector");
const {
  _logTokenStats,
  modelSupportsTools,
  _registryApiName,
  resolveProviderTimeout,
  TOOL_PROVIDERS_OPENAI,
  TOOL_PROVIDERS_ANTHROPIC,
  shouldInjectAntiStallNudge,
  ANTI_STALL_NUDGE_TEXT,
} = require("./engine-helpers");
const { requiresPreservedThinking, assistantReplayContent } = require("./provider-tuning");
const { normalizeContentChunks } = require("./content-chunks");
// [cache-audit 2026-12-05] LOG-ONLY telemetry seam. Both modules are pure
// functions over a string; neither touches the wire body. They are the SAME two
// functions _applyPromptCacheSplit / _promptCacheKey use in provider-adapters,
// so what lands in token-stats is the shape of the prefix that actually went
// on the wire — not a second, drift-prone implementation.
const { cacheRouteKey } = require("../runtime/sdk/cache-route-key");
const { computePromptCacheSplit } = require("./prompt-cache-split");

/**
 * [cache-audit 2026-12-05] Meta that tells "the static prefix changed" apart
 * from "the split point jumped" when a warm prompt cache goes cold.
 *
 * Question this answers (62 days of token-stats, drill5-drill7): same account,
 * same model, within 5 minutes of a cache HIT, the next call reports ZERO cached
 * tokens — 96/106 on OpenAI, 842/998 on zai-coding. Not expiry (evenly spread
 * across the hour), not an interleaved stream (same model + prompt band). That
 * is the shape of a byte moving at the HEAD of the prompt, but the JSONL had no
 * field that could prove it.
 *
 *   routeKey — md5 of the static-prefix head. Changes => the prefix bytes moved.
 *   splitAt  — where computePromptCacheSplit cut (-1 = no dynamic heading).
 *              Changes while routeKey holds => the SPLIT POINT jumped, i.e. the
 *              dynamic heading matched on one turn and not the next.
 *   sysLen   — full system-prompt length, to size-normalise the other two.
 *
 * Contract: pure, never throws, never mutates. MUST NOT be used to build or
 * alter a request body. Pinned by cache-audit-token-stats-meta.test.js.
 *
 * @param {Array<{role?: string, content?: unknown}>} messages the message array
 *        handed to the provider round (ctx.msgs).
 * @returns {{routeKey: string|undefined, splitAt: number, sysLen: number}}
 */
function _tokenStatsCacheMeta(messages) {
  try {
    const first = Array.isArray(messages) ? messages[0] : null;
    const sys = first && first.role === "system" && typeof first.content === "string" ? first.content : "";
    if (!sys) return { routeKey: undefined, splitAt: -1, sysLen: 0 };
    // A split only ever happens when the provider's cache profile asks for one
    // (shouldSplitForCache). For every other provider the whole system prompt IS
    // the prefix, which is exactly what splitAt -1 + prefix=sysContent yields.
    const split = computePromptCacheSplit(sys);
    return { routeKey: cacheRouteKey(split.prefix), splitAt: split.splitAt, sysLen: sys.length };
  } catch (_) {
    return { routeKey: undefined, splitAt: -1, sysLen: 0 };
  }
}

// [P3-200 2026-11-02] What the user sees when the abort gate shut mid-round.
// [P3-200 2026-11-02] What the user sees when the abort gate shut mid-round.
// Honest, short, and free of machinery names (quiet-mode policy, 5d72253e0):
// nothing ran, so there is nothing to retry inside this turn. MAX_TOOL_ROUNDS
// is FIFTY, which is why one preempted turn could spin 50 rounds of blocked
// calls instead of one.
const ABORT_GATE_STOP_TEXT = "Stopped — this turn was cancelled before the step could run. Nothing was executed.";

// [P3-241 2026-11-22] The text must come from the ACTUAL reason. A merge
// pre-empt is not a stop: telling the Boss "Stopped —" for a smart-merge is the
// same class of lie as reporting user_stop for it (the :9280 defect). Reason
// keys are normalised exactly like abort-gate.classifyAbortForGate.
const ABORT_GATE_MERGE_TEXT =
  "Your messages were merged into one turn — that earlier step was pre-empted by the merge, not stopped by you. Nothing was executed.";
function abortGateStopText(reason) {
  const key = String(reason === undefined || reason === null ? "" : reason)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_");
  if (key === "smart_merge") return ABORT_GATE_MERGE_TEXT;
  return ABORT_GATE_STOP_TEXT;
}

// ── Turn identity clamps: zai fake-429 model clamp + timeout clamp (P0 2026-10-09, p26-u002)
function resolveProviderTurnClamps(engine, keyEntry, messages, tools, timeout) {
  const provider = keyEntry.provider;
  // [P0 2026-10-09] zai-coding clamp: flagship glm-5.3 on the coding endpoint
  // returns fake 429 "1113 insufficient balance" (= plan mismatch, NOT balance).
  // Log-proven 10/06 06:47 (main.log L31731). 9/16 fix only covered the
  // internal router; this main-agent path leaked through.
  const _rawModel = keyEntry.model || engine._getDefaultModel(provider);
  const model =
    (provider === "zai-coding" || provider === "zai_coding") &&
    typeof _rawModel === "string" &&
    /^glm-/.test(_rawModel) &&
    !/flash/.test(_rawModel)
      ? "glm-5.3-flash"
      : _rawModel;
  const apiKey = keyEntry.key;
  // [P0 2026-10-09] Deep-reasoning models (GPT-5/6, o-series, R1) think
  // silently for minutes before the first token on tool-call turns. The flat
  // 60s cap aborted them mid-thought -> failover retried from scratch -> the
  // "starts but never acts" stall. Raise the ceiling for these models only.
  // [p26-u002] toolCount lets a NON-streaming agentic turn (autoloop,
  // refine-loop, any onStream:null caller) escape the flat 60s abort that
  // used to kill it mid-sentence. Interactive streaming turns already had 300s.
  timeout = resolveProviderTimeout(model, timeout, {
    streaming: !!engine.onStream,
    toolCount: Array.isArray(tools) ? tools.length : 0,
  });
  const msgs = JSON.parse(JSON.stringify(messages));
  return { provider, apiKey, model, timeout, msgs };
}

// ── Vision routing: strip/route images for non-vision providers (verbatim)
function applyVisionRouting(provider, model, messages, msgs) {
  const providerSupportsVision = visionDetector.detect(provider, model);
  const forcedImageMode = messages._forcedImageMode || "raw";

  if (messages._hasImages && (forcedImageMode === "extract" || !providerSupportsVision)) {
    logger.debug(
      `[Engine] Vision routing: ${provider}/${model} is non-vision — replacing images with routed fallback text`,
    );
    const providerFallbackText =
      messages._providerFallbackText || "[Attached image - YOY routed this away from raw vision for provider safety.]";
    for (const msg of msgs) {
      if (Array.isArray(msg.content)) {
        msg.content = msg.content.map((part) => {
          if (part.type === "image_url") {
            return { type: "text", text: providerFallbackText };
          }
          return part;
        });
        const textParts = msg.content.filter((p) => p.type === "text").map((p) => p.text);
        if (textParts.length > 0 && msg.content.every((p) => p.type === "text")) {
          msg.content = textParts.join("\n");
        }
      }
    }
  } else if (messages._hasImages) {
    logger.debug(`[Engine] Vision routing: ${provider}/${model} supports vision — sending images`);
  }
}

// ── Prepared-PDF-vision turn: remove file/screen escape-hatch tools (verbatim)
function stripPdfVisionEscapeTools(messages, tools) {
  const hasPreparedPdfVision =
    !!messages._visionOnlyPdf ||
    (Array.isArray(messages._rawPdfDocuments) && messages._rawPdfDocuments.length > 0) ||
    (!!messages._hasImages &&
      Array.isArray(messages) &&
      messages.some((msg) => {
        const content = Array.isArray(msg?.content) ? msg.content : [];
        return content.some(
          (part) =>
            part?.type === "text" &&
            typeof part.text === "string" &&
            /rendered from PDF|image-heavy PDF|rendered page image directly|direct vision analysis|raw PDF bytes|image-based PDF/i.test(
              part.text,
            ),
        );
      }));

  if (hasPreparedPdfVision && Array.isArray(tools) && tools.length > 0) {
    const blockedToolNames = new Set(["read_file", "save_file", "take_screenshot", "open_url"]);
    tools = tools.filter((t) => !blockedToolNames.has(t.function?.name));
    logger.debug("[Engine] Provider turn is prepared PDF vision — removing file/screen escape-hatch tools");
  }
  return tools;
}

// ── Capability gates + wire id resolution (ONLY TRUTH: after all gates, verbatim)
function resolveWireIdentity(provider, model, tools) {
  // Registry-driven: transport must be tool-capable AND the registry must not
  // veto this model (see modelSupportsTools). Provider name alone is no longer
  // sufficient to decide tool support.
  const supportsTools = modelSupportsTools(provider, model, tools.length > 0);
  const supportsToolsOpenAI = supportsTools && TOOL_PROVIDERS_OPENAI.includes(provider);
  const supportsToolsAnthropic = supportsTools && TOOL_PROVIDERS_ANTHROPIC.includes(provider);
  // ONLY TRUTH: resolve the wire id AFTER all capability gates (vision /
  // tools) so they still see the UI id the registry is keyed by. The API
  // call itself must use the provider's exact accepted id or it 400s
  // (2026-09-16 fix: DeepSeek V4.1-Flash selected in UI produced dead
  // silence because the raw UI id was sent to the API).
  const wireModel = _registryApiName(model) || model;
  return { supportsTools, supportsToolsOpenAI, supportsToolsAnthropic, wireModel };
}

// ── Anthropic family round: usage normalise (R04-F002), token stats (W1110 A110),
// truncation guard, tool_use loop, abort gate (P3-200). Verbatim from engine.js.
async function anthropicRound(ctx) {
  const { wireModel, toolCallLog, data } = ctx;
  const stopReason = data.stop_reason;
  // R04-F002 (2026-10-11): Anthropic wire input_tokens EXCLUDES
  // cache_read/cache_creation, so the old `input + output` total
  // under-counted every cached Anthropic turn. Normaliser now owns this.
  const _usageNormMod = require("../runtime/sdk/usage-normalize");
  const _usageNorm = _usageNormMod.normalizeUsage(data.usage);
  const cacheRead = _usageNorm ? _usageNorm.cached : 0;
  const cacheWrite = _usageNorm ? _usageNorm.cacheWrite : 0;
  const usage =
    data.usage && _usageNorm
      ? {
          prompt_tokens: _usageNorm.input,
          completion_tokens: _usageNorm.output,
          cached_tokens: cacheRead,
          cache_write_tokens: cacheWrite,
          total_tokens: _usageNorm.total,
        }
      : null;
  // Token efficiency logging — Anthropic
  // [W1110 A110 2026-11-10] The JSONL row MUST use the SAME inclusive base
  // as the accounting path above. Anthropic's wire `input_tokens` EXCLUDES
  // cache_read/cache_creation (see the R04-F002 note above), so logging the
  // raw wire field made one request report two different prompt sizes:
  //   accounting : 49,415 tokens
  //   token-stats: 5 tokens  ← what every dashboard/aggregator reads
  // Downstream `getTokenStatsSummary`/`readCacheEfficiency` divides
  // cached/prompt_tokens, so every cached Anthropic turn looked like a
  // "cached > prompt" ANOMALY and its hit rate clamped to 100% — Anthropic
  // cache hygiene was unmeasurable, and prompt/total spend was under-counted
  // by the whole cache footprint. `total_tokens` was omitted entirely.
  // Percentages also use the normaliser's clamped base (5-token wire input
  // vs 48k cache read gave 964200%), never the raw wire division.
  if (data.usage) {
    const promptTokens = _usageNorm
      ? _usageNorm.input + (_usageNorm.inputIncludesCache ? 0 : cacheRead + cacheWrite)
      : data.usage.input_tokens;
    const pct = _usageNorm ? _usageNormMod.cacheHitPct(_usageNorm) : 0;
    logger.debug(
      `[Engine] Anthropic tokens: prompt=${promptTokens} (wire=${data.usage.input_tokens}) cache_read=${cacheRead}(${pct}%) cache_write=${cacheWrite} output=${data.usage.output_tokens}`,
    );
    _logTokenStats({
      provider: "anthropic",
      model: wireModel,
      prompt_tokens: promptTokens,
      completion_tokens: _usageNorm ? _usageNorm.output : data.usage.output_tokens,
      cached_tokens: cacheRead,
      cache_write_tokens: cacheWrite,
      total_tokens: _usageNorm ? _usageNorm.total : promptTokens + (data.usage.output_tokens || 0),
      ..._tokenStatsCacheMeta(ctx.msgs), // log-only; never reaches the wire body
    });
  }

  // ── Truncation safety: if output was cut off mid-tool-call, fail all
  // tool calls instead of executing corrupt/partial arguments ──────────
  const toolUseBlocksRaw = (data.content || []).filter((b) => b.type === "tool_use");

  if (stopReason === "max_tokens" && toolUseBlocksRaw.length > 0) {
    logger.warn(
      `[Engine] ⚠️ Anthropic response truncated (max_tokens) with ${toolUseBlocksRaw.length} incomplete tool calls — aborting all tool executions to prevent corruption`,
    );
    // Push assistant content so the conversation history is maintained
    ctx.msgs.push({ role: "assistant", content: data.content });
    // Return a clear message instead of executing partial tools
    return {
      response:
        "⚠️ My response was cut off mid-task due to output length limits. Please retry — I'll complete the action in a more concise way.",
      usage,
    };
  }

  if (stopReason === "tool_use") {
    const toolUseBlocks = toolUseBlocksRaw;
    ctx.msgs.push({ role: "assistant", content: data.content });

    const toolResults = [];
    const roundRaw = [];
    for (const tc of toolUseBlocks) {
      const result = await ctx.engine._executeTool(tc.name, tc.input, toolCallLog);
      roundRaw.push(result);
      toolResults.push({
        type: "tool_result",
        tool_use_id: tc.id,
        content: JSON.stringify(result),
      });
    }

    // [P3-200] A blocked round cannot be improved by another round.
    const _blockedAnthropic = require("../runtime/sdk/abort-gate").roundHitAbortGate(roundRaw);
    if (_blockedAnthropic) {
      logger.warn(
        `[Engine] [P3-200] Abort gate shut (${_blockedAnthropic.reason}) — ${roundRaw.length} tool call(s) could not run; returning instead of spending another round`,
      );
      return { response: abortGateStopText(_blockedAnthropic.reason), usage };
    }

    ctx.msgs.push({ role: "user", content: toolResults });
    return { continueRound: true };
  }

  const textContent = (data.content || [])
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("");
  const _replyTextRaw = textContent || "No response";
  // [2026-12-05 Hugo] same guard on the Anthropic round
  const { detectDegenerateOutput: _detDeg, DEGENERATE_REPLACEMENT: _degText } = require("./output-degenerate-guard");
  const _degA = _detDeg(_replyTextRaw);
  const _replyText = _degA.degenerate
    ? (logger.warn(
        `[Engine] Degenerate output suppressed (${_degA.reason}) — provider=anthropic chars=${_replyTextRaw.length}`,
      ),
      _degText)
    : _replyTextRaw;
  // [2026-12-05] Same continuation rule for the Anthropic round — a lead-in must not end the turn there either.
  const { planEngineContinue: _planAnthropic } = require("./engine-continue-decision");
  const _contA = _planAnthropic({
    reply: _replyText,
    provider: "anthropic",
    usedTools: Array.isArray(ctx.toolCallLog) && ctx.toolCallLog.length > 0,
    continueCount: ctx.continueCount || 0,
  });
  if (_contA.action === "continue") {
    ctx.continueCount = _contA.count;
    ctx.msgs.push({ role: "user", content: _contA.nudge });
    logger.warn(`[Engine] Auto-continue (${_contA.reason}) pass ${_contA.count} — provider=anthropic`);
    return { continueRound: true, consecutiveNoToolTurns: ctx.consecutiveNoToolTurns };
  }
  return { response: _replyText, usage };
}

// ── OpenAI-compatible family round: usage (R04-F001), truncation guards,
// preserved-thinking replay (W5f→W5g), abort gate (P3-200), anti-stall nudge
// (U2 m-64380a85), silent-truncation marking (p26-u002). Verbatim from engine.js.
async function openAICompatRound(ctx) {
  const { provider, wireModel, toolCallLog, data } = ctx;
  const choice = data.choices?.[0];
  if (!choice) throw new Error("No response from AI");

  // R04-F001 (2026-10-11): reuse the single normaliser so DeepSeek's native
  // prompt_cache_hit_tokens (survives in usage.raw) is not silently 0 here.
  const _usageNorm2 = require("../runtime/sdk/usage-normalize").normalizeUsage(data.usage);
  const cachedTokens = _usageNorm2 ? _usageNorm2.cached : 0;
  const usage =
    data.usage && _usageNorm2
      ? {
          prompt_tokens: _usageNorm2.input,
          completion_tokens: _usageNorm2.output,
          cached_tokens: cachedTokens,
          total_tokens: _usageNorm2.total,
        }
      : null;
  // Token efficiency logging — OpenAI / compatible providers
  if (data.usage) {
    const pct = data.usage.prompt_tokens > 0 ? Math.round((cachedTokens / data.usage.prompt_tokens) * 100) : 0;
    logger.info(
      `[Engine] Tokens: prompt=${data.usage.prompt_tokens} cached=${cachedTokens}(${pct}%) output=${data.usage.completion_tokens} total=${data.usage.total_tokens}`,
    );
    _logTokenStats({
      provider,
      model: wireModel,
      prompt_tokens: data.usage.prompt_tokens,
      completion_tokens: data.usage.completion_tokens,
      cached_tokens: cachedTokens,
      total_tokens: data.usage.total_tokens,
      ..._tokenStatsCacheMeta(ctx.msgs), // log-only; never reaches the wire body
    });
  }

  // ── Truncation safety: if output was cut off mid-tool-call (finish_reason
  // === "length"), tool_calls may have incomplete/truncated JSON arguments.
  // Fail all tool calls instead of executing corrupt data ──────────────
  const rawToolCalls = Array.isArray(choice.message?.tool_calls) ? choice.message.tool_calls : [];

  if (choice.finish_reason === "length" && rawToolCalls.length > 0) {
    logger.warn(
      `[Engine] ⚠️ OpenAI response truncated (finish_reason=length) with ${rawToolCalls.length} incomplete tool calls — aborting all tool executions to prevent corruption`,
    );
    return {
      response:
        "⚠️ My response was cut off mid-task due to output length limits. Please retry — I'll complete the action in a more concise way.",
      usage,
    };
  }

  // Also validate each tool call's arguments before execution — catch
  // truncated JSON even when finish_reason is "tool_calls"
  if ((choice.finish_reason === "tool_calls" || rawToolCalls.length > 0) && choice.finish_reason !== "length") {
    if (ctx.consecutiveNoToolTurns > 0) ctx.consecutiveNoToolTurns = 0;
    const toolCalls = rawToolCalls;
    ctx.msgs.push({
      role: "assistant",
      // [W5d→W6] Mistral reasoning_effort="high" turns content into a
      // ContentChunk[] (ThinkChunk + TextChunk). [W6] Mistral replay:
      // official guidance requires the FULL assistant message (incl.
      // ThinkChunk) back into history — assistantReplayContent() keeps
      // the raw chunk array for mistral, text-only for everyone else.
      content: assistantReplayContent(
        provider,
        choice.message?.content,
        normalizeContentChunks(choice.message?.content).content || "",
      ),
      tool_calls: toolCalls,
      // [W5f→W5g] Preserved Thinking (kimi-k3, kimi-k2.7-code,
      // MiniMax-M3.1-Flash): these APIs REQUIRE the complete assistant
      // message passed back to messages AS-IS including
      // reasoning_content — the OPPOSITE of the DeepSeek/GLM
      // never-feed-back contract. Provider-gated via
      // requiresPreservedThinking(): every other provider keeps the
      // historical CoT-free shape untouched.
      ...(requiresPreservedThinking(provider, wireModel) &&
      typeof choice.message?.reasoning_content === "string" &&
      choice.message.reasoning_content.length > 0
        ? { reasoning_content: choice.message.reasoning_content }
        : {}),
    });

    const roundRaw = [];
    const _visionShots = []; // [win-sync w1132b] images this round's tools produced (vision-capable turns only)
    for (const tc of toolCalls) {
      const fnName = tc.function?.name;
      let fnArgs = {};
      try {
        fnArgs = JSON.parse(tc.function?.arguments || "{}");
      } catch (e) {
        // Truncated tool-call args (stream cut mid-JSON): running with empty
        // args would execute the tool wrongly (e.g. shell_exec with no command).
        // Return a structured error so the LLM retries the tool call properly.
        logger.warn(
          "[Engine] ⚠️ Truncated tool arguments for " +
            fnName +
            ": " +
            e.message +
            " — returning error for retry instead of running with empty args.",
        );
        ctx.msgs.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify({
            error: "tool_arguments_truncated",
            message:
              "The tool call arguments arrived incomplete (stream truncated). Do NOT guess the missing parameters. Retry the same tool call with complete arguments.",
            tool: fnName,
          }),
        });
        continue;
      }

      const result = await ctx.engine._executeTool(fnName, fnArgs, toolCallLog);
      roundRaw.push(result);

      // [win-sync w1132b] remember any image this tool produced — `role:"tool"` is text-only, so the bytes
      // travel in a follow-up message once the round is done (never inside the tool message itself).
      const _tcImage = toolVision.extractToolImage(result.modelSafe);
      if (_tcImage) _visionShots.push({ tool: fnName, image: _tcImage });

      ctx.msgs.push({
        role: "tool",
        tool_call_id: tc.id,
        content: JSON.stringify(result.modelSafe),
      });
    }

    // [win-sync w1132b] one follow-up message carries the round's screenshots — only when the model can see.
    // A text-only provider given image parts answers with a hard 400, so the gate comes first, and any failure
    // here is presentation-only: the JSON tool result already went through.
    if (_visionShots.length) {
      try {
        const _vc = require("./vision-detector").detect(provider, wireModel);
        const _sees = _vc === true; // vision-detector.detect returns a boolean verdict
        if (_sees) {
          const _follow = toolVision.openAIVisionFollowUp(_visionShots);
          if (_follow) ctx.msgs.push(_follow);
        } else {
          logger.debug(
            `[Engine] [w1132b] ${_visionShots.length} tool image(s) withheld — ${provider}/${wireModel} is not vision-capable`,
          );
        }
      } catch (e) {
        logger.debug("[Engine] [w1132b] vision attach skipped: " + (e && e.message));
      }
    }

    // [P3-200 2026-11-02] This loop has no stopWhen, so P3-179 cannot help
    // it: once the master abort gate blocks a call, every later round is a
    // paid round-trip that cannot execute (DavidParker 2026-11-02 08:12Z:
    // 7 blocked calls + an anti-stall round after one user_preempt abort).
    const _blockedRound = require("../runtime/sdk/abort-gate").roundHitAbortGate(roundRaw);
    if (_blockedRound) {
      logger.warn(
        `[Engine] [P3-200] Abort gate shut (${_blockedRound.reason}) — ${roundRaw.length} tool call(s) could not run; returning instead of spending another round`,
      );
      return { response: abortGateStopText(_blockedRound.reason), usage };
    }

    return { continueRound: true, consecutiveNoToolTurns: ctx.consecutiveNoToolTurns };
  }

  return finalizeOpenAIReply(provider, wireModel, choice, data, usage, ctx);
}

// ── Reply finalisation (BATCH 4 carve 2): silent-truncation marking (p26-u002) +
// anti-stall nudge (U2 m-64380a85). Verbatim from engine.js; returns the final
// { response, usage } or a { continueRound } sentinel for one more round.
function finalizeOpenAIReply(provider, wireModel, choice, data, usage, ctx) {
  // [U2 m-64380a85 2026-10-23] Anti-stall nudge (OpenAI only): when the model
  // keeps producing prose instead of tool calls mid-task, inject a system
  // nudge and continue the loop rather than surrendering the turn.
  // [W5d] ContentChunk[] normalization: Mistral reasoning turns deliver
  // content as ThinkChunk+TextChunk arrays — normalize to the text part
  // (object content would stringify to "[object Object]").
  let reply = normalizeContentChunks(choice.message?.content).content || "No response";
  // [p26-u002] SILENT-TRUNCATION FIX. Until now only truncated TOOL CALLS
  // were detected (finish_reason=length); a truncated TEXT reply was handed
  // to the user as-is with no log line and no hint — it just stopped
  // mid-sentence (Boss: "unacceptable — the text just stops"). Detect it,
  // log it with the real numbers, and mark it so the user knows to continue.
  if (choice.finish_reason === "length" && reply && reply !== "No response") {
    const _usage = data && data.usage ? data.usage : {};
    logger.warn(
      `[Engine] ⚠️ Reply truncated by output limit (finish_reason=length) — ` +
        `provider=${provider} model=${wireModel} chars=${reply.length} ` +
        `completion_tokens=${_usage.completion_tokens ?? "?"}/${_usage.total_tokens ?? "?"}. ` +
        `User was told to continue.`,
    );
    if (!/\*\u2026|\(output limit\)|hit the output limit/.test(reply)) {
      reply +=
        "\n\n*(…this reply hit the model's output limit — say \"continue\" and I'll carry on from exactly here.)*";
    }
  }
  // [2026-12-05] Provider-agnostic continuation BEFORE the (still openai-scoped) anti-stall nudge: an unfinished
  // reply must not end a turn on ANY model. Bounded by planEngineContinue's own budget.
  const { planEngineContinue } = require("./engine-continue-decision");
  // [2026-12-05 Hugo] A degenerate completion must not reach the user: replace it before any continuation logic
  // (continuing a loop would just produce more of it).
  const { detectDegenerateOutput, DEGENERATE_REPLACEMENT } = require("./output-degenerate-guard");
  const _deg = detectDegenerateOutput(reply);
  if (_deg.degenerate) {
    logger.warn(
      `[Engine] Degenerate output suppressed (${_deg.reason}) — provider=${provider} model=${wireModel} ` +
        `chars=${reply.length} ${JSON.stringify(_deg.detail || {})}`,
    );
    reply = DEGENERATE_REPLACEMENT;
  }

  const _cont = planEngineContinue({
    reply,
    provider,
    usedTools: Array.isArray(ctx.toolCallLog) && ctx.toolCallLog.length > 0,
    continueCount: ctx.continueCount || 0,
  });
  if (_cont.action === "continue") {
    ctx.continueCount = _cont.count;
    ctx.msgs.push({ role: "user", content: _cont.nudge });
    logger.warn(
      `[Engine] Auto-continue (${_cont.reason}) pass ${_cont.count} — provider=${provider} model=${wireModel}`,
    );
    return { continueRound: true, consecutiveNoToolTurns: ctx.consecutiveNoToolTurns };
  }

  if (shouldInjectAntiStallNudge(provider, ctx.consecutiveNoToolTurns)) {
    ctx.consecutiveNoToolTurns++;
    ctx.msgs.push({ role: "user", content: ANTI_STALL_NUDGE_TEXT });
    logger.warn("[Engine] Anti-stall nudge injected (ctx.consecutiveNoToolTurns=" + ctx.consecutiveNoToolTurns + ")");
    return { continueRound: true, consecutiveNoToolTurns: ctx.consecutiveNoToolTurns };
  }
  return { response: reply, usage };
}

module.exports = {
  _tokenStatsCacheMeta,
  abortGateStopText,
  ABORT_GATE_STOP_TEXT,
  ABORT_GATE_MERGE_TEXT,
  finalizeOpenAIReply,
  resolveProviderTurnClamps,
  applyVisionRouting,
  stripPdfVisionEscapeTools,
  resolveWireIdentity,
  anthropicRound,
  openAICompatRound,
};
