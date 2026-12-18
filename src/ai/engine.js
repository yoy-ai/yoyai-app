/**
 * YOY AI Engine v1.0 — core agentic loop: Message → Context Assembly → LLM Call → Tool Execution → Response.
 * Multi-provider tool chains + universal failover + token budget + streaming + per-message cost tracking.
 */

const fs = require("fs");
const path = require("path");
const visionDetector = require("./vision-detector");
const logger = require("../runtime/logger.js");
const { UniversalFailover } = require("./failover");
const { computePromptCacheSplit } = require("./prompt-cache-split");
const { shouldSplitForCache, supportsExplicitCacheParams, supportsCacheKeyHint } = require("./provider-cache-profiles");
const {
  buildTuningParams,
  requiresPreservedThinking,
  getProviderTuning,
  assistantReplayContent,
} = require("./provider-tuning");
const { normalizeContentChunks } = require("./content-chunks");
const { streamOpenAI, streamAnthropic } = require("./streaming");
const { providerError } = require("../runtime/describe-error.js");
const providerNative = require("./provider-native");
const { applyEngineToolMethods } = require("./engine-tool-methods"); // AME C635

const {
  resolveProviderTurnClamps,
  applyVisionRouting,
  stripPdfVisionEscapeTools,
  resolveWireIdentity,
  anthropicRound,
  openAICompatRound,
} = require("./engine-provider-clamps"); // COMPLEXITY BATCH 4 (row 8.0)
const { TOOL_PROVIDERS_NATIVE, buildAnthropicThinking, anthropicCacheControl } = require("./engine-helpers");
const { callOpenAICompatible, callAnthropic } = require("./provider-adapters");
// qa/telemetry is excluded from production builds — graceful fallback to null stub
let createTelemetryLogger;
try {
  createTelemetryLogger = require("../qa/telemetry").createTelemetryLogger;
} catch {
  createTelemetryLogger = () => null;
}

// ── Helper family split (AME C37) — engine-helpers.js holds module-scope
// helpers verbatim (message assembly, token-stats, endpoints, registry gates,
// deep-reasoning params). Single seam; facade exports unchanged (r43).
const {
  buildEngineUserMessageParts,
  getTokenStatsSummary,
  getEndpointForProvider,
  modelSupportsNativePdf,
  _registryApiName,
  ENDPOINTS,
  MAX_TOOL_ROUNDS,
  isDeepReasoningModel,
  resolveProviderTimeout,
  ANTI_STALL_MAX_CONSECUTIVE,
  shouldUseParallelToolCalls,
  applyReasoningParams,
  buildReasoningParams,
  DEEP_REASONING_TIMEOUT_MS,
  STREAMING_TURN_TIMEOUT_MS,
} = require("./engine-helpers");

// [w1122] Scaffolding echo guard: never show the user our own prompt scaffolding back as an answer.
// (Ported 2026-11-22 from window-sandbox fc15fe04f. The sibling import of ollama-model-resolver is NOT taken here —
// that module does not exist on Mac yet; it comes with its own commit.)
const { isScaffoldingEcho, stripScaffoldingEcho } = require("./reply-sanitizer");
const { resolveOllamaModel } = require("./ollama-model-resolver");

class AIEngine {
  constructor(options = {}) {
    this.dataDir = options.dataDir || "";
    this.failover = new UniversalFailover({ dataDir: this.dataDir });
    this.toolExecutor = options.toolExecutor || null;
    this.securityConfig = options.securityConfig || { lockedMode: true };

    this.onToolCall = options.onToolCall || null;
    this.onToolResult = options.onToolResult || null;
    this.onFailover = options.onFailover || null;
    this.onStream = options.onStream || null;
    this.onProviderInfo = options.onProviderInfo || null;

    this.telemetry = createTelemetryLogger({
      dataDir: this.dataDir,
      releaseVersion: require("../runtime/build-info").releaseTag(),
      qaMode: process.argv.includes("--qa-mode") || process.env.YOY_QA_MODE === "1",
    });

    this.failover.on("failover", (event) => {
      this.telemetry.logEvent(
        "fallback_triggered",
        {
          fallbackType: "provider_failover",
          reason: event.reason,
          from: event.from,
          to: event.to,
        },
        { process: "provider" },
      );
      if (this.onFailover) this.onFailover(event.from, event.to, event.reason);
    });
  }

  setToolExecutor(executor) {
    this.toolExecutor = executor;
  }
  setSecurityConfig(config) {
    this.securityConfig = config;
  }

  async processMessage(userText, systemPrompt, apiKeys, options = {}) {
    const {
      attachments,
      conversationHistory,
      timeout = 60000,
      routePlan = null,
      preflight = null,
      attachmentManifest = null,
      recentAssetHandles = [],
    } = options;
    const messages = this._buildMessages(systemPrompt, userText, attachments, conversationHistory, {
      routePlan,
      preflight,
      attachmentManifest,
      recentAssetHandles,
    });

    if (messages._hasImages && apiKeys.length > 1) {
      const visionKeys = apiKeys.filter((k) => visionDetector.detect(k.provider, k.model || ""));
      const otherKeys = apiKeys.filter((k) => !visionKeys.includes(k));
      if (visionKeys.length > 0) {
        apiKeys = [...visionKeys, ...otherKeys];
        logger.debug(`[Engine] Vision priority: reordered keys — ${visionKeys.map((k) => k.provider).join(",")} first`);
      }
    }

    let tools = this._getAvailableTools();
    const MAX_TOOLS = 100;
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
    if (hasPreparedPdfVision) {
      tools = tools.filter((t) => !["read_file", "save_file"].includes(t.function?.name));
      logger.debug(
        "[Engine] Prepared PDF vision turn detected — removing file tools to prevent sandbox/path hallucination",
      );
    }
    if (tools.length > MAX_TOOLS) {
      const priorityNames = new Set([
        "generate_image",
        "take_screenshot",
        "shell_exec",
        "open_url",
        "speak",
        "web_search",
        "clipboard_read",
        "clipboard_write",
        "keyboard_type",
        "press_key",
      ]);
      const priority = tools.filter((t) => priorityNames.has(t.function?.name));
      const rest = tools.filter((t) => !priorityNames.has(t.function?.name));
      tools = [...priority, ...rest].slice(0, MAX_TOOLS);
      logger.debug(
        `[Engine] Tools capped: ${tools.length}/${tools.length + rest.length - (tools.length - priority.length)} (max ${MAX_TOOLS})`,
      );
    }

    logger.debug(`[Engine] Tools: ${tools.length} — [${tools.map((t) => t.function?.name).join(", ")}]`);
    const toolCallLog = [];

    const result = await this.failover.callWithFailover(
      apiKeys,
      messages,
      { tools, timeout },
      async (keyEntry, msgs, opts) => {
        return await this._callProvider(keyEntry, msgs, opts.tools, toolCallLog, timeout);
      },
    );

    // [w1122] A small local model sometimes answers by parroting our own system
    // prompt ("## QUERY-AWARE CONTEXT (per-message)..."). That is not an answer:
    // trim it if a real answer trails the dump, otherwise report an honest failure
    // so the empty-reply guard turns it into a retry card instead of garbage.
    if (result.success && typeof result.response === "string" && isScaffoldingEcho(result.response)) {
      const _cleaned = stripScaffoldingEcho(result.response);
      logger.warn(
        `[Engine] model echoed prompt scaffolding (${result.response.length} chars) - ${_cleaned ? "trimmed" : "discarded"}`,
      );
      if (_cleaned) {
        result.response = _cleaned;
      } else {
        result.success = false;
        result.response = "";
        result.error = "The model echoed its own instructions instead of answering - try again";
      }
    }

    if (result.success) {
      this.telemetry.logEvent(
        "provider_selected",
        {
          provider: result.provider || null,
          model: result.model || null,
          toolCount: tools.length,
        },
        { process: "provider" },
      );
    }
    if (this.onProviderInfo) {
      if (result.success) {
        this.onProviderInfo(result.provider, result.model);
      } else if (result.provider && result.model) {
        // v1.5.213: report the provider that ACTUALLY returned (even on partial
        // error) so the UI reflects reality instead of a stale preferred-model.
        this.onProviderInfo(result.provider, result.model, { error: result.error });
      }
    }

    return {
      ...result,
      toolCalls: toolCallLog,
    };
  }

  async _callProvider(keyEntry, messages, tools, toolCallLog, timeout) {
    // ── COMPLEXITY BATCH 4 (row 8.0, 2026-11-17): per-provider clamp rules
    // live in ./engine-provider-clamps.js — one function per family over a
    // shared ctx. This orchestrator keeps ONLY ordering + error envelope.
    // Family rounds return { continueRound: true } or the final
    // { response, usage } — behaviour byte-identical (pinned: p26-u002, w5f).
    const turn = resolveProviderTurnClamps(this, keyEntry, messages, tools, timeout);
    const provider = turn.provider;
    const apiKey = turn.apiKey;
    // [2026-11-23 00:10 Charles, ported from window-sandbox 61cdf9c88] A local request may only name a model that is
    // INSTALLED. The renderer's catalogue default (llama3.3:70b) and the engine defaults otherwise 404 on every turn,
    // and the failover list drains to an EMPTY reply that gets reported as success. Resolve against /api/tags first.
    let model = turn.model;
    if (provider === "ollama") {
      try {
        const _resolved = await resolveOllamaModel(model, {
          baseUrl: keyEntry.baseUrl || keyEntry.baseURL || keyEntry.endpoint,
          preferred: keyEntry.model,
        });
        if (_resolved && _resolved.model && _resolved.model !== model) {
          logger.info(
            `[Engine] local model "${model}" is not installed — using "${_resolved.model}" (installed: ${(_resolved.available || []).join(", ") || "none listed"})`,
          );
          model = _resolved.model;
        }
      } catch (_e) {
        // A resolver failure must not kill the turn: fall through with the requested model and say so.
        logger.warn(`[Engine] local model resolve skipped: ${_e.message}`);
      }
    }
    timeout = turn.timeout;
    const msgs = turn.msgs;
    applyVisionRouting(provider, model, messages, msgs);
    tools = stripPdfVisionEscapeTools(messages, tools);
    const { supportsTools, supportsToolsOpenAI, supportsToolsAnthropic, wireModel } = resolveWireIdentity(
      provider,
      model,
      tools,
    );

    // [U2 m-64380a85 2026-10-23] Anti-stall: count consecutive no-tool-call turns.
    // Reasoning models (GPT family) sometimes answer in prose instead of calling
    // tools; after 2 such turns we inject a continuation nudge instead of
    // surrendering the turn ("talks, then stops doing"). OpenAI only.
    let consecutiveNoToolTurns = 0;
    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
      let response, data;

      if (provider === "anthropic") {
        ({ response, data } = await this._callAnthropic(
          apiKey,
          wireModel,
          msgs,
          supportsToolsAnthropic && round < MAX_TOOL_ROUNDS ? tools : [],
          timeout,
        ));
      } else if (TOOL_PROVIDERS_NATIVE.includes(provider)) {
        // [2026-10-23 all-provider audit] google/cohere speak their native wire
        // format via provider-native.js; the adapter normalises the response to
        // the OpenAI choices shape, so the shared hardened tool loop below
        // (truncation guard, anti-stall, tool execution, MAX_TOOL_ROUNDS)
        // handles them UNCHANGED. Streaming passes onStream through.
        ({ response, data } = await providerNative[provider === "google" ? "callGemini" : "callCohere"](
          apiKey,
          wireModel,
          msgs,
          supportsTools && round < MAX_TOOL_ROUNDS ? tools : [],
          timeout,
          {
            onStream: this.onStream,
          },
        ));
      } else {
        ({ response, data } = await this._callOpenAICompatible(
          apiKey,
          wireModel,
          provider,
          msgs,
          supportsToolsOpenAI && round < MAX_TOOL_ROUNDS ? tools : [],
          timeout,
        ));
      }

      if (!response.ok) {
        // [launch row 27.0] the old bare-message throw flattened the provider
        // envelope one level too shallow — 285 log lines read `data: { error:
        // [Object] }` and lost the root cause. providerError keeps name/status/
        // provider/model/reqId both in the message AND as machine fields.
        throw providerError(data, { status: response.status, provider, model: wireModel });
      }

      // [2026-10-23 all-provider audit] Native adapters (google/cohere) return
      // the SAME OpenAI `choices` shape as _callOpenAICompatible, so we simply
      // FALL THROUGH into the one hardened block below — truncation guard,
      // anti-stall nudge, tool execution and usage normalisation stay
      // single-sourced (no duplicated loop to drift out of sync).

      const act =
        provider === "anthropic"
          ? await anthropicRound({ engine: this, provider, wireModel, msgs, toolCallLog, data })
          : await openAICompatRound({
              engine: this,
              provider,
              wireModel,
              msgs,
              toolCallLog,
              data,
              consecutiveNoToolTurns,
            });
      if (act && act.continueRound) {
        if (typeof act.consecutiveNoToolTurns === "number") {
          consecutiveNoToolTurns = act.consecutiveNoToolTurns;
        }
        continue;
      }
      return act;
    }

    throw new Error("Too many tool call rounds (max " + MAX_TOOL_ROUNDS + ")");
  }

  async _callOpenAICompatible(apiKey, model, provider, messages, tools, timeout) {
    return callOpenAICompatible({
      apiKey,
      model,
      provider,
      messages,
      tools,
      timeout,
      onStream: this.onStream,
      userRegion: _userRegion,
    });
  }

  async _callAnthropic(apiKey, model, messages, tools, timeout) {
    return callAnthropic({ apiKey, model, messages, tools, timeout, onStream: this.onStream });
  }
  async _callGoogle(apiKey, model, messages, timeout) {
    return providerNative.callGemini(apiKey, model, messages, [], timeout, {});
  }

  async _callCohere(apiKey, model, messages, timeout) {
    return providerNative.callCohere(apiKey, model, messages, [], timeout, {});
  }

  _extractGoogleResponse(data) {
    if (!data) return "No response";
    if (data.error) return "Error: " + (data.error.message || JSON.stringify(data.error));
    return data.candidates?.[0]?.content?.parts?.[0]?.text || "No response";
  }

  _extractCohereResponse(data) {
    if (!data) return "No response";
    if (data.message) return data.text || data.message;
    return data.text || "No response";
  }

  // ── Tool family split (AME C635) — _sanitizeToolResultForModel /
  // _executeTool / _getAvailableTools live in ./engine-tool-methods.js,
  // prototype-wired after the class (mixin house style, cf. C32).

  _buildMessages(systemPrompt, userText, attachments, conversationHistory, executionPlan = {}) {
    const messages = [];

    if (systemPrompt) {
      messages.push({ role: "system", content: systemPrompt });
    }

    if (conversationHistory && conversationHistory.length > 0) {
      const recent = conversationHistory.slice(-20);
      for (const msg of recent) {
        messages.push({
          role: msg.role === "assistant" ? "assistant" : "user",
          content: msg.text || msg.content || "",
        });
      }
    }

    const routePlan = executionPlan?.routePlan || null;
    const preflight = executionPlan?.preflight || null;
    const userMessagePlan = buildEngineUserMessageParts({
      userText,
      attachments,
      routePlan,
      preflight,
      recentAssetHandles: executionPlan?.recentAssetHandles || [],
    });

    messages.push({ role: "user", content: userMessagePlan.content });
    messages._hasImages = userMessagePlan.hasImages;
    messages._imageAttachments = userMessagePlan.imageAttachments;
    messages._routePlan = routePlan;
    messages._preflight = preflight;
    messages._forcedImageMode = userMessagePlan.imageMode;
    messages._visionOnlyPdf = !!userMessagePlan.visionOnlyPdf;
    messages._rawPdfDocuments = userMessagePlan.rawPdfDocuments || [];
    messages._providerFallbackText = userMessagePlan.providerFallbackText;

    return messages;
  }

  _getDefaultModel(provider) {
    const defaults = {
      minimax: "MiniMax-M3",
      openai: "gpt-5.5",
      anthropic: "claude-sonnet-5",
      google: "gemini-3.5-flash",
      "x-ai": "grok-4.6",
      qwen: "qwen3.8-max",
      cohere: "command-r-plus",
      // [FIX 2026-11-19 Alex] was "llama3.2" — a model that is NOT installed on
      // this fleet (nor shipped by default), so every fallback to the provider
      // default 404'd. qwen2.5:3b is the app-wide documented local fallback
      // (advanced-tab + local-ai-setup both use it).
      ollama: "qwen2.5:3b",
      lmstudio: "default",
      deepseek: "deepseek-v4.1-flash",
      groq: "gpt-oss-120b",
      mistral: "mistral-large-latest",
      perplexity: "sonar",
    };
    return defaults[provider] || "gpt-4o-mini";
  }

  getHealthSummary(keys) {
    return this.failover.getHealthSummary(keys);
  }
  getCostSummary() {
    return this.failover.getCostSummary();
  }
  getFailoverLog(limit) {
    return this.failover.getFailoverLog(limit);
  }
  async testAllKeys(keys) {
    return this.failover.testAllKeys(keys, async (keyEntry, msgs) => {
      const provider = keyEntry.provider;
      const model = keyEntry.model || this._getDefaultModel(provider);
      // [P0 2026-10-09] zai-coding clamp — see _callProvider note above.
      const _cpm =
        (provider === "zai-coding" || provider === "zai_coding") &&
        typeof model === "string" &&
        /^glm-/.test(model) &&
        !/flash/.test(model)
          ? "glm-5.3-flash"
          : model;
      const wireModel = _registryApiName(_cpm) || _cpm;

      if (provider === "anthropic") {
        const { response, data } = await this._callAnthropic(keyEntry.key, wireModel, msgs, [], 15000);
        if (!response.ok) throw providerError(data, { status: response.status, provider, model: wireModel });
        const text = (data.content || [])
          .filter((b) => b.type === "text")
          .map((b) => b.text)
          .join("");
        return { response: text };
      } else if (provider === "google") {
        const { response, data } = await this._callGoogle(keyEntry.key, model, msgs, 15000);
        if (!response.ok) throw providerError(data, { status: response.status, provider, model });
        return { response: this._extractGoogleResponse(data) };
      } else {
        const { response, data } = await this._callOpenAICompatible(keyEntry.key, wireModel, provider, msgs, [], 15000);
        if (!response.ok) throw providerError(data, { status: response.status, provider, model: wireModel });
        // [W5d] ContentChunk[] normalization (Mistral reasoning turns).
        return { response: normalizeContentChunks(data.choices?.[0]?.message?.content).content || "" };
      }
    });
  }

  resetStats() {
    this.failover.reset();
  }
}

// [AME C635] wire carved tool-execution family onto the prototype
applyEngineToolMethods(AIEngine);

module.exports = {
  AIEngine,
  buildEngineUserMessageParts,
  getTokenStatsSummary,
  isDeepReasoningModel,
  resolveProviderTimeout,
  buildReasoningParams,
  DEEP_REASONING_TIMEOUT_MS,
  STREAMING_TURN_TIMEOUT_MS,
};

// [FIX 2026-09-15] setApiRegion previously wrote an implicit global while readers used this._userRegion — region switch had NO effect.
let _userRegion = "international";

// Set the API region (international or china)
function setApiRegion(region) {
  _userRegion = region === "china" ? "china" : "international";
}

module.exports.setApiRegion = setApiRegion;
