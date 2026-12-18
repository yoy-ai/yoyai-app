/**
 * YOY SDK Runtime — Agent Loop
 * Replaces YAR's ActEngine (act.js ~300 lines) with AI SDK v6 streamText.
 *
 * Key v6 API facts (learned the hard way):
 *  - Use stopWhen: stepCountIs(N), NOT maxSteps (maxSteps = v5, removed in v6)
 *  - Default stopWhen is stepCountIs(1) — multi-step requires explicit override
 *  - Use result.fullStream (for-await) to capture ALL steps including post-tool text
 *  - onChunk only fires for the FIRST step — useless for multi-step flows
 *  - Tool format: raw { description, inputSchema, execute } NOT tool() helper
 *    (tool() stores in 'parameters', prepareTools reads 'inputSchema' — mismatch)
 */

const logger = require("../logger"); // MUST be early — used throughout module scope
const { isEnvironmentalError, errorSignature, resolveErrorLoopThreshold } = require("./env-error");
const contextCapRegistry = require("./context-cap-registry"); // B2: learned context caps
const { checkErrorSpiral } = require("./error-spiral-guard"); // [AME C348] extracted agent.js L1102-1146
// [P1-9 2026-10-26] HOISTED: these three requires were left at column 0 in the
// MIDDLE of a method (L1807-1809), so they were block-scoped to that method while
// the call sites sit in other methods (L1102 detectStuckLoop, L1229/1231 prepare-step
// nudges, L2004 buildVisionRejectionResponse). Every tool-loop run therefore threw
// "Cannot access 'detectStuckLoop' before initialization" / not-defined and aborted.
// Module scope is the only correct home for a cross-method dependency.
const { detectStuckLoop } = require("./stuck-loop-detector");
const { detectTrueRepeatNudge, detectReadOnlyStagnationNudge } = require("./prepare-step-loop-nudges");
const { buildVisionRejectionResponse } = require("./vision-probe-feedback");
const { learnContextCap, resolveNextLabel } = require("./provider-failure-recovery"); // [AME C349] extracted agent.js L2160-2176 + L2201-2227
const { buildAllKeysExhaustedResponse } = require("./all-keys-exhausted-response");
const { buildProviderSetupResponse } = require("./provider-setup-response"); // [MS-CERT 10.1.2.10] keyless first-run setup card (zero deps)
const { performCascadeFailover } = require("./cascade-failover"); // [AME C352] extracted agent.js L2180-2255 // [AME C351] extracted agent.js L2277-2299

const { bootstrapToolset } = require("./toolset-bootstrap"); // [AME Cycle 298] §4 extracted: toolset bootstrap + dynamic inject registry
const { buildAttachmentContent } = require("./attachment-content"); // [AME Cycle 268] extracted _buildAttachmentContent L3861-4145 // [AME Cycle 244] extracted from setDynamicInjectCallback coding arm L1781-1790
const { collectToolAttachments } = require("./tool-attachments"); // seam import (C366)
const { recordToolResultDigest } = require("./tool-result-digest"); // seam import (C367)
const { recordToolCall } = require("./tool-call-record"); // seam import (C368)
const { appendReasoningDelta, logReasoningEnd, consumeTextDelta } = require("./stream-delta-consume"); // C369
const EmotionalEngine = require("./memory/emotional-engine");
// PlaybookEngine construction/memoization — [AME C324] single home in
// ./playbook-capture.js (W48 rule: exactly one construction owner).
const { streamText, generateObject, stepCountIs, smoothStream } = require("ai");
const z = require("zod");
const { selectModel, setZaiThinkingDepth, setCompatThinkingDepth } = require("./providers");
const lifecycle = require("../lifecycle");
const visionDetector = require("../../ai/vision-detector");
const { LOCAL_AI_PROVIDERS } = require("../lifecycle");
const { setExecutor, setSpecialists, TOOLS_CORE } = require("./tools");
// Specialist Orchestration Pipeline — DISABLED (Boss directive May 2026)
// All specialist routing removed. Tools are now direct LLM calls in tool-executor.
const { runQualityGuardianPreCall } = require("./quality-guardian-precall"); // [AME C292W] adopt C290W orphan module
const { runPreplayTransition } = require("./preplay-transition"); // [AME C280] extracted _runInner phase-5 preplay L886-895
const { runGsCompression } = require("./gs-history-compression"); // [AME C281] extracted _runInner GS compression L926-1018
const { runMemoryRecall } = require("./memory-recall"); // [AME C282] extracted _runInner memory recall L933-976
const { runLessonSearch } = require("./lesson-search"); // [AME C284] extracted _runInner semantic lesson search L940-975
const { getUserPrefsInjection } = require("./user-prefs-injection"); // [AME C285] extracted _runInner user-prefs injection L983-1008
const { getHealthInjection } = require("./health-injection"); // [AME C288] extracted _runInner health injection L990-1000
const { getReentryInjectionBrief } = require("./reentry-injection"); // [AME C289] extracted _runInner re-entry injection L995-1009
const { getDciMemoryMsg } = require("./dci-memory-inject");
const { buildDciMemBlockText: _buildDciMemBlock } = require("./dci-mem-block"); // [AME C293W] extracted marker/banner/block construction
// [AME C290W] extracted _runInner DCI memory injection L1036-1052

// [AME Cycle 268] _mdNormalise/_tesseract lazy-init moved to ./attachment-content.js

// Specialist orchestra removed (Boss directive May 2026)
// Multi-angle verification engine — scales with think depth
// FileAgent (Layer 1+2)

const registryLoader = require("../../ai/registry-loader");

// [AME Cycle 8 2026-10-18] Module helpers extracted VERBATIM to ./agent-helpers
// (lesson-essence extractor, shared-hub learning mirror + sanitizer, ActionLedger,
// friendlyError, isRetryableProviderError). Same names, same behaviour — one require.
const {
  _extractLessonEssence,
  _mirrorLearningToHub,
  _friendlyError,
  isRetryableProviderError,
  buildCascadeSkipSet,
  isProviderTerminalDead,
  applyCircuitBreaker,
} = require("./agent-helpers");

const { hasCapability } = registryLoader; // Phase 1: vision capability check
const {
  offload: offloadToolResult,
  retrieve: retrieveOffloaded,
  retrievePaged: retrieveOffloadedPaged, // [FIX] read_offloaded_result paging called an undeclared name → the whole paged read-back (latency fix) never ran
  resetTurnBudget: resetOffloadTurnBudget, // [P0] aggregate preview budget resets each turn
  getThreshold: getOffloadThreshold,
  getStats: getOffloadStats,
  estimateRequestTokens, // [D04-F001] CJK-calibrated request sizing (was flat /4)
} = require("./tool-result-offloader"); // Phase 1: Tool Result Offloader
const { initMemoryKeeper, recall, getBrief } = require("./specialists/memory-keeper"); // KEEP — core memory (autoConsolidate/recordOutcome moved to post-task-memory-write.js [AME C323])

const {
  initTaskPlanner,
  planProject,
  trackProgress,
  getActivePlan,
  formatPlan,
} = require("./specialists/task-planner"); // KEEP — task tracking used by manage_schedule
// [Wave 10 Cleanup] Removed: research-curator import — replaced by manage_schedule + research_topic
// Phase 2 automatic memory triggers
const {
  buildSystemPrompt,
  buildMessages,
  // [Wave 4 Cleanup] Removed: distillDropped — L4 handles all compression
  // [Wave 4 Cleanup] Removed: shouldDistill — no longer needed
  // [Removed] OUTPUT_CAP — legacy tier-based response truncation
} = require("./context");

// Max tool-call rounds per response.
// Set to 60 — model governs its own exit via stopWhen cleanStop.
// This is a safety net for genuine infinite loops only, not a capability cap.
// Future: expose as a per-user tier setting (lower models = fewer steps).
const MAX_STEPS = Infinity; // No hard ceiling — step limit controlled by UI tier setting (advanced.automation.tier).
// standard=30, advanced=60, unlimited=Infinity. User chooses.
//
// CRITICAL SAFETY LAYERS (balanced Apr 27 2026):
// Layer 1: Progress check at step 20 (soft nudge — only if 16+ tools / <2 text)
// Layer 2: Wrap-up signal at step 30
// Layer 3: Hard stop at step 35
class SDKAgent {
  constructor(config = {}) {
    // [Wave 3] non-vision chat model → translate image via cheapest vision key
    this._visionFallbackClient = null;
    this._visionFallbackBusy = false;
    this.config = config;
    this.dataDir = config.dataDir || "";
    this.security = config.security || {};
    this.skills = config.skills || {};
    this.apiKeys = config.apiKeys || [];
    this.devMode = config.devMode === true; // HQ builds: enables read_file_chunk + write_source_file
    this.toolExecutor = config.toolExecutor || null;
    this.memorySystem = config.memorySystem || null;
    // [Wave 1 Cleanup] Removed contextManager

    // ── V2 DCI Architecture ──
    // [Legacy V2 Cleanup] v2-flags removed — Pure DCI is sole memory system
    // Lazy-load V2 modules only if their feature flags are enabled
    // All V2 flags default false — these modules are dead weight for DCI Pure
    // [Legacy V2 Cleanup] _dciIndex and _fileWorkspace removed — Pure DCI is sole memory system
    // [Wave 1 Cleanup] Removed contextManager — relay builds prompt directly, SDK uses buildSystemPrompt()
    this._tokenBudgetInstance = null; // lazy-init on first onFinish
    this._topicCards = []; // ACO: persistent topic cards across turns in this session

    this._p2 = null; // Phase 2 automatic memory triggers (wired after setImmediate)

    if (this.toolExecutor) {
      setExecutor(this.toolExecutor, this.dataDir);
    }

    // ── Wire specialist agents (lazy — after event loop tick) ─────────────
    // [AME C377] extracted verbatim to ./specialist-wiring (factory returns write-back handles)
    setImmediate(() => {
      const wired = require("./specialist-wiring").wireSpecialists({
        dataDir: this.dataDir,
        config: this.config,
        memorySystem: this.memorySystem,
        userDataPath: this.userDataPath,
        identityCore: this._identityCore,
      });
      this._p2 = wired.p2;
      this._scm = wired.scm;
      this._envProbes = wired.envProbes;
      this._cascadeEngine = wired.cascadeEngine;
      this._transitionJournal = wired.transitionJournal;
    });
  }

  updateConfig(newConfig = {}) {
    require("./instance-config").applyConfigUpdate(this, newConfig, { setExecutor });
  }

  /**
   * Resolve dynamic step/timeout limits based on the user's automation tier.
   * [AME C391] Body extracted verbatim to ./instance-config → resolveTierLimits(config).
   */
  _getTierLimits() {
    return require("./instance-config").resolveTierLimits(this.config);
  }
  /**
   * Lazy-init TokenBudgetManager — loads once, reused across calls.
   * Returns null if dataDir not set or init fails (non-fatal).
   */
  async _getTokenBudget() {
    if (this._tokenBudgetInstance) return this._tokenBudgetInstance;
    if (!this.dataDir) return null;
    try {
      const TokenBudgetManager = require("../../billing/token-budget-manager");
      // [C773] pass-through, no literal default — see relay-core-wiring.
      const tier = this.config?.accountTier || this.config?.tier;
      this._tokenBudgetInstance = new TokenBudgetManager({
        dataDir: this.dataDir,
        tier,
        apiKeys: this.config?.apiKeys,
      });
      await this._tokenBudgetInstance.load();
      return this._tokenBudgetInstance;
    } catch (e) {
      console.warn("[SDK:Agent] Token budget init failed (non-fatal):", e.message);
      return null;
    }
  }

  /**
   * Run a message through the agentic loop.
   * Drop-in replacement for yar.run().
   *
   * @param {object} opts
   *   opts.text        — user message text
   *   opts.attachments — file attachments (images, etc.)
   *   opts.history     — relay conversation history array
   *   opts.source      — channel source ("yoy-link", "desktop", etc.)
   *   opts.onStream    — callback(chunk: string | null) — null = done signal
   *
   * @returns {Promise<{ content, provider, model, toolsUsed }>}
   */
  // ── Think depth helpers (Wave C1 — all providers, Charles 30 Mar 2026) ────────
  static thinkBudget(depth) {
    const { thinkBudget: _tb } = require("./think-budget"); // seam (AME C250 knife-T)
    return _tb(depth);
  }

  /**
   * REMOVED: _modelOutputLimit() — deleted 2026-05-17 (Boss directive).
   * REASON: Redundant middleman. Every LLM provider enforces output limits server-side.
   *   - @ai-sdk/anthropic SDK auto-clamps maxTokens to the model's known limit.
   *   - OpenAI/Google/xAI etc. enforce limits at the API level.
   *   - The old hardcoded values were sometimes wrong (e.g. Claude 3.5 capped at 8K vs real 8192+).
   *   - Unknown/new models got arbitrarily limited to 32000 or 4096.
   * The SDK + provider API is now the sole authority on output limits.
   */

  /**
   * Build AI SDK providerOptions for native thinking on each provider.
   * Returns undefined for providers handled via CoT prompt (_cotPrefix).
   */
  // ── Provider cache options (SEV-1 2026-09-23) ──────────────────────────────
  // Route key = md5 of the STATIC prompt head (first 4KB = SOUL/IDENTITY/rules).
  // The dynamic QUERY-AWARE tail (timestamps etc.) lives past the head, so the
  // key is byte-stable across turns of the same conversation — exactly what
  // OpenAI's prompt_cache_key routing hint wants (shard affinity, not exact match).
  static _cacheRouteKey(systemPrompt) {
    const { cacheRouteKey: _crk } = require("./cache-route-key"); // seam (AME C251 knife-U)
    return _crk(systemPrompt);
  }

  // Anthropic → call-level cacheControl (applies to the system prompt block).
  // OpenAI    → promptCacheKey routing hint (SDK-native, @ai-sdk/openai v2+).
  // Others    → undefined (ZAI/DeepSeek/Groq/compat do implicit prefix caching;
  //             sending unknown params risks 400 on OpenAI-compatible endpoints).
  static _buildCacheOptions(provider, systemPrompt, modelName) {
    const { buildCacheOptions: _bco } = require("./cache-provider-options"); // seam (AME C252 knife-V)
    // [W8] modelName selects the per-family Anthropic minimum cacheable prefix.
    return _bco(provider, systemPrompt, modelName);
  }

  // Anthropic minimum cacheable prompt length (in tokens), per model family.
  // Source: docs.anthropic.com/en/docs/build-with-claude/prompt-caching
  //   - 512  : Opus 5 / Opus 5.5 / Fable 5/5.1 / Mythos 5/5.1
  //   - 1024 : Sonnet 5 / Sonnet 4.6 / Sonnet 4.5 / Opus 4.8 / Opus 4 / Opus 4.1 / Sonnet 4
  //   - 2048 : Opus 4.7 / Mythos Preview / Haiku 3.5
  //   - 4096 : Haiku 4.5 / Opus 4.6 / Opus 4.5
  // Anything shorter is silently NOT cached even when cache_control is set.
  static _anthropicMinCacheTokens(modelName) {
    const { anthropicMinCacheTokens: _amct } = require("./anthropic-min-cache-tokens"); // seam (AME C253 knife-W)
    return _amct(modelName);
  }

  // Add a SECOND Anthropic cache breakpoint on the last STABLE history message.
  //
  // Why: the call-level cacheControl (see _buildCacheOptions) caches the system
  // prompt only. The conversation history grows each turn and was re-prefilled
  // every time. Marking the last history message enables Anthropic's incremental
  // conversation caching: [system | breakpoint 1] + [history | breakpoint 2], so
  // each turn only the NEW tail is pre-filled — the biggest saving in long chats.
  //
  // Placement is deliberate: `messages` is the STABLE conversation history. The
  // per-turn DCI memory + current user message are appended AFTER it in
  // allMessages (see _runInner), so they sit outside the cached prefix and can
  // never invalidate it. Total breakpoints = 2, under Anthropic's limit of 4.
  //
  // Guarded: Anthropic only; only when the history clears the model's minimum
  // cacheable length (estimated ~4 chars/token); existing message providerOptions
  // are preserved (never clobbered).
  static _applyHistoryCacheBreakpoint(messages, provider, modelName, historyStable = true) {
    const { applyHistoryCacheBreakpoint: _ahcb } = require("./history-cache-breakpoint"); // seam (AME C255 knife-Y)
    return _ahcb(messages, provider, modelName, historyStable);
  }

  // Merge rule: cache options and thinking options share ONE providerOptions bag
  // in SDK v6. Direct assignment (old line: streamArgs.providerOptions = providerOptions)
  // silently dropped cache flags whenever thinking was active — merge preserves both.
  static _mergeProviderOptions(cacheOpts, thinkingOpts) {
    const { mergeProviderOptions: _mpo } = require("./merge-provider-options"); // seam (AME C254 knife-X)
    return _mpo(cacheOpts, thinkingOpts);
  }

  static _buildProviderOptions(provider, modelName, depth) {
    const { buildProviderOptions } = require("./provider-options"); // seam (C246 knife-P; C248 re-seam after 8e4d0676 stale-base revert)
    return buildProviderOptions(
      { thinkBudget: (d) => SDKAgent.thinkBudget(d), setCompatThinkingDepth },
      provider,
      modelName,
      depth,
    );
  }

  static _cotPrefix(provider, modelName, depth) {
    const { cotPrefix } = require("./cot-prefix"); // seam (C247 knife-Q; C248 re-seam after 8e4d0676 stale-base revert)
    return cotPrefix(provider, modelName, depth);
  }

  // ── [Tier1-D] Turn-scoped task tracking (crash-resilient checkpoints) ────
  // Thin wrapper: EVERY turn now enters the checkpoint chain
  //   taskTracker.start() -> tool-executor.recordStep() -> complete()
  // Without this, start() was never called, no checkpoint was ever written
  // and recoverCrashedTurn() could never fire — Tier1-D was inert.
  // Nested cascade retries (this.run() inside _runInner) reuse the SAME task.
  // Concurrent turns (scheduled task during a user turn) each get their OWN
  // task — decided by async context, so neither can swallow the other.
  async run(opts = {}) {
    // [AME C392] Entitlement + auto-refund settlement extracted verbatim to
    // ./turn-settlement.js (zero behaviour change). Fail-open preserved there.
    const { settleTurn } = require("./turn-settlement");
    return await settleTurn({ agent: this, opts, logger });
  }

  async _runInner(opts) {
    // [AME u209 seam-1] Body extracted verbatim to ./agent-run-inner.js (79 this-refs via .call(this)).
    return await require("./agent-run-inner").runInner.call(this, opts);
  }

  // ── Vision Capability Detection (Phase 1) ──────────────────────────────
  _modelSupportsVision(model, provider, modelName) {
    const { modelSupportsVision } = require("./model-supports-vision"); // seam (AME C257 knife-AA)
    return modelSupportsVision(model, provider, modelName);
  }

  // ── Attachment content builder ─────────────────────────────────────────────────────────────────────────────
  // [AME Cycle 268] body extracted to ./attachment-content.js — stub delegates with `this` as agent
  async _buildAttachmentContent(text, attachments, visionSupported = true) {
    return buildAttachmentContent(this, text, attachments, visionSupported);
  }

  // [AME Cycle 388] body extracted to ./scoped-abort.js — stub delegates with `this` as agent
  abort(reason = "user-abort") {
    return require("./scoped-abort.js").abortRun(this, reason);
  }

  // ── [E2 USER-PREEMPT 2026-10-29] Human beats background ────────────────────
  // The relay calls noteUserActivity() on every inbound human message and then
  // abortBackground() so a long AME mission unit / scheduled task can never keep
  // the user waiting behind a serial queue. Background runners (autoloop) consult
  // isUserActive() and PARK instead of retrying straight into another preemption.
  noteUserActivity(windowMs = 120000) {
    this._userActiveUntil = Date.now() + windowMs;
  }

  isUserActive() {
    return (this._userActiveUntil || 0) > Date.now();
  }

  abortBackground(reason = "user-preempt") {
    return require("./scoped-abort.js").abortBackgroundRuns(this, reason);
  }
}

// ── Procedural Memory hint/count (YOY R&D 2026-09-16) — [AME C324] memoization
// + engine calls live in ./playbook-capture.js; thin seams below keep the
// SDKAgent prototype API stable for existing callers.
SDKAgent.prototype.getPlaybookHint = function (userRequest) {
  return require("./playbook-capture").getPlaybookHint({ agent: this, userRequest });
};
SDKAgent.prototype.playbookCount = function () {
  return require("./playbook-capture").playbookCount({ agent: this });
};

// R06-F001: the real mask chain lives in ./secret-masking so the regression
// suite can exercise production code instead of a local copy. Re-exported below.
const { maskSecrets } = require("./secret-masking");

module.exports = { SDKAgent, friendlyError: _friendlyError, isRetryableProviderError, maskSecrets }; // [D05-F001] exported for classification regression tests
