const { DEFAULT_CONTEXT_WINDOW } = require("../runtime/sdk/context-defaults");
// PERF-FIX-LOADED-v2 ← if you see this in logs, the fix is active
// ============================================
// YOY Simple Chatroom Relay - v1.5.202
// All channels connect here - Desktop is the central hub
// NOW WITH: Full Multimodal Asset Pipeline
// v1.5.104: Normalized assets + extraction + routing + preflight
// ============================================

const { BrowserWindow, ipcMain } = require("electron"); // single electron owner — local re-requires deleted
const fs = require("fs");
const path = require("path");
const logger = require("../runtime/logger"); // MUST be early — used throughout module scope
const { getPath, getDataDir } = require("../runtime/paths"); // canonical path map
const { stripToolMarkup, hasToolMarkup, createStreamStripper } = require("./sanitize-tool-markup");

// sharp intentionally NOT imported at top level — libvips conflict with Internal AI pipeline causes crashes.
// All image compression uses Electron nativeImage instead (see preprocessImageForVision + relay delivery).
// [Wave 1 Cleanup] Removed: ContextManager — unified through SDK context.js
const { ModelCapabilityRegistry } = require("../ai/model-capability-registry");
const registryLoader = require("../ai/registry-loader");
// [Wave 1 Cleanup] Removed: USAPAssembler — merged into relay context assembly
// [V1 Cleanup] StateExtractor import removed — OperationalStateStore is null stub in Pure DCI
const { ModelResolver } = require("../ai/model-resolver");
const { PreflightBudgeter } = require("../ai/preflight-budgeter");
const { RoutingEngine } = require("../ai/routing-engine");
// P1 Attachment Manifest — registry for lazy-load attachment reads
const { AttachmentRegistry } = require("./attachment-registry");
const { SessionManager } = require("../ai/session-manager");
const visionDetector = require("../ai/vision-detector"); // Phase 1: auto vision detection

// ROAL (Runtime-Owned Agentic Loop) removed 2026-04-14 — fully superseded by SDK Agent (YAR).
// ROAL only fired when this.yar was null, which never happens in production. roal.js kept for reference.
const { OllamaBridge } = require("../runtime/ollama-bridge");
const { FirstRunSetup } = require("../runtime/first-run-setup");

// v1.5.161: Token Budget Manager - Wave 10 (per-user token budgets for Pro tier)

// Output cap constants — shared with SDK agent path for consistent behaviour
const { setDeepWorkTrigger, setExecutor } = require("../runtime/sdk/tools");
const ProductionConfig = require("../runtime/production-config");
const { buildPersonalityPrompt } = require("./personality-prompt");

const { _resolveRelayConfig, _deriveFailureStatus } = require("./relay-config-helpers"); // AME f303 verbatim move
// v1.5.92: Image preprocessing to reduce TPM usage
// Resize to 512x512 max, convert to JPEG 75% quality
const {
  preprocessImage,
  inferRelayAssetType,
  buildFollowUpAssetMemoryLine,
  detectDocumentFollowUpIntent,
  selectRelevantFollowUpAssets,
  buildFollowUpPromptAssembly,
  buildAttachmentGroundingDirective,
  buildRelayUserContent,
} = require("./relay-helpers");
const { applyConfigMethods } = require("./relay-config-methods");
const { applyPmRoutingMethods } = require("./relay-pm-routing");
const { wireCoreWiring } = require("./relay-core-wiring"); // AME C88 async factory
const { wireInitBootStages } = require("./relay-init-wiring"); // AME C485 factory
const { applyPmHistoryMethods } = require("./relay-pm-history"); // AME C507 mixin
// [A4 read-verify-m4a 2026-12-11] one owner for the YAR lane text after the attachment
// pre-processor (the intake binding predates the pre-processor; see relay-lane-text.js).
const { deriveLaneTextAfterPreprocess } = require("./relay-lane-text");
const { createPmStreamHandlers } = require("./relay-pm-stream"); // AME C502 factory

class ChatroomRelay {
  constructor(options = {}) {
    this.messageHandlers = new Map(); // channel -> callback
    this.history = [];
    this.aiProcessor = null;
    this.config = null;
    this.smartRouter = null;
    this.healthMonitor = null; // API Health Monitor with circuit breaker
    // N5 fix: serial message queue - prevents rapid messages racing / dropping first message
    this._messageQueue = Promise.resolve();
    // ══ TOPIC PARALLELISM (Plan v8): per-topic message queues ════════════════
    // The engine is stateless per call, so each topic can process INDEPENDENTLY.
    // this._topicQueues[topicId] = a serial promise chain for THAT topic only.
    // This lets topic A keep working while the user switches to topic B — true
    // multi-tasking. Fall back to the global _messageQueue for legacy callers.
    this._topicQueues = Object.create(null);
    this._topicDepths = Object.create(null);

    // ── Learning Event Relay — DISABLED (2026-09-12) ──
    // Boss directive: internal learning/checkpoint events are meaningless noise to users
    // on communication apps (Telegram etc). Events stay desktop-renderer-only (in-app toast).
    // Emission side: learning-event-bridge.js (renderer IPC only, no app.emit) + _emitTransparency.
    this._messageQueueDepth = 0;
    this.memorySystem = options.memorySystem || null;
    this.toolExecutor = options.toolExecutor || null;
    // [REMOVED] toolRegistry — dead code, never called at runtime
    this.agentRuntime = options.agentRuntime || null;
    this.aiEngine = null; // v1.0 AI Engine with failover
    this.dataDir = options.dataDir || null;
    // V4 Memory: Tiered context
    this.sessionSummary = null; // Tier 2: summary of messages 51-200
    this._autoResetFired = false; // Context reset: prevent double-firing per session
    this._lastContextPct = 0; // ACO: context utilization (0-1) — updated from ACTUAL API promptTokens
    this._contextWindowCache = new Map(); // ACO: API-queried context windows — keyed by "provider/model"
    // B2 (2026-09-25): learned effective context caps — recorded the moment a
    // provider actually rejects a request as too long. Combined with the
    // registry + API probe via min() in _getContextWindowForModel(), this stops
    // an over-reported window (e.g. glm-5.3 = 1M) from blinding ACO forever.
    this._effectiveContextCap = new Map(); // keyed by "provider/model"
    this.sessionContext = null; // Tier 3: overall session description
    // [Wave 1 Cleanup] Removed: ContextManager — unified through SDK context.js

    // v1.5.106: Session Manager for Context Governance
    // [FIX 2026-09-25] Never null — constructor-default so relay.js:2592/:4310
    // can't crash on messages arriving before/despite async init() (startup race
    // documented as "pre-exists on clean tree" in a3fe7acc). init() still overrides
    // with the shared instance when present.
    this.sessionManager = options.sessionManager || new SessionManager();
    this.modelRegistry = new ModelCapabilityRegistry();
    this.modelResolver = new ModelResolver({ registry: this.modelRegistry });
    this.preflightBudgeter = new PreflightBudgeter();
    this.routingEngine = new RoutingEngine({ registry: this.modelRegistry });
    this.telemetry = null;
    this.recentAssetHandles = [];
    // P1: cross-turn attachment registry (retention 200, manifest ids)
    this.attachmentRegistry = new AttachmentRegistry();
    // v1.5.151: Track recently mentioned files for type-label resolution (e.g., "the spreadsheet" → Budget-RevB.xlsx)
    this.recentlyMentionedFiles = [];
    // v1.5.153: Runtime model profiler - Wave 3 (tracks tier, memory budgets, re-equipment)
    // [Wave 1 Cleanup] Removed: USAPAssembler — merged into relay context assembly

    this.ollamaBridge = null;
    this.firstRunSetup = null;

    // v1.5.161: Token Budget Manager - Wave 10 (per-user token budgets for Pro tier)
    this.tokenBudgetManager = null;

    // SDK runtime — set null here so any early access before init() is safe
    this.yar = null;
    this._missionKilled = false;
    // P5 SCOPED-ABORT: per-topic kill flags so a smart-merge on topic B never
    // suppresses topic A/C's error delivery or poisons their router health.
    this._missionKilledByTopic = new Set();
    this.scheduler = null;

    // ── Relay Readiness Gate ──────────────────────────────────────
    // init() is async but callers (main.js) don't await it. This promise
    // resolves when init() completes, so receiveMessage() can gate on it.
    this._relayReady = null; // set at start of init()
    this._relayReadyResolve = null;

    // ── Smart Message Merge System ──────────────────────────────────
    // When AI is processing and user sends a follow-up message, we
    // intelligently decide: MERGE into current task or QUEUE as new.
    this._isProcessing = false; // true while AI is generating
    this._processingStartTime = 0; // timestamp when processing started
    this._currentMessageText = ""; // the message currently being processed
    this._currentMessageTopic = null; // which topic is currently processing (for per-topic merge)
    this._pendingMergeBuffer = []; // buffered messages waiting for merge decision
    this._mergeDebounceTimer = null; // 400ms debounce before committing merge
    this._mergeDebounceMs = 400; // wait window for additional messages
    this._mergeMaxAge = 120000; // max ms into processing to allow merge (2 min)
    this._mergeAbortFlag = null; // callback to abort current AI run for merge
    this._mergeGeneration = 0; // monotonically increasing merge generation (race guard)

    // ── P3 PARALLEL MULTI-TASKING: per-topic processing registry ──
    // The globals above (_isProcessing etc.) remain for UI/merge backward-compat,
    // but OWNERSHIP is tracked per topic so parallel topic runs don't clobber
    // each other's state (proven hazards: 2026-10-16 P2 experiments E2/E3).
    // Derived rules:
    //   _isProcessing        = _processingByTopic.size > 0
    //   _currentMessageTopic = topic of the MOST RECENTLY started run
    this._processingByTopic = new Map(); // topicId -> { text, startTime }
    this._pendingMergeTopic = null; // topic a smart-merge is buffering for

    // Nerve System — YOY's central nervous system for health monitoring + self-healing
    this.nerveBus = null;
    this._nerveEndpoints = null;

    // ── Renderer readiness gate ─────────────────────────────────────────
    // On startup, relay can receive Telegram messages and begin streaming
    // BEFORE the renderer finishes its async DOMContentLoaded bootstrap and
    // registers stream-chunk / relay-processing-started listeners. IPC events
    // sent during that window are silently dropped → empty bubble, no
    // "thinking" indicator, then the full response dumps in at once.
    // receiveMessage() gates on this promise, resolved when the renderer
    // signals "yoy-renderer-ready" (see index.html bootstrap tail).
    this._rendererReady = false;
    this._rendererReadyResolve = null;
    this._rendererReadyPromise = new Promise((resolve) => {
      this._rendererReadyResolve = resolve;
    });
    // Renderer stream ACK tracking (desktop delivery safety net, 2026-08-23):
    // renderer ACKs every stream-chunk it actually RENDERS (not drops). If a whole
    // stream goes un-ACKed (e.g. topic mismatch dropped every chunk), the relay
    // falls back to broadcastToDesktop so the desktop chatroom never goes blank.
    this._lastRendererStreamAck = null;
    try {
      ipcMain.removeAllListeners("yoy-renderer-ready");
      ipcMain.on("yoy-renderer-ready", () => this._markRendererReady());
      ipcMain.removeAllListeners("yoy-renderer-stream-ack");
      ipcMain.on("yoy-renderer-stream-ack", (_e, data) => {
        if (data?.streamId) this._lastRendererStreamAck = { streamId: data.streamId, ts: Date.now() };
      });
    } catch (_) {
      // Best-effort: renderer IPC registration must not block relay construction.
      logger.debug("[Relay] renderer listener registration skipped:", _?.message || _);
    }
  }

  // Initialize with config
  // Supports both: init(config, dataDir, shared) and init({ config, dataDir, ...shared })
  async init(configOrOptions, dataDir, shared = {}) {
    // ── Readiness gate: create promise that resolves when init() completes ──
    this._relayReady = new Promise((resolve) => {
      this._relayReadyResolve = resolve;
    });
    try {
      // Handle single-object calling convention: init({ dataDir, config, ... })
      let config = configOrOptions;
      if (
        configOrOptions &&
        typeof configOrOptions === "object" &&
        "dataDir" in configOrOptions &&
        !Array.isArray(configOrOptions)
      ) {
        const opts = configOrOptions;
        config = opts.config || opts;
        dataDir = dataDir || opts.dataDir;
        shared = opts.shared || shared;
      }
      this.config = config;
      // [P0 FIX 2026-10-28] Removed dead `this._isHQ` assignment. HQ_CONFIG is
      // never a global (only an instruction-engine constructor param), so the
      // typeof-guard was permanently false, and this._isHQ has ZERO readers
      // repo-wide — a phantom flag that also tripped no-undef. Nothing reads it,
      // so removing it is byte-level behaviour-neutral.
      // [FIX 2026-11-19 Alex] Was `|| "."` — cwd-relative fallback landed source-run
      // instances on <repo>/profile/tasks/system/scheduled.json (May 9284 fleet
      // incident: scheduler ENOENT spam every 10s tick + scheduled tasks silently
      // never firing + repo-tree dirty risk). getDataDir() honors YOY_DATA_DIR /
      // YOY_DATA_ROOT (HQ isolation) and never resolves below the OS data root.
      this.dataDir = dataDir || this.dataDir || getDataDir();
      // [AME C485] Boot-stages band (shared injection + SessionManager auto-create
      // + midnight brief + telemetry + session trusted-tools + HITL approval
      // closure + safeStorage key rehydration + ROAL/Ollama + slack/discord
      // channels + YAR delivery/controllers + ToolExecutor creation + file
      // delivery handler) extracted to src/chatroom/relay-init-wiring.js —
      // fourth async factory. Lineage: C86/C87/C88.
      await wireInitBootStages.call(this, config, dataDir, shared, _resolveRelayConfig);

      // [AME C88] Core wiring band (AI Engine + topics + continuity + orphan
      // truncation + token budget + nerve system + key injection + history
      // restore + watcher rebind) extracted to src/chatroom/relay-core-wiring.js
      // (first ASYNC factory — await wireCoreWiring.call(this, config, dataDir,
      // _resolveRelayConfig)). Lineage: C86/C87 factory.
      await wireCoreWiring.call(this, config, dataDir, _resolveRelayConfig);
    } finally {
      // ── Resolve readiness promise — unblock any waiting receiveMessage() calls ──
      if (this._relayReadyResolve) {
        this._relayReadyResolve();
        this._relayReadyResolve = null;
      }
    }
  }

  // ── Think Depth Premium Gate ────────────────────────────────────────
  // Config/context utility methods extracted to relay-config-methods.js
  // Applied via applyConfigMethods(ChatroomRelay.prototype) at bottom of file

  // RECEIVE message from any channel -> process with AI -> broadcast response

  async _processMessage(channelName, messageData) {
    let _semanticContextHint = null;
    // ── Smart Merge: Mark processing state ──────────────────────────
    this._isProcessing = true;
    this._processingStartTime = Date.now();
    this._currentMessageText = (messageData.text || "").trim();
    // [2026-12-07] THIS run's intake text, captured before parallel-topic globals can be transferred
    // away — the cleanup below must release the intake record that belongs to this run.
    const _intakeText = this._currentMessageText;

    // ── A5 FIX (2026-11-23): a new user send invalidates a prior USER-STOP kill window.
    // Before: abortCurrentMission() set _missionKilled for a flat 5s with no turn id, so
    // Stop-then-send-within-5s made the NEW turn's pipeline checkpoints bail out — the
    // user's fresh message got a suppressed error / empty answer (user-visible hang).
    // Now the kill window is scoped to the turn that was stopped (see
    // _clearUserStopKillOnNewTurn in relay-mission-methods.js).
    if (typeof this._clearUserStopKillOnNewTurn === "function") this._clearUserStopKillOnNewTurn();

    // ── Desktop UI: presence publish (typing indicator + inbound echo) ──────
    // [C65 2026-11-18] Both renderer presence effects migrated byte-verbatim to
    // relay-pm-presence.js (applyPmPresenceMethods). Seam: (channelName,
    // messageData) in, void out; the band reads this._currentMessageText set above.
    await this._pmPresencePublish(channelName, messageData);

    // Z1 topic routing (C58): topic-id binding + per-topic history load/sanitize +
    // request-bound topic context + processing-state registration migrated
    // byte-verbatim to relay-pm-routing.js (applyPmRoutingMethods). ctx carries the
    // four zone outputs back — _requestTopicId / _requestHistoryRef /
    // _requestTopicContext / _p3Topic (spec red line 1 state-passing contract;
    // zone is synchronous, delegate needs no await).
    const _routCtx = { channelName, messageData };
    this._pmTopicRouting(_routCtx);
    const { _requestTopicId, _requestHistoryRef, _requestTopicContext, _p3Topic } = _routCtx;

    // ── Smart Merge: Cleanup wrapper ────────────────────────────────
    const _smartMergeCleanup = () => {
      // [2026-12-07] the turn is over: the same words arriving from now on are a real re-ask
      // (see relay-pm-userintake-family.js — an echo is a copy that arrives while this runs).
      if (typeof this._pmIntakeRelease === "function") this._pmIntakeRelease(_intakeText);
      // P3 PARALLEL: deregister FIRST; only clear globals when no runs remain.
      this._processingByTopic.delete(_p3Topic);
      if (this._processingByTopic.size > 0) {
        // Another topic is still running — transfer globals to it (most recent).
        const _last = [...this._processingByTopic.entries()].pop();
        this._isProcessing = true;
        this._processingStartTime = _last[1].startTime;
        this._currentMessageText = _last[1].text;
        this._currentMessageTopic = _last[0];
      } else {
        this._isProcessing = false;
        this._processingStartTime = 0;
        this._currentMessageText = "";
        this._currentMessageTopic = null;
      }
    };

    // ── User intake (YOY Link history + phone mirror + session/telemetry +
    //    tool-executor source) → relay-pm-userintake-family.js (AME C601 verbatim cut) ──
    // [FIX 2026-11-23 turn-abort] A dedup hit inside _pmUserIntake is a transport
    // echo of a message this relay already turned on — unwind the turn NOW, before
    // the slash gate / dispatch / AI pipeline. #4440 dropped the doubled side
    // effects but this call site ignored the result, so the copy still ran a full
    // second AI turn (one send → two PROMPT-ECHO intakes). _smartMergeCleanup()
    // stands in for the finally-cleanup below, which this return (like the
    // slash-gate return) never reaches, so the topic does not stay registered.
    const _intakeResult = await this._pmUserIntake(channelName, messageData);
    if (_intakeResult && _intakeResult.duplicate) {
      _smartMergeCleanup();
      return { success: true, duplicateDropped: true };
    }

    // ── Slash Commands ─────────────────────────────────────────────────────────
    // [C66 2026-11-18] Pre-AI command gate (confirm-gate init + v1.5.92 dispatch)
    // byte-verbatim -> relay-slash-commands.js (_pmSlashCommandGate). Returns the
    // handler result when matched; undefined = fall through to AI processing.
    const _cmdResult = await this._pmSlashCommandGate(channelName, messageData);
    if (_cmdResult !== undefined) return _cmdResult;
    // If not handled, continue with AI processing below
    const msgText = (messageData.text || "").trim();

    // ── Context auto-reset: check before processing each message ─────────────
    // Fires when history is critically large AND hasn't fired yet this session.
    // PRIMARY trigger: real ACO utilization from previous turn's preflight (≥85% = CORE tier).
    //   This is accurate — accounts for system prompt + tool descriptions overhead.
    // Auto-reset gate: fires when context utilization is critically high.
    // Primary trigger: actual token utilization (0.85+ = CORE/FLOOR tier).
    // Fallback trigger: char count proxy for legacy path.
    // After reset, history is empty and WARRIOR_WAKEUP.md (written by _saveContextSnapshot)
    // is automatically read by context.js on the next turn — continuity preserved.
    // [C64 2026-11-18] Auto-reset gate body (threshold math + reset + notice) migrated
    // byte-verbatim to relay-pm-contextreset.js (applyPmContextResetMethods).
    // Seam: (channelName, _requestHistoryRef, _requestTopicId) in, void back — the band
    // reads this._autoResetFired / this._lastContextPct / this.config inside the mixin.
    await this._pmContextAutoReset(channelName, _requestHistoryRef, _requestTopicId);

    // 1. Add to history — intake band (sanitize + msgEntry build + topic-bound push +
    // immediate save) migrated verbatim to relay-pm-history.js (applyPmHistoryMethods).
    // ctx carries outputs back: _cleanedUserText / _cleanedDisplayText / msgEntry
    // (band is synchronous, delegate needs no await).
    const _histCtx = {
      channelName,
      messageData,
      _semanticContextHint,
      _requestHistoryRef,
      _requestTopicId,
    };
    this._pmHistoryIntake(_histCtx);
    // [REPLAY GUARD 2026-11-06] A fresh generation replayed an already-processed
    // desktop message (identical to the last user entry within the boot window):
    // history was not double-appended; skip the re-broadcast + re-turn too.
    if (_histCtx.duplicateIntake) {
      logger.info(
        `[Relay] [REPLAY-GUARD] skipped replayed message on ${channelName} (identical to last user entry, boot window)`,
      );
      return;
    }
    let { _cleanedUserText, _cleanedDisplayText, msgEntry } = _histCtx;
    // 2. SYNC: Show user message on ALL channels
    // Desktop UI already showed the clean message via sendMessage() before IPC call.
    // broadcastToDesktop is for non-desktop channels (Telegram etc.) and history reloads.
    await this.broadcastToDesktop({
      ...msgEntry,
      text: _cleanedDisplayText,
      sender: channelName === "desktop" ? "You" : `[${channelName}]`,
      attachments: messageData.attachments || undefined,
    });

    // Other channels get the user message too (except the sender)
    const userMsgText =
      channelName === "desktop" ? `[Desktop] ${messageData.text}` : `[${channelName}] ${messageData.text}`;

    // v1.5.160: Forward user image attachments to Telegram (previously only text was forwarded)
    // C63 fan-out cut: image attachment selection + per-channel fan-out + Telegram photo path
    // migrated byte-verbatim to relay-pm-fanout.js (read-only seam, void return).
    await this._pmFanOutUserMessage(channelName, messageData, userMsgText);

    // Z1 gate intercept chain (C57): file-track + security + semantic-detect
    // migrated byte-verbatim to relay-pm-intercept.js — ctx passes msgText in and
    // _semanticContextHint back; non-undefined return = early exit (same shape as
    // the old inline `if (_secResult) return _secResult;`)
    const _gateCtx = { msgText, _semanticContextHint };
    const _gateResult = await this._pmGateInterceptChain(channelName, messageData, _gateCtx);
    _semanticContextHint = _gateCtx._semanticContextHint;
    if (_gateResult !== undefined) return _gateResult;
    // [V1 Cleanup] Operational routing removed — Pure DCI uses fact system
    // _runOperationalRouting() always returns null (stub in relay-operational-methods.js)
    // Main pipeline try/catch — wraps attachment processing through response delivery
    try {
      // â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€
      // ── Attachment pre-processor (extracted to relay-attachment-methods.js) ──
      const _attResult = await this._preprocessAttachments(messageData);
      if (_attResult) {
        messageData = _attResult;
      }
      // [A4 read-verify-m4a 2026-12-11] Intake bound the lane text BEFORE the pre-processor
      // rewrote messageData.text; re-derive it here (rationale: relay-lane-text.js).
      _cleanedUserText = deriveLaneTextAfterPreprocess(_cleanedUserText, messageData, msgEntry);

      const _hasAttachments = Array.isArray(messageData.attachments) && messageData.attachments.length > 0;
      let runtimeResult = null;

      // ── ACO context utilization → relay-pm-aco.js (AME C508 verbatim cut) ───
      // Turn 1: char-based estimate (no API response yet)
      // Turn 2+: ACTUAL promptTokens from previous API response (stored in _lastContextPct)
      const _acoCtx = { _requestHistoryRef, messageData };
      this._pmAcoContext(_acoCtx);
      let _yarContextPct = _acoCtx._yarContextPct;
      let _yarContextTier = _acoCtx._yarContextTier;

      // ── SMARTROUTER PRE-SORT (must run BEFORE YAR) ───────────────
      // SmartRouter re-orders apiKeys so apiKeys[0] = user's preferred model.
      // YAR hardcodes apiKeys[0] as the active provider - so this MUST happen first.
      // Previously SmartRouter ran after YAR (~line 3595) → too late → Gemini always won.
      let _yarConfig = { ...(this.config || {}) };
      let _activeRouteKey = null; // for recordSuccess/recordFailure wiring
      try {
        const _allRawKeys = Array.isArray(_yarConfig.apiKeys) ? _yarConfig.apiKeys.filter((k) => k?.key) : [];
        if (this.smartRouter && _allRawKeys.length > 0) {
          const _routing = _yarConfig.routing || {};
          // [2026-12-23] pass the user's text so the opt-in autoTier ranking can read it.
          // Without routing.autoTier.enabled the third arg is ignored (behaviour unchanged).
          const _srPre = this.smartRouter.resolve(_allRawKeys, _routing, messageData?.text || "");
          if (_srPre.orderedKeys && _srPre.orderedKeys.length > 0) {
            _yarConfig = { ..._yarConfig, apiKeys: _srPre.orderedKeys };
            _activeRouteKey = _srPre.activeRouteKey;
            logger.debug(
              "[SmartRouter→YAR] Pre-sorted keys. Active route:",
              _srPre.activeRouteKey,
              "(",
              _srPre.reason,
              ")",
            );
          }
        }
      } catch (_srErr) {
        logger.debug("[SmartRouter→YAR] Pre-sort failed (non-fatal):", _srErr.message);
      }

      // ── Shared stream handler family → relay-pm-stream.js (C502 verbatim cut) ──
      const _pmStream = createPmStreamHandlers.call(this, _requestTopicId);
      const { _yarStreamId, _yarResponseId, _yarT0, _yarOnStep, _yarOnStream } = _pmStream;

      // --- RUN ZONE (P4: YAR run + attachment path + cascade + stream flush) -> relay-pm-run.js (C63 mid-cut) ---
      const _runCtx = {
        _activeRouteKey,
        _cleanedUserText,
        _hasAttachments,
        _requestHistoryRef,
        _requestTopicContext,
        _requestTopicId,
        _semanticContextHint,
        _yarConfig,
        _yarContextTier,
        _yarOnStream,
        _yarOnStep,
        _yarResponseId,
        _yarStreamId,
        _yarT0,
        _deriveFailureStatus,
        runtimeResult,
        _yarContextPct,
        get _yarEverStreamed() {
          return _pmStream._yarEverStreamed;
        },
        get _yarStreamDone() {
          return _pmStream._yarStreamDone;
        },
        get _yarStreamSent() {
          return _pmStream._yarStreamSent;
        },
        _resetYarStreamDone() {
          _pmStream._resetYarStreamDone();
        },
      };
      const _runResult = await this._pmRunZone(channelName, messageData, _runCtx);
      if (_runResult !== undefined) return _runResult;
      runtimeResult = _runCtx.out.runtimeResult;
      _yarContextPct = _runCtx.out._yarContextPct;

      // --- FALLBACK FLOW (P5: YAR fallback + guards + no-provider messaging) -> relay-pm-fallback.js (C61 tail-cut) ---
      const _fbCtx = {
        runtimeResult,
        _hasAttachments,
        _yarConfig,
        _semanticContextHint,
        _cleanedUserText,
        _requestHistoryRef,
        _requestTopicContext,
        _requestTopicId,
        _yarT0,
        _yarStreamId,
        _yarResponseId,
        _yarOnStream,
        _yarOnStep,
        _yarContextPct,
        _yarContextTier,
        get _yarEverStreamed() {
          return _pmStream._yarEverStreamed;
        },
        get _yarStreamDone() {
          return _pmStream._yarStreamDone;
        },
        get _yarStreamIsFirst() {
          return _pmStream._yarStreamIsFirst;
        },
        _resetYarStreamDone() {
          _pmStream._resetYarStreamDone();
        },
      };
      const _fbResult = await this._pmFallbackFlow(channelName, messageData, _fbCtx);
      if (_fbResult !== undefined && _fbResult.provider === "runtime") {
        // [e302 2026-11-29] P5 delivered a REAL runtime reply — fanout to
        // channels, desktop broadcast and commitHistory persistence already
        // happened inside the zone. Previously this return was DISCARDED
        // (family-pattern asymmetry: every other zone gates on its result via
        // `if (_x !== undefined) return _x`), so the ladder fell through to
        // P6-P9 and ran a SECOND full generation of the same message — bug
        // :302 (one user message -> 2 PROMPT-ECHOes ~6s apart -> 2 different
        // replies persisted, zero intake-guard hits because GEN2 re-enters
        // below receiveMessage). Warning lanes (provider "error"/"none") and
        // the approval lane (undefined return) keep falling through to P9.
        logger.info("[e302-seam-guard] P5 delivered runtime reply - ladder stopped before dispatch/engine");
        return _fbResult;
      }
      // --- DISPATCH PIPELINE (P6-P8: system prompt + key sort + model resolve + attachment
      //     manifest + routing engine + preflight) → relay-pm-dispatch.js (C62 mid-cut) ---
      const _dpxCtx = {
        _requestHistoryRef,
        _requestTopicContext,
        _requestTopicId,
        _yarContextPct,
        _yarContextTier,
      };
      const _dpxResult = await this._pmDispatchPipeline(channelName, messageData, _dpxCtx);
      if (_dpxResult !== undefined) return _dpxResult;
      const {
        aiName,
        _promptTokens,
        _ledgerDir,
        _topicLedgerBase,
        normalizedAttachments,
        routePlan,
        allKeys,
        fullSystemPrompt,
        preflight,
      } = _dpxCtx.out;
      // --- AI PIPELINE TAIL (P9-P10: engine run + reply assembly) → relay-pm-pipeline.js (C60 tail-cut) ---
      const _pipeCtx = {
        aiName,
        _promptTokens,
        _ledgerDir,
        _topicLedgerBase,
        normalizedAttachments,
        routePlan,
        allKeys,
        fullSystemPrompt,
        preflight,
        _requestHistoryRef,
        _requestTopicId,
        _cleanedUserText,
        // C122 (one turn, one bubble): bind the engine tail to this turn's YAR
        // delivery identity — renderer dedups across delivery paths (verdict §2).
        _yarStreamId,
        _yarResponseId,
        get _yarEverStreamed() {
          return _pmStream._yarEverStreamed;
        },
      };
      const _pipelineResult = await this._pmAiPipeline(channelName, messageData, _pipeCtx);
      if (_pipelineResult !== undefined) return _pipelineResult;
    } catch (e) {
      this._isProcessing = false;
      this._processingStartTime = 0;
      this._currentMessageText = "";
      // [W-P58 win cfa730fc1 port 2026-11-30] log the STACK too — the
      // "Assignment to constant variable" / "Cannot read properties of undefined
      // (reading 'has')" classes were impossible to locate with message-only
      // logging. First stack frame is often the exact throw site. Null-safe so
      // logging can never mask delivery.
      console.error(
        "[Chatroom] AI error:",
        e.message,
        e && e.stack ? "\n" + e.stack.split("\n").slice(0, 6).join("\n") : "(no stack)",
      );
      // SMART-MERGE FIX: old turn killed for merge/stop — never broadcast its error
      // [C66 2026-11-18] Abort guard + v1.5.86 humanize ladder migrated byte-verbatim to
      // relay-pm-catchfamily.js (applyPmCatchFamilyMethods). Seams: (e, _requestTopicId) -> boolean,
      // (e) -> string. Band reads only its args plus this._missionKilled / this._missionKilledByTopic.
      if (this._pmCatchAbortGuard(e, _requestTopicId)) {
        logger.debug("[Chatroom] Expected abort (smart-merge/stop) — suppressing error broadcast");
        return { success: true, aborted: true };
      }
      const errMsg = this._pmCatchHumanizeMsg(e);
      await this.broadcastToAll(errMsg);
      return { success: false, error: errMsg };
    } finally {
      // ── Smart Merge: Always clear processing state on exit ──
      // P3 PARALLEL: use the registry-aware cleanup — if another topic is
      // still running, transfer globals to it instead of falsely clearing.
      _smartMergeCleanup();
    }
  }

  // Get default model for a provider
  // Local AI + model utility methods extracted to relay-local-ai-methods.js
  // (getDefaultModel, filterModel, _queryLocalModel, _trackScheduledTaskExecution,
  //  broadcastToDesktop, getHistory, clearHistory, _classifyScheduledTask,
  //  _executeSimpleReminder, _trackExecution, _buildPersonalityPrompt)
  // ── Unified system prompt → relay-pm-unifiedprompt-family.js (AME C598 verbatim cut) ──
  // Delegate keeps this def line in-file: r58/r61/r62/r64/r65 use it as Z-window boundary marker.
  _buildUnifiedSystemPrompt(personality, activeModel, messageData, liveConfig, memoryContext, topicContext = null) {
    return this._pmUnifiedPrompt(personality, activeModel, messageData, liveConfig, memoryContext, topicContext);
  }

  // ── Transparency emitter → relay-pm-transparency-family.js (AME C599 verbatim cut) ──
  // _emitTransparency now on prototype via applyPmTransparencyMethods mixin (zero host-internal callers).
}

ChatroomRelay.prototype.runSimpleTurnThroughRuntime = async function (input = {}) {
  if (!this.agentRuntime || typeof this.agentRuntime.runTurn !== "function") {
    return null;
  }

  const attachments = Array.isArray(input.attachments) ? input.attachments : [];
  const text = String(input.text || "").trim();
  const isSimple = text.length > 0 && text.length <= 500 && attachments.length === 0;
  if (!isSimple) return null;

  try {
    const result = await this.agentRuntime.runTurn({
      text,
      attachments,
      source: input.source || "desktop",
      channel: input.channel || input.source || "desktop",
      sessionId: input.sessionId || "chatroom",
      userId: input.userId || null,
      chatId: input.chatId || null,
      metadata: input.metadata || {},
    });
    return result;
  } catch (e) {
    logger.debug("[Chatroom] Runtime path error:", e.message);
    return null;
  }
};

// Singleton
const chatroomRelay = new ChatroomRelay();
const {
  _buildSelfAccessContext,
  _mdToHtml,
  _extractRichCard,
  _esc,
  _docxXmlToCard,
  _xlsxZipToCard,
  _csvToCard,
} = require("./relay-utils");
const { applyScheduledTaskMixin } = require("./relay-scheduled-tasks");
applyScheduledTaskMixin(ChatroomRelay);

const { applyTopicsMixin } = require("./relay-topics");
applyTopicsMixin(ChatroomRelay);

// AME C634: rich-card persistence trio → relay-richcard-persistence.js (verbatim, pin 96ee93025)
const { applyRichCardPersistence } = require("./relay-richcard-persistence");
applyRichCardPersistence(ChatroomRelay);

// AME C634: 21 prototype-mixin apply calls (verbatim order) → relay-apply-mixins.js
const { applyRelayPrototypeMixins } = require("./relay-apply-mixins");
applyRelayPrototypeMixins(ChatroomRelay);

// FIX #2: Build a compact but real representation of conversation history for the
// preflight budgeter. Previously conversationText was hardcoded "" so ACO estimates
// ignored history entirely (context bloat → mid-response stream kill). This reflects
// the actual topic-bound history that will be sent to the engine.

module.exports = { chatroomRelay };
