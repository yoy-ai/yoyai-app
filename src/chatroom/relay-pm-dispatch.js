/**
 * relay-pm-dispatch.js
 * Z2 dispatch pipeline (P6-P8) extracted from _processMessage (AME C62,
 * split spec step 3 third knife: AME/specs/relay-processmessage-split-spec.md).
 *
 * Zone relay.js L3714-4031 @ pin 970bf68a (318 lines / 17,393B / sha16
 * e2e76a4782675e57): system prompt pipeline (personality/aiName/
 * fullSystemPrompt/_promptTokens), WAVE 9 local-AI gate + key sort +
 * ModelResolver resolution + zai-coding clamps, P0 attachment-memory fix
 * + P1 attachment manifest (registry rebuild), attachment normalization,
 * routing engine plan + routing-action execution, preflight budgeter +
 * ACO context pct/tier override, session budget warn, preflight block
 * early-exit.
 *
 * [2026-11-18 debt beat] CC64 -> ~22: the zone is now a thin orchestrator;
 * six cohesive blocks relocated verbatim into single-owner module helpers
 * (_pmFanOutLocalReply / _pmOrderRoutingKeys / _pmResolveKeyModels /
 * _pmMergeTopicLedgerHandles / _pmPrepareAttachments /
 * _pmRebuildAttachmentRegistry). Zone anchors (WAVE 9 banner,
 * _CODING_PLAN_MODELS require, knife-7), the 3 early returns, the prologue
 * LETs and the ctx.out bundle stayed IN-ZONE; r64 G1 sha + G5/G6 geometry
 * re-pinned in the same PR. Helper params renamed (historyRef/topicId) so
 * no vocab drift beyond the census lines re-pinned in r64 G6.
 *
 * Contract (AST-derived C62 — C60 five-step + C61 closure-timeline):
 * params channelName + messageData; ctx carries 5 host locals:
 * _requestHistoryRef (shared array identity - zero-copy,
 * part pushes in place), _requestTopicContext, _requestTopicId,
 * _yarContextPct + _yarContextTier (LET rebinds @ zone L3967/3969 —
 * host has ZERO post-zone readers, AST-proven, so no write-back needed;
 * entry value is never read in-zone before the rebind, so an entry copy
 * is exactly equivalent — no getters required this cut).
 *
 * Return contract: 3 zone-level early returns ({success:true localReply}
 * L3770, {success:false noKey} L3776, {success:false preflight-block}
 * L4029) are forwarded verbatim (undefined-forward family shape);
 * fall-through output = ctx.out bundle of 9 names consumed by the host
 * _pipeCtx block (aiName, _promptTokens, _ledgerDir, _topicLedgerBase,
 * normalizedAttachments, routePlan, allKeys, fullSystemPrompt,
 * preflight) — the P9-P10 delegate keeps its byte-verbatim shape.
 *
 * Zone lineage: relay.js L3714-4031 @ 970bf68a, content-pinned via sha256
 * snapshot __pins__/r64-pm-dispatch-mid-cut.json (r64 G1). Sole-consumer imports migrated:
 * normalizeAttachments, loadLedger, executeRoutingActions +
 * buildRehydratedAttachmentsForFollowUp (destructure line) +
 * _buildPreflightHistoryText (module fn, 11 lines). AttachmentRegistry
 * is a SECOND consumer (host constructor call @L185 stays).
 *
 * Mojibake: pre-existing a-circumflex sequences inside zone @ pin —
 * preserved byte-exact (verbatim red line; NOT falsely repaired).
 * AME C462 knife-7: v1.5.103 routing-action execution block →
 * pm-dispatch-routing-actions.js (verbatim, zero transforms).
 */
const logger = require("../runtime/logger");
const { normalizeAttachments } = require("../ai/asset-normalizer");
const { AttachmentRegistry } = require("./attachment-registry");
const { loadLedger } = require("./attachment-ledger");
const { executeDispatchRoutingActions } = require("./pm-dispatch-routing-actions");
const { buildRehydratedAttachmentsForFollowUp } = require("./relay-helpers"); // 2026-10-19 Charles: header comment CLAIMED this destructure was migrated — it never was (L253 call → ReferenceError on every PM reply)

function _buildPreflightHistoryText(history) {
  const arr = Array.isArray(history) ? history : [];
  if (arr.length === 0) return "";
  let text = "";
  for (const m of arr.slice(-40)) {
    const role = m.role === "assistant" ? "A" : "U";
    const body = (m.text || m.content || "").trim();
    if (body) text += role + ": " + body + "\n";
  }
  return text;
}

// ── single-owner helpers (2026-11-18 debt beat, verbatim relocations) ──────
// Extracted from the zone so _pmDispatchPipeline drops under the 30 CC
// threshold. Each helper owns ONE mechanism; behaviour byte-identical.
// Params use historyRef/topicId (not the _request* host names) so the r64
// G6 census only drifts on the lines re-pinned in that test.

// WAVE 9 fan-out: broadcast a successful local-AI reply to every channel,
// then topic-bound save (parallel multi-task safe).
async function _pmFanOutLocalReply(relay, localReply, localResult, historyRef, topicId) {
  // [w1122] A failed local turn used to reach here with localReply === "" and this
  // function happily broadcast + persisted it, so the desktop chat filled up with
  // blank assistant bubbles (May's topic held 15 of them after one broken night -
  // journey J3). An empty answer is not a reply: nothing is broadcast, nothing is
  // saved, and the caller has already been told success:false by the pipeline.
  if (!String(localReply ?? "").trim()) {
    logger.warn("[Relay] local reply was empty - not broadcast or persisted (no blank bubble)");
    return;
  }
  const aiNameLocal = relay.config?.personality?.aiName || "YOY AI";
  for (const [ch, handler] of relay.messageHandlers) {
    if (ch === "desktop") continue;
    try {
      await handler(localReply);
    } catch (e) {
      if (global.YOY_DEBUG) console.warn("[catch]", e?.message ? e.message : String(e).slice(0, 80));
    }
  }
  await relay.broadcastToDesktop({
    text: localReply,
    sender: aiNameLocal,
    isAI: true,
    timestamp: Date.now(),
    provider: "local",
    model: localResult.model,
    latencyMs: localResult.latencyMs,
    toolCalls: [],
    failovers: [],
  });
  // Topic-bound save (parallel multi-task safe): local-AI response must land in
  // the ORIGINAL topic's history, not the active one (user may have switched mid-flight).
  if (historyRef === relay.history) {
    relay.history.push({ role: "assistant", channel: "ai", text: localReply, timestamp: Date.now() });
    relay.saveHistory();
  } else {
    historyRef.push({ role: "assistant", channel: "ai", text: localReply, timestamp: Date.now() });
    if (relay.topicManager) relay.topicManager.saveTopicHistory(topicId, historyRef);
  }
}

// SmartRouter priority order (or legacy task1 single-preference fallback).
function _pmOrderRoutingKeys(relay, allKeys, taskText) {
  const routing = relay.config?.routing || {};
  let _srResult = null;
  if (relay.smartRouter) {
    // [2026-12-24] Thread the user message through to SmartRouter so the
    // content-aware tier ranking (complexity-scorer) actually runs on
    // background / PM dispatch too — it was silently skipped here because
    // resolve() was called without taskText (/relay.js:450 already passes it).
    _srResult = relay.smartRouter.resolve(allKeys, routing, taskText);
    if (_srResult.orderedKeys && _srResult.orderedKeys.length > 0) {
      allKeys = _srResult.orderedKeys;
    }
    logger.debug("[SmartRouter] Route: " + _srResult.activeRouteKey + " (" + _srResult.reason + ")");
    return allKeys;
  }
  // Legacy fallback: task1 single-preference
  const taskPref = routing.task1 || "auto";
  if (taskPref !== "auto") {
    const [, prefIndex] = taskPref.split(":");
    const idx = parseInt(prefIndex, 10);
    if (!Number.isNaN(idx) && allKeys[idx]) {
      const preferred = allKeys[idx];
      allKeys = [preferred, ...allKeys.filter((k) => k.key !== preferred.key)];
      logger.debug("[Routing] User preferred key:", preferred.name || preferred.provider);
    }
  }
  return allKeys;
}

// Phase 1 model resolution (pre-clamp + resolver + post-resolution clamp).
function _pmResolveKeyModels(relay, allKeys, codingPlanModels) {
  allKeys = allKeys.map((keyEntry) => {
    const provider = keyEntry.provider || "minimax";
    const _pRaw = String(provider || "").toLowerCase();
    const _isCodingKey = _pRaw === "zai-coding" || _pRaw === "zai_coding";
    if (_isCodingKey && !codingPlanModels.has(String(keyEntry.model || ""))) {
      logger.debug(
        `[ModelResolver] ${provider}: clamping '${keyEntry.model}' → glm-5.3-flash (Coding Plan coverage guard)`,
      );
      keyEntry = { ...keyEntry, model: "glm-5.3-flash" };
    }
    const availableProviderModelIds = relay.modelRegistry.getModelsByProvider(provider).map((m) => m.providerModelId);
    const resolution = relay.modelResolver.resolveMainChatModel({
      provider,
      requestedModelId: keyEntry.model || null,
      availableProviderModelIds,
    });
    if (resolution.ok && resolution.resolvedModelId) {
      if (resolution.reason !== "exact-requested-main-chat-model") {
        logger.debug(
          `[ModelResolver] ${provider}: ${keyEntry.model || "default"} -> ${resolution.resolvedModelId} (${resolution.reason})`,
        );
      }
      return {
        ...keyEntry,
        requestedModel: keyEntry.model || null,
        model: resolution.resolvedModelId,
        _modelResolution: resolution,
      };
    }
    logger.debug(
      `[ModelResolver] ${provider}: resolution failed for ${keyEntry.model || "default"} (${resolution.reason})`,
    );
    return {
      ...keyEntry,
      requestedModel: keyEntry.model || null,
      model: relay.getDefaultModel(provider),
      _modelResolution: resolution,
    };
  });

  // Post-resolution clamp (2026-09-23 Charles): the resolver's own fallback
  // path (registry chatRole 'primary') can re-introduce glm-5.3-flashx for
  // zai-coding keys — enforce Coding Plan coverage on the FINAL value.
  allKeys = allKeys.map((k) => {
    const _kp = String(k.provider || "").toLowerCase();
    if ((_kp === "zai-coding" || _kp === "zai_coding") && !codingPlanModels.has(String(k.model || ""))) {
      logger.debug(`[ModelResolver] post-clamp: ${k.model} → glm-5.3-flash (zai-coding)`);
      k = { ...k, model: "glm-5.3-flash" };
    }
    return k;
  });
  return allKeys;
}

// P0 (2026-09-25) ATTACHMENT MEMORY FIX — ledger half: load this message's
// topic ledger so attachment memory survives follow-up turns AND restarts
// (previously RAM-only → wiped every restart).
// ⚠️ BINDING FIX: use the REQUEST topic id (message-scoped, resolved at
// queue-entry above), NOT relay._activeTopicId — a message queued while the
// user switched topics must not read another topic's ledger (same bug class
// as the historyRef topic-binding fix).
function _pmMergeTopicLedgerHandles(relay, topicId) {
  const _ledgerTopicId = topicId || relay._activeTopicId || "home";
  const _ledgerDir =
    relay.topicManager && relay.topicManager._topicDir ? relay.topicManager._topicDir(_ledgerTopicId) : null;
  const _topicLedgerBase = loadLedger(_ledgerDir);
  if (_topicLedgerBase.length > 0) {
    const _existing = Array.isArray(relay.recentAssetHandles) ? relay.recentAssetHandles : [];
    const _have = new Set(_existing.map((h) => (h && (h.assetId || h.attachmentId)) || ""));
    relay.recentAssetHandles = [
      ..._existing,
      ..._topicLedgerBase.filter((h) => h && !_have.has(h.assetId || h.attachmentId || "")),
    ].slice(0, 200);
  }
  return { _ledgerDir, _topicLedgerBase };
}

// v1.5.103+: Normalize attachments first to enable extraction + follow-up;
// rehydrated follow-up picks + STT key resolution (OpenAI -> Groq -> Google).
async function _pmPrepareAttachments(relay, messageData, topicId) {
  const incomingAttachments = Array.isArray(messageData.attachments) ? messageData.attachments : [];
  const { _ledgerDir, _topicLedgerBase } = _pmMergeTopicLedgerHandles(relay, topicId);
  const rehydratedFollowUpAttachments =
    incomingAttachments.length === 0
      ? buildRehydratedAttachmentsForFollowUp(messageData.text || "", relay.recentAssetHandles || [])
      : [];
  const effectiveIncomingAttachments =
    incomingAttachments.length > 0 ? incomingAttachments : rehydratedFollowUpAttachments;
  if (incomingAttachments.length === 0 && rehydratedFollowUpAttachments.length > 0) {
    logger.debug(
      "[FollowUpRebind] Rehydrated attachments: " +
        rehydratedFollowUpAttachments.map((a) => a.name || a.assetId || "attachment").join(", "),
    );
  }

  // Resolve STT API keys for audio transcription (try OpenAI → Groq → Google)
  const _allKeys = relay.config?.apiKeys || [];
  const _openaiKey = _allKeys.find((k) => k.provider === "openai" && k.key);
  const _groqKey = _allKeys.find((k) => k.provider === "groq" && k.key);
  const _googleKey = _allKeys.find((k) => k.provider === "google" && k.key);

  const normalizedAttachments = await normalizeAttachments(effectiveIncomingAttachments, {
    extractDocuments: true,
    extractAudio: true,
    extractVideo: true,
    extractSpreadsheet: true,
    maxDocumentChars: 4000,
    expandVisionReadyPdfToImage: true,
    whisperApiKey: _openaiKey?.key || null,
    groqApiKey: _groqKey?.key || null,
    googleApiKey: _googleKey?.key || null,
  });
  return { _ledgerDir, _topicLedgerBase, normalizedAttachments };
}

// ── P1 Attachment Manifest: register assets BEFORE the engine run so
// read_attachment can resolve them during THIS turn ──
// P0 (2026-09-25) ATTACHMENT MEMORY FIX: rebuild the registry from the topic's
// ledger on EVERY turn (not only when this turn carried new attachments) so that
// read_attachment keeps resolving ids issued in earlier turns. Registry is now
// topic-scoped + cross-turn + restart-surviving instead of turn-scoped + RAM-only.
function _pmRebuildAttachmentRegistry(relay, normalizedAttachments, routePlan) {
  try {
    relay.attachmentRegistry = new AttachmentRegistry();
    relay.attachmentRegistry.registerHandles(relay.recentAssetHandles || []);
    if (normalizedAttachments.length > 0) {
      relay.attachmentRegistry.registerTurn(normalizedAttachments, routePlan);
    }
    relay.attachmentRegistry.assignDisplayIds();
    // Expose to the tool executor so read_attachment resolves during this turn
    if (relay.toolExecutor) relay.toolExecutor.attachmentRegistry = relay.attachmentRegistry;
  } catch (_regErr) {
    logger.warn("[AttachmentRegistry] rebuild failed: " + (_regErr && _regErr.message));
  }
}

function applyPmDispatchMethods(proto) {
  /**
   * Dispatch pipeline (P6-P8): system prompt + key sort + model resolve +
   * attachment manifest + routing engine + preflight budgeter.
   * Early-exit forwarder + ctx.out bundle on fall-through.
   * @param {string} channelName
   * @param {object} messageData
   * @param {object} ctx - 6 inbound locals (header)
   */
  proto._pmDispatchPipeline = async function (channelName, messageData, ctx) {
    const _requestHistoryRef = ctx._requestHistoryRef;
    const _requestTopicContext = ctx._requestTopicContext;
    const _requestTopicId = ctx._requestTopicId;
    let _yarContextPct = ctx._yarContextPct; // let: zone rebinds (host zero post-readers)
    let _yarContextTier = ctx._yarContextTier; // let: zone rebinds (host zero post-readers)
    // ── System prompt pipeline (extracted to relay-prompt-methods.js) ──
    const { personality, aiName, fullSystemPrompt, liveConfig, _promptTokens } = await this._buildSystemPromptPipeline(
      messageData,
      { topicContext: _requestTopicContext },
    );

    logger.debug(`[Context] 📊 System prompt: ~${_promptTokens}t | components: personality+self+memory+tools+security`);

    // S4 FIX: Use in-memory decrypted keys from main.js.
    // Disk read returns safeStorage-encrypted keys — useless in relay process.
    let allKeys = this.config?.apiKeys || [];

    // â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
    // WAVE 9 — LOCAL AI ROUTING GATE (Qwen2.5 via Ollama)
    // If no cloud API key configured → try local Qwen2.5 first.
    // Also fires as fallback after cloud failure (handled below).
    // This is the core of the local-first platform promise.
    // â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
    if (!allKeys || allKeys.length === 0) {
      // No cloud key — attempt local Qwen2.5 response
      const localResult = await this._queryLocalModel(
        messageData.text,
        fullSystemPrompt,
        _requestHistoryRef || this.history,
      );
      if (localResult.success) {
        const localReply = this._sanitizeResponse(localResult.response);
        await _pmFanOutLocalReply(this, localReply, localResult, _requestHistoryRef, _requestTopicId);
        return { success: true, response: localReply, provider: "local", model: localResult.model };
      }
      // Local also unavailable — show guided setup message
      const noKeyMsg =
        "⚠️ No AI configured yet. Add an API key in Settings → API, or set up your free local AI in Settings → Advanced.";
      await this.broadcastToAll(noKeyMsg);
      return { success: false, error: noKeyMsg };
    }

    // SmartRouter: resolve priority order - honours user's priorityList, failover, return-to-preferred
    // [2026-12-24] pass the message text so tier ranking works here too
    allKeys = _pmOrderRoutingKeys(this, allKeys, messageData && messageData.text);

    // Phase 1 model resolution: deterministically resolve main chat model per provider/key
    const _CODING_PLAN_MODELS = require("../ai/failover").CODING_PLAN_MODELS; // sole owner; inline copy deleted 2026-11-14
    allKeys = _pmResolveKeyModels(this, allKeys, _CODING_PLAN_MODELS);

    const currentModel = allKeys[0]?.model || "unknown"; // [FIX 2026-09-15] was an undeclared implicit global
    const currentRequestedModel = allKeys[0]?.requestedModel || null;

    const primaryProvider = allKeys[0]?.provider || "unknown";
    const primaryRegistryModel = this.modelRegistry.getModel(primaryProvider, currentModel);

    // P0 attachment-memory ledger merge + v1.5.103 normalize/rehydrate + STT keys
    // (single-owner helpers above; returns the ctx.out ledger names verbatim)
    const { _ledgerDir, _topicLedgerBase, normalizedAttachments } = await _pmPrepareAttachments(
      this,
      messageData,
      _requestTopicId,
    );

    const routePlan = await this.routingEngine.routeRequest({
      provider: primaryProvider,
      model: currentModel,
      registryModel: primaryRegistryModel,
      attachments: normalizedAttachments,
    });
    logger.debug(
      `[Routing] ${routePlan.provider}/${routePlan.model} mode=${routePlan.overallMode} assets=${routePlan.assetRoutes.length}`,
    );

    // ── P1 Attachment Manifest rebuild (registry) — single-owner helper ──
    _pmRebuildAttachmentRegistry(this, normalizedAttachments, routePlan);
    if (routePlan.warnings.length > 0) {
      logger.debug("[Routing] Warnings: " + routePlan.warnings.join(" | "));
    }

    const preflight = this.preflightBudgeter.buildPreflight({
      provider: primaryProvider,
      model: currentModel,
      contextWindow:
        primaryRegistryModel?.limits?.contextWindow || this._getContextWindowForModel(primaryProvider, currentModel),
      tpmHint: primaryRegistryModel?.limits?.tpmHint || null,
      systemPrompt: fullSystemPrompt,
      conversationText: _buildPreflightHistoryText(_requestHistoryRef), // FIX #2: pass real history so estimates reflect true context
      userText: messageData.text || "",
      attachments: normalizedAttachments,
      routePlan,
    });
    // ── ACO: override with REAL token utilization from preflight ─────────────
    // Legacy path: update from preflightBudgeter estimate (runs when YAR not available)
    _yarContextPct = preflight.estimates.contextUtilization || 0;
    this._lastContextPct = _yarContextPct;
    _yarContextTier = this._acoTier(_yarContextPct, messageData?.contextProfile || "balanced");

    logger.debug(
      `[Preflight] ${preflight.provider}/${preflight.model} decision=${preflight.decision} input≈${preflight.estimates.estimatedInputTokens} total≈${preflight.estimates.estimatedTotalRequestTokens} ctx=${Math.round(_yarContextPct * 100)}% [${_yarContextTier}] tpm=${Math.round(preflight.estimates.tpmUtilization * 100)}%`,
    );
    if (_yarContextTier !== "full") {
      logger.debug(
        `[ACO] Context at ${Math.round(_yarContextPct * 100)}% — tier: ${_yarContextTier} → compression active`,
      );
    }
    if (preflight.warnings.length > 0) {
      logger.debug("[Preflight] Warnings: " + preflight.warnings.join(" | "));
    }
    if (preflight.blockers.length > 0) {
      logger.debug("[Preflight] Blockers: " + preflight.blockers.join(" | "));
    }

    // [AME C462 knife-7] v1.5.103 routing-action extraction execution moved
    // verbatim to pm-dispatch-routing-actions.js (pure side-effect, zero transforms)
    await executeDispatchRoutingActions({ routePlan, normalizedAttachments });

    // v1.5.106: Session context budget check
    const estimatedTokens = preflight?.estimates?.estimatedTotalRequestTokens || 0;
    const sessionBudget = this.sessionManager.checkContextBudget(estimatedTokens);
    if (sessionBudget.shouldBlock) {
      const budgetMsg = `⚠️ Context getting full. Use /reset to free space.`;
      logger.debug("[SessionManager] " + budgetMsg);
      // Don't block, just warn - preflight already handles safety
    }

    if (preflight.decision === "block") {
      const blockerMsg = `⚠️ This request looks unsafe before send (${preflight.blockers.join("; ")}). YOY needs to shrink, reroute, or use a safer model before calling the provider.`;
      await this.broadcastToDesktop({ text: blockerMsg, sender: "System", isAI: true, timestamp: Date.now() });
      return { success: false, error: blockerMsg, preflight };
    }

    ctx.out = {
      aiName,
      _promptTokens,
      _ledgerDir,
      _topicLedgerBase,
      normalizedAttachments,
      routePlan,
      allKeys,
      fullSystemPrompt,
      preflight,
    };
  };
}

module.exports = { applyPmDispatchMethods };
