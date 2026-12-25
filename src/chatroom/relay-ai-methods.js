// relay-ai-methods.js — AI calling methods extracted from relay.js
// Methods: callAI, logFailure, callAIWithTools  (context family -> relay-context-methods.js)
// Applied as prototype mixin to ChatroomRelay class

const chatroomFs = require("./chatroom-fs");
const logger = require("../runtime/logger");
const fs = require("fs");
const path = require("path");

// Import getPath from runtime/paths (single source of truth)
// FIX 2026-09-07: relay-utils.js never exported getPath — require() succeeded but
// .getPath was undefined, so the catch fallback never ran and getPath stayed
// undefined → "getPath is not a function" on every ContextReset snapshot save
// (WARRIOR_WAKEUP.md silently never written since path migration).
let getPath;
try {
  getPath = require("../runtime/paths").getPath;
} catch (e) {
  getPath = () => ".";
}

// ── Defensive sanitizer: strip image_url parts when the model is text-only ──
// ROOT CAUSE: pasting from a DOCX/clipboard can create a black image attachment
// that becomes an image_url content part. If it survives in HISTORY (not just the
// current message) and reaches a text-only model (e.g. deepseek), the provider
// rejects it with "unknown variant image_url, expected text". This strips
// image_url from ALL messages in the array when the provider is non-vision.
const visionDetector = require("../ai/vision-detector");
// [2026-12-24] registry-driven default models (no hardcoded literals in the call path)
const registryDefaults = require("../ai/registry-default-model");
const { delegateVisionDescription } = require("./vision-delegation");
const { buildRelayUserContent } = require("./relay-helpers"); // [FIX 2026-09-15] referenced undeclared
const { makeProviderEndpoints, makeToolCallEndpoints } = require("./relay-endpoint-table-family"); // [AME C660/C661] verbatim table bands
const { makeSupportsTools } = require("./relay-supports-tools-family"); // [AME C662] verbatim supportsTools band
function _sanitizeImageUrlForTextOnly(messages, provider, model) {
  try {
    const supportsVision = visionDetector.detect(provider, model || "");
    if (supportsVision) return messages; // vision-capable — leave as-is
    let changed = false;
    for (const msg of messages) {
      if (Array.isArray(msg.content)) {
        const hasImage = msg.content.some((pp) => pp && pp.type === "image_url");
        if (hasImage) {
          msg.content = msg.content
            .filter((pp) => pp && pp.type !== "image_url")
            .map((pp) => (pp && pp.type === "text" ? pp : null))
            .filter(Boolean);
          changed = true;
        }
      }
    }
    if (changed) {
      logger.debug(
        `[relay-ai-methods] Stripped image_url parts from ${messages.length} message(s) for text-only ${provider}/${model}`,
      );
    }
  } catch (e) {
    logger.debug("[relay-ai-methods] sanitizeImageUrl error:", e.message);
  }
  return messages;
}

// ── single-owner AI call steps (COMPLEXITY split, queue row cc96) ────────────
// Each step lifted from proto.callAI (CC96 vs 30 allowed) so the prototype
// method reads as a linear pipeline; behaviour unchanged. Verbose literals
// re-encoded compact (#3630 house style) — output byte-identical.

const _PROVIDER_PREFIX_TABLE = [
  ["MiniMax", "minimax"],
  ["gpt", "openai"],
  ["o3", "openai"],
  ["claude", "anthropic"],
  ["gemini", "google"],
  ["grok", "x-ai"],
  ["qwen", "qwen"],
  ["glm", "zai-coding"],
];

function _resolveProviderName(model, providerHint) {
  // Determine provider from hint or model name (prefix order preserved verbatim)
  if (providerHint) return providerHint;
  for (const [prefix, name] of _PROVIDER_PREFIX_TABLE) {
    if (model.startsWith(prefix)) return name;
  }
  return "minimax";
}

function _clampZaiCodingModel(provider, model) {
  // [P0 2026-10-09] zai-coding clamp: flagship glm-5.3 -> fake 429 "1113" on the
  // coding endpoint (plan mismatch, NOT balance). Flash family is plan-covered.
  if (
    (provider === "zai-coding" || provider === "zai_coding") &&
    typeof model === "string" &&
    /^glm-/.test(model) &&
    !/flash/.test(model)
  ) {
    // [2026-12-24] registry-driven: ask the registry for zai's economy/flash model
    // instead of hardcoding an id that goes stale when Z.AI renames it.
    const economy = registryDefaults.resolveLegacyDefault("zai", "glm-5.3-flash");
    logger.warn("[RELAY] zai-coding clamp: " + model + " not covered by coding plan — forcing " + economy);
    return economy;
  }
  return model;
}

async function _budgetPreflight(relay) {
  // v1.5.162: Budget pre-flight check before cloud model call.
  // Returns the early-return result object, or null to proceed.
  if (!relay.tokenBudgetManager) return null;
  const budgetCheck = await relay.tokenBudgetManager.isWithinBudget(2000);
  if (!budgetCheck.allowed) {
    logger.debug(`[Budget] Blocked: ${budgetCheck.reason}`);
    // Fall through to local model or return budget message
  }
  const downgradeCheck = await relay.tokenBudgetManager.shouldDowngrade("medium");
  if (downgradeCheck.downgrade) {
    logger.debug(`[Budget] Downgrade: ${downgradeCheck.reason || downgradeCheck.suggestedTier}`);
    if (downgradeCheck.suggestedTier === "local") {
      // Return early - cannot proceed with cloud model
      return { response: "Token budget exhausted. Please top up or wait for next cycle.", budgetBlocked: true };
    }
  }
  return null;
}

async function _callViaOllamaBridge(provider, relay, model, systemPrompt, text) {
  // v1.5.160: Use OllamaBridge for Ollama provider if available (better feature support)
  if (provider !== "ollama" || !relay.ollamaBridge) return null;
  try {
    const messages = [
      { role: "system", content: systemPrompt },
      { role: "user", content: text },
    ];
    const ollamaResult = await relay.ollamaBridge.chat(messages, model, {
      temperature: 0.7,
      top_p: 0.9,
      top_k: 40,
      max_tokens: 2048,
    });
    logger.debug(`[OllamaBridge] Response from ${ollamaResult.model} in ${ollamaResult.evalCount} tokens`);
    return { response: ollamaResult.content };
  } catch (e) {
    console.error("[OllamaBridge] Error:", e.message);
    // Fall back to HTTP call below
    return null;
  }
}

function _buildAnthropicUserContent(text, imageAttachments) {
  // Anthropic uses different format - vision uses source blocks
  let anthropicUserContent;
  if (imageAttachments.length > 0) {
    // [FIX 2026-09-15] hasVision never existed; the vision branch never ran
    anthropicUserContent = [];
    for (const img of imageAttachments) {
      // Resolve vision data: prefer dataUri, then read from file on disk
      let _anthropicImgData = img.dataUri || null;
      let _anthropicMediaType = img.mimeType || "image/jpeg";
      if (!_anthropicImgData?.startsWith("data:") && (img.localPath || img.url?.startsWith("file://"))) {
        try {
          const fPath = img.localPath || img.url.replace(/^file:\/\/+/, "");
          const _buf = chatroomFs.readFileSync(fPath);
          _anthropicImgData = "data:" + _anthropicMediaType + ";base64," + _buf.toString("base64");
        } catch (_) {
          if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
        }
      }
      if (_anthropicImgData?.startsWith("data:")) {
        const [header, base64Data] = _anthropicImgData.split(",");
        _anthropicMediaType = header.match(/data:([^;]+)/)?.[1] || _anthropicMediaType;
        anthropicUserContent.push({
          type: "image",
          source: { type: "base64", media_type: _anthropicMediaType, data: base64Data },
        });
      } else if (img.url?.startsWith("http")) {
        anthropicUserContent.push({ type: "image", source: { type: "url", url: img.url } });
      }
    }
    if (text) anthropicUserContent.push({ type: "text", text: text });
  } else {
    anthropicUserContent = text;
  }
  return anthropicUserContent;
}

async function _callGoogleGemini(apiKey, model, systemPrompt, text) {
  // Google Gemini uses different format (own request/response cycle, returns early)
  const headers = { "Content-Type": "application/json" };
  const googleEndpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model || "gemini-2.0-flash"}:generateContent?key=${apiKey}`;
  try {
    const response = await fetch(googleEndpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({ contents: [{ parts: [{ text: systemPrompt + "\n\n" + text }] }] }),
      signal: AbortSignal.timeout(60000),
    });
    const data = await response.json();
    if (!response.ok) return { response: "Error: " + (data.error?.message || response.status) };
    const reply = data.candidates?.[0]?.content?.parts?.[0]?.text || "No response";
    return { response: reply };
  } catch (e) {
    return { response: "Error: " + e.message };
  }
}

function _buildCallAIRequest(opts) {
  const { provider, apiKey, model, systemPrompt, text, messages, imageAttachments, customOptions, relay } = opts;
  // Provider request-format switch: Anthropic source-blocks / Cohere / OpenAI-compatible
  let headers, body;
  if (provider === "anthropic" || provider === "anthropic-claude") {
    headers = { "Content-Type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" };
    body = {
      // [2026-12-24] was the dead literal "claude-sonnet-4-20250514" (registry removed it).
      // resolveLegacyDefault heals only a dead id → same-family successor (claude-sonnet-5-5).
      model: model || registryDefaults.resolveLegacyDefault("anthropic", "claude-sonnet-4-20250514"),
      max_tokens: 4096,
      system: systemPrompt,
      messages: [{ role: "user", content: _buildAnthropicUserContent(text, imageAttachments) }],
    };
  } else if (provider === "cohere") {
    headers = { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` };
    body = { model: model || "command-r-plus", message: text, preamble: systemPrompt };
  } else {
    // OpenAI-compatible (MiniMax, OpenAI, xAI, Qwen, Ollama, LM Studio, custom endpoints)
    const authHeader = customOptions.authHeader || "Authorization";
    const authPrefix = customOptions.authPrefix !== undefined ? customOptions.authPrefix : "Bearer ";
    headers = { "Content-Type": "application/json", [authHeader]: `${authPrefix}${apiKey}` };
    const outboundModel = model || relay.getDefaultModel(provider);
    logger.debug(
      `[ModelProof] Outbound request provider=${provider} requested=${model || "default"} resolved=${model || "default"} outbound=${outboundModel}`,
    );
    body = { model: outboundModel, messages };
  }
  return { headers, body };
}

function _extractAIReply(data) {
  // Parse response - handle different provider formats
  return (
    data.choices?.[0]?.message?.content || // OpenAI/MiniMax/xAI
    data.content?.[0]?.text || // Anthropic
    data.text || // Cohere
    data.output?.[0]?.text || // Qwen
    data.response ||
    "No response"
  );
}

function _parseAIUsage(data) {
  return data.usage || data.prompt_tokens
    ? {
        input_tokens: data.prompt_tokens || data.usage?.prompt_tokens || 0,
        output_tokens: data.completion_tokens || data.usage?.completion_tokens || 0,
      }
    : null;
}

async function _recordAIUsage(relay, data, usage, currentModel) {
  // v1.5.162: Record token usage after model call
  if (!relay.tokenBudgetManager || !usage) return;
  const totalTokens = (usage.input_tokens || 0) + (usage.output_tokens || 0);
  // [C773] Surface provider-reported cached prompt tokens so the gate
  // ledger bills only fresh tokens (see TBM _recordUsageLocked).
  const cachedTokens =
    data.usage?.prompt_tokens_details?.cached_tokens ||
    data.usage?.cache_read_input_tokens ||
    data.usage?.prompt_cache_hit_tokens ||
    0;
  if (totalTokens > 0) {
    // [C771 刀1] Wire per-thread + input/output meta so byThread and
    // estCostUsd actually populate (TBM already supports it; the call
    // site was dropping it => 75.7M tokens with zero cost visibility).
    // Observability only — no budgeting decision reads estCostUsd.
    await relay.tokenBudgetManager
      .recordUsage(totalTokens, currentModel, "direct", {
        threadId: relay._requestTopicId || "home",
        inputTokens: usage.input_tokens || 0,
        outputTokens: usage.output_tokens || 0,
        cachedTokens,
      })
      .catch((e) => {
        logger.warn(`[Budget] recordUsage failed (non-fatal): ${e && e.message ? e.message : String(e)}`);
      });
    logger.debug(`[Budget] Recorded ${totalTokens} tokens`);
  }
}

async function _fetchCallAIReply(opts) {
  const { endpoint, headers, body, relay, model } = opts;
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000), // 30s timeout
    });
    const data = await response.json();

    logger.debug("[Chatroom] AI status:", response.status, "data:", JSON.stringify(data).substring(0, 200));

    // Check for API error responses
    if (!response.ok) {
      const errMsg = data.error?.message || data.message || `HTTP ${response.status}`;
      return { response: "Error: " + errMsg };
    }

    const usage = _parseAIUsage(data);
    await _recordAIUsage(relay, data, usage, model);

    return { response: _extractAIReply(data), usage };
  } catch (e) {
    // v1.5.197: Downgrade to console.log — Ollama connection refused is expected when Ollama not running (not a crash)
    logger.debug("[Chatroom] AI call error (safe fallback):", e.message);
    return { response: "Error: " + e.message };
  }
}

// ── single-owner tool-loop steps (COMPLEXITY split, queue row cc55) ──────────
// Each step lifted from proto.callAIWithTools (CC55 vs 30 allowed) so the
// prototype method reads as a linear pipeline; behaviour unchanged. Verbose
// literals re-encoded compact (#3630 house style) — sections byte-verbatim.

// When the active chat model cannot see, ask a vision-capable model (chosen
// from the user's own API-key preference order) to describe the image and
// hand that text to the chat model. Never throws; "" means "no delegation".
async function _visionDelegationNote({ provider, model, attachments, apiKeys, context }) {
  try {
    const hasImages = (attachments || []).some((a) => a && a.type === "image");
    if (!hasImages) return "";
    const res = await delegateVisionDescription({ provider, model, attachments, apiKeys, context });
    if (!res || !res.ok) {
      logger.debug("[Vision] no delegation: " + (res && res.reason ? res.reason : "unknown"));
      return "";
    }
    logger.debug("[Vision] delegated " + res.count + " image(s) to " + res.provider + "/" + res.model);
    return res.text;
  } catch (e) {
    logger.debug("[Vision] delegation error: " + e.message);
    return "";
  }
}

function _toolLoopVisionHead(provider, model, attachments, routePlan) {
  // Route/vision prelude: image route mode + vision flags + debug trail.
  const assetRoutes = Array.isArray(routePlan?.assetRoutes) ? routePlan.assetRoutes : [];
  const imageRoute = assetRoutes.find((r) => r.assetType === "image") || null;
  const imageMode = imageRoute?.mode || "raw";
  const imageAttachments = (attachments || []).filter((a) => a.type === "image" && a.url);
  const hasImages = imageAttachments.length > 0;
  // [2026-12-24] probe with the registry default when no model was supplied
  const modelToTest = model || registryDefaults.resolveLegacyDefault("openai", "gpt-4o");
  const supportsVision = visionDetector.detect(provider, modelToTest);
  logger.debug(
    "[callAIWithTools] Vision: images=" +
      hasImages +
      " model=" +
      modelToTest +
      " supportsVision=" +
      supportsVision +
      " route=" +
      imageMode,
  );
  return { imageMode, supportsVision };
}

async function _toolLoopBudgetGate(relay) {
  // [C772 刀A 2026-11-08] Budget pre-flight for the tool loop — usage-layer
  // enforcement parity with callAI (v1.5.162). Soft-landing: a healthy account
  // is never touched. Only a truly exhausted budget (>=95% per
  // shouldDowngrade, or free tier) returns budgetBlocked BEFORE any spend.
  // 80% band only logs a warning — no model swap, no behavior change.
  // Boss red-line 2026-11-08: system prompt untouched; usage layer only.
  if (!relay.tokenBudgetManager) return null;
  const budgetCheck = await relay.tokenBudgetManager.isWithinBudget(2000);
  if (!budgetCheck.allowed && relay.tokenBudgetManager.tier === "free") {
    logger.debug("[Budget-Tools] Free tier — cloud tool-loop blocked: " + budgetCheck.reason);
    return {
      response: "Token budget exhausted. Please top up or wait for next cycle.",
      budgetBlocked: true,
    };
  }
  const downgradeCheck = await relay.tokenBudgetManager.shouldDowngrade("medium");
  if (downgradeCheck.downgrade) {
    logger.warn("[Budget-Tools] Downgrade band: " + (downgradeCheck.reason || downgradeCheck.suggestedTier));
    if (downgradeCheck.suggestedTier === "local") {
      // >=95% of monthly budget (or free tier) — refuse spend, same
      // contract as the callAI pre-flight (caller treats non-"Error:"
      // responses as final; budgetBlocked flag is machine-readable).
      return {
        response: "Token budget exhausted. Please top up or wait for next cycle.",
        budgetBlocked: true,
      };
    }
    // 80% band: warn only. Loop proceeds unchanged — soft landing.
  }
  return null;
}

function _buildToolRoundRequest(opts) {
  const { apiKey, messages, tools, supportsTools, round, maxRounds, provider, customOptions } = opts;
  let model = opts.model; // zai-coding clamp below may rewrite flagship -> flash
  // One loop round's request body + endpoint + auth headers.
  const body = { model, messages };
  if (supportsTools && round < maxRounds) {
    body.tools = tools;
    body.tool_choice = "auto";
  }

  // Determine endpoint — updated 2026-03-30: full provider coverage
  // [AME C661] endpoint table extracted byte-verbatim -> ./relay-endpoint-table-family.js
  const endpoints = makeToolCallEndpoints();
  const endpoint = customOptions.endpoint || endpoints[provider] || endpoints.minimax;
  // [P0 2026-10-09] zai-coding clamp — see [RELAY] note above.
  if (
    (provider === "zai-coding" || provider === "zai_coding") &&
    typeof model === "string" &&
    /^glm-/.test(model) &&
    !/flash/.test(model)
  ) {
    // [2026-12-24] registry-driven economy pick (see _clampZaiCodingModel)
    const _clamped = registryDefaults.resolveLegacyDefault("zai", "glm-5.3-flash");
    logger.warn("[RELAY-TOOLS] zai-coding clamp: " + model + " not covered by coding plan — forcing " + _clamped);
    model = _clamped;
  }
  logger.debug("[RELAY-TOOLS] Provider: " + provider + " | Model: " + model + " | Endpoint: " + endpoint);

  const _authHeader = customOptions.authHeader || "Authorization";
  const _authPrefix = customOptions.authPrefix !== undefined ? customOptions.authPrefix : "Bearer ";
  const headers = {
    "Content-Type": "application/json",
    [_authHeader]: `${_authPrefix}${apiKey}`,
  };
  return { body, endpoint, headers, model };
}

function _finalizeToolLoopReply(relay, reply, fileToolsCalled) {
  // v1.5.86: Image injection safeguard for legacy path + Layer 3 guard.
  if (relay._lastToolImages && relay._lastToolImages.length > 0) {
    for (const imgEntry of relay._lastToolImages) {
      const imgUrl = typeof imgEntry === "string" ? imgEntry : imgEntry.dataUri;
      if (!reply.includes(imgUrl.substring(0, 60))) {
        logger.debug(`[Legacy] 🖼️ Injecting image URL that AI omitted`);
        reply += `\n\n![Generated Image](${imgUrl})`;
      }
    }
    relay._lastToolImages = [];
  }

  // Layer 3: Smart post-response guard — detect claimed file outputs without tool calls
  if (fileToolsCalled.length === 0 && reply.length > 100) {
    const _claimPatterns = [
      /report (?:has been |is )?(?:saved|created|generated|completed)/i,
      /(?:file|document|spreadsheet|diagram) (?:has been |is )?(?:saved|created|generated)/i,
      /(?:saved|created|generated) (?:the |a )?(?:report|document|file|spreadsheet|diagram)/i,
      /full (?:audit|report|analysis) (?:saved|complete)/i,
    ];
    const _claimedFile = _claimPatterns.some((p) => p.test(reply));
    if (_claimedFile) {
      console.warn("[Layer 3] ⚠️ AI claimed file output but no file-creation tool was called. Prefixing warning.");
      reply =
        "⚠️ Note: I described a file output but did not actually create the file. Let me fix this now.\n\n" + reply;
    }
  }
  return reply;
}

function applyAIMethods(proto) {
  proto.callAI = async function (apiKey, model, text, systemPrompt, providerHint, attachments, customOptions = {}) {
    const provider = _resolveProviderName(model, providerHint);
    logger.debug("[Chatroom] Calling AI:", provider, "/", model);

    // Provider endpoint map (OpenAI-compatible format unless noted)
    // Updated 2026-03-30: full provider coverage aligned with registry v2
    // [AME C660] endpoint table extracted byte-verbatim -> ./relay-endpoint-table-family.js
    const endpoints = makeProviderEndpoints(model);

    // Custom endpoint: use supplied endpoint if provider=custom or customOptions.endpoint provided
    const endpoint = customOptions.endpoint || endpoints[provider] || endpoints.minimax;
    model = _clampZaiCodingModel(provider, model);
    logger.debug("[RELAY] Provider: " + provider + " | Model: " + model + " | Endpoint: " + endpoint);
    const imageAttachments = (attachments || []).filter((a) => a.type === "image" && a.url);
    const hasImages = imageAttachments.length > 0;
    // [2026-12-24] probe with the registry default when no model was supplied
    const modelToTest = model || registryDefaults.resolveLegacyDefault("openai", "gpt-4o");
    const supportsVision = visionDetector.detect(provider, modelToTest);
    logger.debug(
      `[Chatroom] Vision check: provider=${provider} model=${modelToTest} supportsVision=${supportsVision} images=${hasImages}`,
    );

    const _visionNote = await _visionDelegationNote({
      provider,
      model: modelToTest,
      attachments,
      apiKeys: this.config && this.config.apiKeys,
      context: text,
    });
    const _userText = _visionNote ? text + "\n\n" + _visionNote : text;

    const relayContentPlan = await buildRelayUserContent({
      userText: _userText,
      attachments,
      routePlan: null,
      preflight: null,
      supportsVision,
      recentAssetHandles: this.recentAssetHandles,
    });
    const userContent = relayContentPlan.userContent;

    const messages = _sanitizeImageUrlForTextOnly(
      [
        { role: "system", content: systemPrompt },
        { role: "user", content: userContent },
      ],
      provider,
      model,
    );

    const budgetBlock = await _budgetPreflight(this);
    if (budgetBlock) return budgetBlock;

    const ollamaResult = await _callViaOllamaBridge(provider, this, model, systemPrompt, text);
    if (ollamaResult) return ollamaResult;

    if (provider === "google") {
      return await _callGoogleGemini(apiKey, model, systemPrompt, text);
    }

    const { headers, body } = _buildCallAIRequest({
      provider,
      apiKey,
      model,
      systemPrompt,
      text,
      messages,
      imageAttachments,
      customOptions,
      relay: this,
    });
    return await _fetchCallAIReply({ endpoint, headers, body, relay: this, model });
  };

  // Log a failure for learning
  // logFailure (failure_log.json persistence) extracted to relay-failure-log-methods.js
  // (2026-11-04, AME C634) — same prototype-mixin house style as the C36 context seam.
  require("./relay-failure-log-methods").applyFailureLogMethods(proto);

  // Context methods (generateSessionSummary, _saveContextSnapshot, _autoContextReset)
  // extracted to relay-context-methods.js (2026-10-18, AME C36) — same prototype-mixin house style.
  require("./relay-context-methods").applyContextMethods(proto);

  // Tool-call execution batch extracted to relay-tool-exec-methods.js
  // (2026-11-04, AME C638) — same prototype-mixin house style as the C36 seam.
  require("./relay-tool-exec-methods").applyToolExecMethods(proto);

  // Call AI with tool-use support (multi-turn tool loop)
  proto.callAIWithTools = async function (
    apiKey,
    model,
    userText,
    systemPrompt,
    provider,
    tools,
    attachments,
    routePlan = null,
    preflight = null,
    customOptions = {},
  ) {
    const { imageMode, supportsVision } = _toolLoopVisionHead(provider, model, attachments, routePlan);

    const _visionNote = await _visionDelegationNote({
      provider,
      model,
      attachments,
      apiKeys: this.config && this.config.apiKeys,
      context: userText,
    });
    const _userText = _visionNote ? userText + "\n\n" + _visionNote : userText;

    const relayContentPlan = await buildRelayUserContent({
      userText: _userText,
      attachments,
      routePlan,
      preflight,
      supportsVision,
      recentAssetHandles: this.recentAssetHandles,
    });
    const userContent = relayContentPlan.userContent;
    if (Array.isArray(userContent) && relayContentPlan.imageAttachments?.length > 0 && imageMode !== "extract") {
      logger.debug("[callAIWithTools] Sending " + relayContentPlan.imageAttachments.length + " routed image(s) to AI");
    }

    // Build conversation messages
    const messages = _sanitizeImageUrlForTextOnly(
      [
        { role: "system", content: systemPrompt },
        { role: "user", content: userContent },
      ],
      provider,
      model,
    );

    // Providers that support function calling via OpenAI-compatible format
    // [AME C662] supportsTools band extracted byte-verbatim -> ./relay-supports-tools-family.js
    const supportsTools = makeSupportsTools(provider, tools);

    const budgetBlock = await _toolLoopBudgetGate(this);
    if (budgetBlock) return budgetBlock;

    // Max tool iterations to prevent infinite loops
    const MAX_TOOL_ROUNDS = 50; // Bumped from 15 — fallback path only
    const _fileToolsCalled = []; // Layer 3: Track file-creation tool calls
    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
      const {
        body,
        endpoint,
        headers,
        model: roundModel,
      } = _buildToolRoundRequest({
        apiKey,
        model,
        messages,
        tools,
        supportsTools,
        round,
        maxRounds: MAX_TOOL_ROUNDS,
        provider,
        customOptions,
      });
      model = roundModel; // clamp persistence: identical to the pre-split local mutation

      // For non-OpenAI-compatible providers, fall back to simple callAI
      if (provider === "anthropic" || provider === "google" || provider === "cohere") {
        return await this.callAI(apiKey, model, userText, systemPrompt, provider, attachments, customOptions);
      }

      try {
        const response = await fetch(endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(60000), // 60s for tool calls (longer)
        });
        const data = await response.json();

        if (!response.ok) {
          const errMsg = data.error?.message || data.message || `HTTP ${response.status}`;
          return { response: "Error: " + errMsg };
        }

        const choice = data.choices?.[0];
        if (!choice) return { response: "No response from AI" };

        // Check if AI wants to call tools
        if (choice.finish_reason === "tool_calls" || choice.message?.tool_calls?.length > 0) {
          const toolCalls = Array.isArray(choice.message?.tool_calls) ? choice.message.tool_calls : [];
          logger.debug(`[Tools] AI requesting ${toolCalls.length} tool call(s) in round ${round + 1}`);

          // Add assistant's tool-call message to conversation in normalized format
          messages.push({
            role: "assistant",
            content: choice.message?.content || "",
            tool_calls: toolCalls,
          });

          await this._executeToolCallBatch(toolCalls, {
            messages,
            _fileToolsCalled,
            round,
          });

          // Continue loop - AI will process tool results and either call more tools or respond
          continue;
        }

        // AI returned a normal text response (no more tool calls)
        const reply = _finalizeToolLoopReply(this, choice.message?.content || "No response", _fileToolsCalled);
        return { response: reply };
      } catch (e) {
        return { response: "Error: " + e.message };
      }
    }

    return { response: "Error: Too many tool call rounds (max " + MAX_TOOL_ROUNDS + ")" };
  };

  // â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
  // WAVE 9: LOCAL AI QUERY — Qwen2.5 via OllamaBridge
  // Called when: no cloud keys configured, cloud fails, or simple
}

module.exports = { applyAIMethods };
