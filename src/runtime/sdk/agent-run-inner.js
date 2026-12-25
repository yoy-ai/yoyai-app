const { DEFAULT_CONTEXT_WINDOW } = require("./context-defaults");
// [AME u209 seam-1] Extracted verbatim from agent.js _runInner (L324-1954, zero behaviour change).
// 79 `this.` receiver refs preserved via .call(this) delegate in agent.js.
// Module-scope requires re-declared identically below (same dir, same relative paths).
// NOTE: still >800L — step-zone splits queued next (mission cursor).

const logger = require("../logger"); // MUST be early — used throughout module scope
const { isEnvironmentalError, errorSignature, resolveErrorLoopThreshold } = require("./env-error");
const { checkErrorSpiral } = require("./error-spiral-guard"); // [AME C348] extracted agent.js L1102-1146
const { detectStuckLoop } = require("./stuck-loop-detector");
const {
  detectTrueRepeatNudge,
  detectReadOnlyStagnationNudge,
  detectBlindRetryNudge,
} = require("./prepare-step-loop-nudges");
const { smoothStream } = require("ai");
const { selectModel, setZaiThinkingDepth, setCompatThinkingDepth } = require("./providers");
const lifecycle = require("../lifecycle");
const { LOCAL_AI_PROVIDERS } = require("../lifecycle");
const { runQualityGuardianPreCall } = require("./quality-guardian-precall"); // [AME C292W] adopt C290W orphan module
const { runPreplayTransition } = require("./preplay-transition"); // [AME C280] extracted _runInner phase-5 preplay L886-895
const { runRecallOrchestration } = require("./recall-orchestrator"); // [AME u264 seam-2] extracted recall orchestration L244-285
const { applyPromptInjections } = require("./prompt-injection-tail"); // [AME u264 seam-1] prompt-tail injections (playbook/prefs/health/reentry)
const { getDciMemoryMsg } = require("./dci-memory-inject");
const { buildDciMemBlockText: _buildDciMemBlock } = require("./dci-mem-block"); // [AME C293W] restored after the u264 resplit dropped it
const registryLoader = require("../../ai/registry-loader");
const { recall } = require("./specialists/memory-keeper"); // KEEP — core memory (autoConsolidate/recordOutcome moved to post-task-memory-write.js [AME C323])

const {
  _friendlyError,
  isRetryableProviderError,
  buildCascadeSkipSet,
  isProviderTerminalDead,
  applyCircuitBreaker,
} = require("./agent-helpers"); // [AME u209 seam-1] multi-line destructure (was agent.js L73-81)
const { buildServedRoutePayload } = require("./served-route-payload");

const {
  estimateRequestTokens, // [D04-F001] CJK-calibrated request sizing
} = require("./tool-result-offloader"); // [AME u209 seam-1] (subset of agent.js L87-92)

const { buildSystemPrompt, buildMessages } = require("./context"); // [AME u209 seam-1] (subset of agent.js L104-110, comments dropped)

// [AME u209 seam-1] fixup2 — 3 bindings missed by head-scan (tail require + rename-destructure + class ref):
const { maskSecrets } = require("./secret-masking"); // agent.js L376 (tail require — head scan range missed it)
// [cycle-break u209] was: a lazy SDKAgent thunk that back-required ./agent for two statics —
// the only remaining agent.js <-> agent-run-inner.js mutual 2-cycle edge. Those statics are
// thin delegates to extracted modules, so require the single-owner modules directly (zero
// deps on SDKAgent -> no new cycle).
const { applyHistoryCacheBreakpoint: _applyHistoryCacheBreakpoint } = require("./history-cache-breakpoint");
const { mergeProviderOptions: _mergeProviderOptions } = require("./merge-provider-options");

async function runInner({
  text,
  maxSteps = null, // [P0 2026-10-28] scheduled callers pass a bounded cap (e.g. 40) — was silently ignored (dead wiring, 3169-action runaway)
  attachments = [],
  history = [],
  threadId = null, // Tier 2: per-thread token attribution (observability)
  source = "desktop",
  onStream = null,
  onStep = null,
  thinkDepth = 0,
  contextUtilization = 0, // ACO: actual token utilization from API (0-1)
  compressionTier = "full", // ACO: 'full'|'soft'|'hard'|'core'|'floor'
  contextProfile = "balanced", // UI context selector
  systemPromptOverride = null, // [Benchmark] Override system prompt for benchmark mode: 'light'|'balanced'|'heavy'
  deepThinking = false, // [Smart Clarify] — passed to buildSystemPrompt to activate Deep Think clarification
  topicContext = null, // TOPIC ISOLATION: { id, name, wakeup, index } bound at request start — overrides global AWM in system prompt
  __turnResumeRound = 0, // [P3-84] turn-level auto-resume round (internal — set by the final-fatal resume path, never by callers)
  // [judge supervisor 2026-11-18] per-run system notes injected just before the user message. Never persisted
  // into history; used by the reviewer to hand the agent a finding and ask for another pass.
  extraSystemMessages = [],
  // ── Cascade failover internals (set automatically on retry — not for external callers) ──
  _skipEntries = null, // Set of key-entry objects already tried this turn
  _cascadeAttempt = 0, // How many times we've already retried
} = {}) {
  const t0 = Date.now();
  const _stageT = { agentStart: t0 }; // [speed-p0] stage clocks

  // ── PRE-EMPTIVE LEAK HOLD (2026-09-24, mirrors relay.js 2acb3ca5) ─────────
  // [AME C272] Extracted verbatim to ./stream-leak-guard.js (zero behaviour
  // change). Wraps onStream ONCE at the top of the run so EVERY downstream
  // forward site (text-delta loop, verify-loop onChunk, cascade retry
  // pass-through) is covered by a single choke point: pre-emptive hold +
  // full suppress of echoed internal blocks / tool-markup dialects.
  if (onStream) {
    onStream = require("./stream-leak-guard").wrapOnStreamLeakGuard(onStream);
  }
  // [P3-85] turn heartbeat: mark the turn LIVE so deploy-sync never
  // kickstarts a restart into an in-flight turn (2026-10-29 wave).
  require("./turn-heartbeat").touch(this.dataDir);

  // ── SPEED: Trivial message fast-path ─────────────────────────────────────
  // Simple greetings/thanks skip expensive memory searches and compression.
  const { isTrivialMessage, shouldRecall } = require("./trivial-detector");
  const _isTrivial = isTrivialMessage(text);
  const _recallGate = shouldRecall(text); // [P1-A] paste guard — skip recall pipelines on non-query content

  // [AME C273] Extracted verbatim to ./security-telemetry.js (zero behaviour
  // change): Tier1-C PII probe + Tier2-3 injection probe — scan-only.
  require("./security-telemetry").runSecurityTelemetry(text);

  const tierLimits = this._getTierLimits();
  // [P0 2026-10-28] options.maxSteps is a REQUESTED cap; tier is the CEILING.
  // Only lower, never raise: scheduled/autonomous drivers can bound themselves
  // below the tier, but a rogue caller can never exceed the user's tier limit.
  // (Reassigns the destructured param — v6 had removed options.maxSteps entirely,
  //  which silently disabled relay-scheduled-tasks.js' maxSteps:40 → 3169-action runaway.)
  // One owner for "is the requested cap usable" — the same predicate was written twice.
  const _requestedCap = Number.isFinite(maxSteps) && maxSteps > 0 ? maxSteps : null;
  maxSteps =
    tierLimits.maxSteps === Infinity
      ? (_requestedCap ?? Infinity)
      : Math.min(tierLimits.maxSteps, _requestedCap ?? tierLimits.maxSteps);
  // [w1130b] per-turn step budget (body lives in step-budget.js; this host is line-ratcheted)
  const _sb = require("./step-budget").resolveStepBudgetForRun(maxSteps, logger);
  maxSteps = _sb.maxSteps;
  const _stepBudgetCapped = _sb.capped;
  // taskTimeoutMs REMOVED — no time limits on tasks
  const MAX_CASCADE_ATTEMPTS = 5; // try up to 6 total providers per message (supports large failover chains)

  // ── 1. Select model ───────────────────────────────────────────────────────
  // [AME C302] Extracted verbatim to ./select-model-entry.js (zero behaviour
  // change): sticky provider affinity + circuit-breaker skip + first model
  // selection. Factory-return-handle: module returns { selected, sticky,
  // errorResult } — seam re-binds both (selected feeds cascade-retry
  // reporting; sticky feeds the cascade re-selection site below).
  const {
    selected,
    sticky: _sticky,
    errorResult: _selectError,
  } = require("./select-model-entry").selectModelEntry({
    config: this.config,
    text,
    threadId,
    source,
    skipEntries: _skipEntries,
  });
  if (_selectError) return _selectError;
  const { model, provider, modelName, label, isSmartRouted = false, routeComplexity = null } = selected;
  logger.debug(`[SDK:Agent] Starting → ${label} | source: ${source}`);

  // [AME C274] Extracted verbatim to ./context-window-cache.js (zero behaviour
  // change): three-tier context-window cache for GraduatedSummarizer v3.
  require("./context-window-cache").cacheContextWindow(this, model, modelName, provider);

  // [AME C275] Extracted verbatim to ./local-ai-preflight.js (zero behaviour
  // change): local AI lifecycle pre-flight; module returns {ready,message}.
  const lc = await require("./local-ai-preflight").preflightLocalAI(provider);
  if (!lc.ready) {
    return { content: lc.message, provider: "error", model: provider, toolsUsed: [] };
  }

  // ── 2. Tier (fixed — legacy compat) ──────────────────────────────────
  // All tier-based caps removed. ACO V2 manages context. Model decides output length.
  const tier = 1; // backward-compat param for toolsForTier/buildMessages signatures

  // ── 3. Build context ──────────────────────────────────────────────────────
  // [AME C276] Extracted verbatim to ./session-context-bootstrap.js (zero behaviour change).
  const freshSession = require("./session-context-bootstrap").bootstrapSessionContext(this, history);

  // ── V6: window-size-agnostic memory (the archive is the truth) ────────────
  // Boss requirement, verbatim: "轉做細啲 context window 就薄啲，返去 1 million
  // 就應該要有返之前嘅 history — 唔可以乜都唔記得開始 build 返".
  // The archive is append-only, so a bigger budget is simply a thicker lens on
  // the SAME record. We only ever ADD recovered history; nothing is removed.
  // [CC-54 carve b1520] V6 archive rehydrate lifted verbatim to
  // ./history-rehydrate.js (returns the history array; same reference when
  // the archive has nothing older, so this assignment is a no-op then).
  history = require("./history-rehydrate").rehydrateHistory({
    history,
    topicContext,
    dataDir: this.dataDir,
    contextProfile,
    contextWindow: this._contextWindow || DEFAULT_CONTEXT_WINDOW,
    logger,
  });

  // ── ACO: Adaptive Context Orchestrator — determines compression tier ──────
  // [AME C303] Extracted verbatim to ./aco-turn.js (zero behaviour change).
  // Factory form (C302 select-model-entry precedent): zero-this module takes
  // locals + parameterized this-reads; the ./aco import (old L17, W47
  // lineage) moved with it. Seam keeps session-state writes + debug.
  const acoResult = require("./aco-turn").runAcoTurn({
    contextUtilization,
    compressionTier,
    contextProfile,
    history,
    text,
    topicCards: this._topicCards,
    contextWindow: this._contextWindow || DEFAULT_CONTEXT_WINDOW,
    topicId: topicContext?.id || "",
    windowSource: this._contextWindowSource || "unknown",
  });
  // Persist updated topic cards in session state for next turn
  this._topicCards = acoResult.topicCards;
  if (acoResult.didCompress) {
    logger.debug(`[ACO] ${acoResult.compressionSummary}`);
  }

  // ── Emergency context reset at 95% (ACO safety fallback) ──
  // [AME C277] Extracted verbatim to ./aco-emergency-reset.js (zero behaviour change).
  require("./aco-emergency-reset").emergencyContextReset(this, acoResult, history);

  // L4 GraduatedSummarizer owns history compression; ACO trims the tail. (distillDropped deleted: double compression.)
  const contextSummary = "";

  // ── Strip __YOY_THINK__ prefix (reasoning leak prevention) ───────────────
  // [AME C278] Extracted verbatim to ./clean-history.js (zero behaviour change).
  let cleanHistory = require("./clean-history").stripThinkPrefix(history);

  // ── V6 P2: Archive priming — prepend what the archive knows beyond live ──
  // The permanent layer (append-only archive) is the truth; the live history is
  // a recent window. Whatever the archive holds BEYOND the live window is
  // projected at the CURRENT token budget and prepended, so shrinking the
  // context window and growing it back restores memory (Boss Q5). Fail-closed:
  // any problem returns null and the turn proceeds exactly as before.
  let archivePrime = null;
  try {
    archivePrime = require("./archive-prime").primeArchiveContext(this, cleanHistory, acoResult && acoResult.budget);
    if (archivePrime && archivePrime.length) {
      cleanHistory = [...archivePrime, ...cleanHistory];
    }
  } catch (_primeErr) {
    logger.debug(`[V6/prime] wiring skipped: ${_primeErr.message}`);
  }

  // ── Topic cards injection — prepend closed topics as compact context ──────
  // [AME C279] Extracted verbatim to ./topic-context-merge.js (zero behaviour change).
  // [A3 topics:compaction-recall 2026-11-23] When ACO compressed this topic,
  // also inject the V5 card (rendered, span-carrying) so the model can resolve
  // recall_original(topicId, from, to). Fail-closed: "" = no card, proceed.
  const v5CardBlock = acoResult.didCompress
    ? require("./topic-card-v5-seam").buildV5CardBlock({ dataDir: this.dataDir, topicContext })
    : "";
  const fullContextSummary = require("./topic-context-merge").mergeTopicContext(
    this._topicCards,
    v5CardBlock ? `${v5CardBlock}\n${contextSummary}` : contextSummary,
  );

  // ── Phase 5: Preplay — extracted to preplay-transition.js (AME C280, zero behavior change) ──
  runPreplayTransition(this._transitionJournal, text, history);

  // ── 3b. Intent-aware prompt tiering ────────────────────────────────
  // The ACO sets a baseline promptTier (full/active/core/floor) based on
  // ACO handles prompt tiering — intent classifier removed (v1.5.200+)
  // Cap at "active" (never drop to "core" — strips identity + WARRIOR_WAKEUP,
  // causing quality degradation over long sessions, Brian pattern Apr 27).
  const effectivePromptTier = acoResult.promptTier; // ACO baseline

  // ── P2: Graduated history compression ────────────────────────────────
  // Apply L4 GraduatedSummarizer to history BEFORE buildMessages().
  // Compresses older messages (Full → Condensed → Summary → Topic) based on
  // position in history, preserving recent messages in full.
  // Falls back to original cleanHistory if SCM or GraduatedSummarizer is unavailable.
  // ── V2.1: Graduated History Compression — SINGLE PASS ──────────────
  // L4 GraduatedSummarizer processes messages by position:
  //   Zone 1 (1-30):  FULL TEXT
  //   Zone 2 (31-80): CONDENSED
  //   Zone 3 (81-150): SUMMARY
  //   Zone 4 (151+):  TOPIC CARD
  // ACO then trims oldest messages if total exceeds char budget.
  // NO double compression. NO maxHistoryTurns. NO importance sorting.
  // [win-sync w1130a] 0.95 used to collapse to the last 5 messages = amnesia mid-task; the module owns the
  // decision (structured fold, or today's exact cliff on any failure) so this host stays inside its ratchet.
  let compressedHistory = await require("./compact-contract").resolveHistory(acoResult, cleanHistory, this);

  // ── Query-aware memory search (DCI Graph + Semantic + BM25) ──
  // PR #658 wired DCI Graph as Signal 4 in searchMemories RRF fusion.
  // This call activates it in the live chat pipeline.
  let _memorySearchResults = null;
  // [W50-FIX 2026-10-18] hoisted to function scope — the lesson-search gate below
  // reads it too; a block-scoped const threw ReferenceError at runtime.
  const _qaBench = !!(this._opts && (this._opts.qaBenchmark || this._opts.qaRoute === "runtime"));
  // [speed-p1 AME C66] memory + lesson searches are independent (local-embedder is
  // id-multiplexed child IPC - concurrent-safe). Sequential awaits cost memT+lessonT;
  // Promise.all costs max(memT, lessonT). Interiors byte-verbatim (closure assigns
  // the outer-scope lets). Gates unchanged; throw semantics unchanged per-block.
  let _lessonSearchResults = null; // hoisted for parallel recall (outer scope read by buildSystemPrompt)
  // [AME u264 seam-2] Recall orchestration lifted verbatim to ./recall-orchestrator.js
  // (value-return contract: the 3 outer `let`s stay declared above and are written back here)
  const _recallOut = await runRecallOrchestration.call(this, {
    compressedHistory,
    memorySearchResults: _memorySearchResults,
    lessonSearchResults: _lessonSearchResults,
    _stageT,
    text,
    _isTrivial,
    _recallGate,
    _qaBench,
    cleanHistory,
    acoResult,
    freshSession,
    topicContext,
    logger,
  });
  compressedHistory = _recallOut.compressedHistory;
  _memorySearchResults = _recallOut._memorySearchResults;
  _lessonSearchResults = _recallOut._lessonSearchResults;

  // ── [V6 P2 2026-11-09] ARCHIVE-FIRST PROJECTION — THE LIVE VIEW ───────────
  // Applied AFTER graduated compression and BEFORE buildMessages, so this is
  // the view the model actually receives. Tiered (verbatim → condensed →
  // summary → topic) instead of ACO's blunt "drop the oldest": the SAME window
  // now covers far more real conversation. Shrink the window → thinner view;
  // grow it back → thick view again. The memory itself never disappears.
  // Skipped on fresh sessions (nothing to project) and on emergency reset.
  // Fail-closed: any error keeps the ACO/GS history untouched.
  // [CC-54 carve b1520] Archive-first projection lifted verbatim to
  // ./turn-memory-projection.js (value-return contract: both outer `let`s
  // are re-bound here — telemetry status + the projected live view).
  const _projOut = require("./turn-memory-projection").projectTurnMemory({
    freshSession,
    acoResult,
    compressedHistory,
    dataDir: this.dataDir,
    topicContext,
    modelName,
    tier,
    logger,
    turnText: text,
  });
  compressedHistory = _projOut.compressedHistory;
  let _turnMemoryStatus = _projOut.turnMemoryStatus; // [V6 P3] last projected memory numbers (telemetry)

  // buildMessages: just normalise format + apply char budget (no turn-count limits)
  const messages = freshSession ? [] : buildMessages(compressedHistory, tier, fullContextSummary, null, contextProfile);
  // [2026-10-14 review] `let` — const systemPrompt was reassigned by playbook-hints,
  // user-preferences and NerveBus health injections below. Each += threw TypeError
  // into its own silent catch → ALL THREE prompt injections were silently dead
  // features (confirmed preferences never obeyed, health never injected).
  // [launch-2 2026-12-20] Prime the emotional state BEFORE the prompt is built.
  // The emotional tick lives in the pre-LLM intel phase (~L481), i.e. AFTER this
  // line, and it ran inside setImmediate — so the "## EMOTIONAL STATE" section the
  // model received always described the PREVIOUS message. A user writing
  // "我而家好唔開心" got a prompt that still said "Feeling slightly calm".
  // Same-turn re-entry dedupes inside the tick, so the later call is a no-op.
  try {
    require("./emotional-prime").primeEmotionalTick({ text, userDataPath: this.userDataPath });
  } catch (_primeErr) {
    logger.warn("[emotional-prime] wiring skipped: " + (_primeErr && _primeErr.message));
  }

  let systemPrompt = buildSystemPrompt(
    this.config,
    this.dataDir,
    provider,
    modelName,
    this.memorySystem,
    this._harnessStatus || null,
    acoResult.fileCaps, // ACO: tiered file caps
    effectivePromptTier, // Intent-adjusted prompt tier (never exceeds ACO ceiling)
    text, // User's current message — needed for DomainKnowledge matching, LifeDomainMemory relevance, LifeDomainMemory relevance
    _memorySearchResults, // Query-aware memory search results (DCI Graph + Semantic + BM25 via RRF)
    deepThinking, // [Smart Clarify] — activates Deep Think clarification instructions
    topicContext, // TOPIC ISOLATION: request-bound topic overrides global AWM
    _lessonSearchResults, // [P1-b] semantic lesson matches (searchLessons on dci_lessons index)
  );
  _stageT.preLLM = Date.now(); // [speed-p0] context assembled
  // [AME u264 seam-1] Prompt-tail injections lifted verbatim to ./prompt-injection-tail.js
  systemPrompt = applyPromptInjections.call(this, { text, systemPrompt });

  // [Benchmark] Override system prompt if provided
  const finalSystemPrompt = systemPromptOverride || systemPrompt;

  // [AME C292W] Extracted to ./quality-guardian-precall.js (adopted C290W
  // orphan module — verbatim, non-blocking, never fatal).
  runQualityGuardianPreCall(this, { systemPrompt, messages, tier, estimateRequestTokens });

  // [Cleanup] V2 workspace block removed — main.js already saves all attachments
  // at the IPC level before agent.js runs. This was dead code (_fileWorkspace
  // was null, and saveAttachments() method doesn't exist on the module).

  // [AME C290W] Extracted verbatim to ./dci-memory-inject.js (zero behaviour change).
  // DCI memory injection — SEPARATE system message before the user message
  // (#1 success factor, 81.9% LoCoMo). Gate + fetch + logging live in the module.
  const _dciMemoryMsg = await getDciMemoryMsg(this, text, _isTrivial, _recallGate.recall);

  // Phase 1 Fix: Check vision capability BEFORE building content
  // _modelSupportsVision() exists but was NEVER called here — defaulting
  // visionSupported=true sent image blocks to text-only models (zai-coding)
  // causing: "messages.content.type is invalid, allowed values: ['text']"
  const _visionSupported = this._modelSupportsVision(model, provider, modelName);

  // [AME C293W] Extracted to ./dci-mem-block.js — marker strings stay
  // byte-identical (relay-config-methods.js strip regexes depend on them).
  const _dciMemBlockText = _buildDciMemBlock(_dciMemoryMsg);

  // 2nd Anthropic cache breakpoint: mark the last STABLE history message so the
  // growing conversation is cached incrementally. The per-turn DCI memory and
  // the current message below sit OUTSIDE the cached prefix (they never
  // invalidate it). No-op for non-Anthropic providers and short histories.
  // historyStable = compressedHistory is the SAME array as cleanHistory, i.e.
  // neither GraduatedSummarizer nor ACO trimming (nor the 95% reset) ran this
  // turn. Only then is the history prefix byte-identical across turns — the
  // precondition for a cache READ rather than a costly WRITE.
  const _historyForCache = _applyHistoryCacheBreakpoint(
    messages,
    provider,
    modelName,
    compressedHistory === cleanHistory,
  );
  // [2026-11-12 P0 Fay "bad request"] Strict providers (DeepSeek first observed)
  // reject a turn if ANY resent history entry is malformed: `user` content null
  // or an `assistant` entry with neither text nor tool_calls. One poisoned entry
  // makes every following turn 400 (self-amplifying: the failed turn stores
  // another empty assistant message). Sanitise at the single point where the
  // history becomes the wire payload — content is never rewritten, only
  // information-free entries are dropped.
  const _sanitizedHistory = require("./message-sanitizer").sanitizeHistory(_historyForCache, logger);
  // [2026-11-12 P0 Grace "Prompt exceeds max length"] history-cap.js bounds the
  // STORED file at 2 MB (~500K tokens), which no model window can take. A 1.24 MB
  // topic history therefore passed the storage cap and blew the real limit on
  // every turn; the failure loop then appended its own status text until one
  // message hit 122,838 chars with the same block 18x. Cap at the point history
  // becomes a REQUEST, using the model window (chars ≈ tokens × 2.5 × 0.55).
  // [2026-12-10, #5074] Pass ACO's resolved window down. Before this the call had no
  // windowTokens, so prompt-budget fell back to its hardcoded 131072 while ACO believed it
  // owned 1M: ACO logged `util=16% action=no-op` and the very next stage dropped 3,006
  // messages to fit 131K. Two governors, two windows, and the adaptive one was decorative.
  const _budgeted = require("./prompt-budget").applyPromptBudget(_sanitizedHistory, {
    logger,
    windowTokens: this._contextWindow || DEFAULT_CONTEXT_WINDOW,
  });
  const _historyForWire = _budgeted.messages;
  // [judge supervisor 2026-11-18] A review turn needs to hand the agent the reviewer's finding WITHOUT rewriting the
  // user's request. These are extra system notes injected just before the current user message; they are per-run
  // (never persisted into history), and absent unless the judge asked for another pass.
  const _extraSystem = Array.isArray(extraSystemMessages) ? extraSystemMessages : [];
  const allMessages = [
    ..._historyForWire,
    ..._extraSystem,
    {
      role: "user",
      content: attachments.length > 0 ? await this._buildAttachmentContent(text, attachments, _visionSupported) : text,
    },
  ];

  // Pre-stream guardrails + toolset bootstrap live in ./pre-stream-guardrails.js (thin seam).
  const { tools } = require("./pre-stream-guardrails").applyPreStreamGuardrails.call(this, {
    allMessages,
    attachments,
    acoResult,
    _visionSupported,
    provider,
    modelName,
    model,
    tier,
    text,
  });

  // [tool-args] jsonSchema() carries the schema to the provider but does NOT validate it at runtime, so every tool
  // call is checked against its declared schema before the handler runs. Warn-only by default: we log what WOULD be
  // rejected and learn the real distribution from live turns; YOY_TOOL_ARG_VALIDATION=enforce turns refusals on.
  // Wrapped here rather than inside pre-stream-guardrails.js because r185 pins that part byte-for-byte.
  const _argValidated = require("../util/validate-tool-args").wrapToolsWithArgumentValidation(tools, {
    mode: process.env.YOY_TOOL_ARG_VALIDATION === "enforce" ? "enforce" : "warn",
  });
  Object.assign(tools, _argValidated);

  // [tool-memo] A repeated toolCallId inside one run is the same action: replay its result instead of running the
  // side effect twice (provider replays, aborts, stream re-emits). Errors are never cached, so real retries still
  // retry. Off only when YOY_TOOL_CALL_MEMO=off.
  const _memo = require("../util/tool-call-memo").wrapToolsWithCallMemo(tools, {
    runId: this && this.sessionId ? `${this.sessionId}:${Date.now()}` : `run:${Date.now()}`,
    enabled: process.env.YOY_TOOL_CALL_MEMO !== "off",
  });
  Object.assign(tools, _memo.tools);

  // ══════════════════════════════════════════════════════════════════════
  // ── 5. YOY GRANDMASTER PLANNING — 3-stage DNA intelligence system ────
  //
  // Stage 1 (always, zero latency):  heuristic pre-classifier
  // Stage 2 (Think/Deep only):       LLM DNA — realGoal + keyAssumption
  //                                  Uses USER's own configured model (no hidden switching)
  // ── Premium Gate: REMOVED (Boss directive Aug 2026) ──
  // Sandbox = full premium — all think depths (0-3) unrestricted.
  // Free-tier clamping handled in PUBLIC repo build via tree-shaking.

  // Stage 3 (Deep only):             Interpretation Frame + 1 verification pass
  //                                  (tool-checked quality gate — ALL providers)
  // Ultra (depth=3):                 Deep framing + 2 verification passes
  //                                  (verification + adversarial critique — ALL providers)
  // ══════════════════════════════════════════════════════════════════════

  // ── Stage 1: REMOVED — quickClassify() deleted (Boss directive May 2026)
  // The 20-char "simple" classification was the root cause of dropped tool usage:
  // "yes please" (10 chars) → classified as "simple" → LLM told to skip tools → task breaks.
  // Model (Claude Sonnet) selects its own tools reliably. No pre-filter needed.
  // ── Pre-LLM intelligence injection: plan / P2 record / emotional tick / DNA injection /
  //    research-mode directive / inline think wrap — [AME u264 f0115 seam-3] zone lifted
  //    byte-verbatim (L416–L464, 49L) to ./pre-llm-intel-injection.js (value-return contract).
  const { runPreLlmIntelInjection } = require("./pre-llm-intel-injection"); // seam (f0115)
  const _intelOut = await runPreLlmIntelInjection.call(this, {
    text,
    thinkDepth,
    model,
    provider,
    modelName,
    logger,
  });
  const plan = _intelOut.plan;
  let _dnaInjection = _intelOut._dnaInjection;
  const _isSimpleMsg = _intelOut._isSimpleMsg;
  const effectiveModel = _intelOut.effectiveModel;

  // ── 6. Stream via fullStream (captures ALL steps including post-tool text) ─
  const toolsUsed = [];
  let _toolResultDigest = []; // [2026-09-13] bounded tool outputs for lesson evidence
  let fullText = "";
  let _streamError = null; // S1: capture mid-stream errors for post-stream recovery
  // FIX 2026-09-14 (Brian): provider-level (quota/auth/billing) errors must be
  // flagged even when the stream died AFTER work was done — otherwise the dead key
  // is never reported and gets re-selected on every following turn.
  let _streamErrRetryable = false;
  let _streamCompletedCleanly = false; // UX: true only when the fullStream drained without error/throw
  let _fullTextIsError = false; // S1-FIX: track if fullText was set from _friendlyError (not real AI text)
  let thinkText = ""; // ← accumulated reasoning/thinking tokens
  let _taskAbort = null; // AbortController for user-initiated stop
  let _idleTimer = null; // Stream idle timeout — declared before try so catch can safely clear it
  let _toolRunning = 0; // [P0 2026-10-28] in-flight tool count for the two-tier stall watchdog
  let _watchdog = null; // No-progress watchdog handle — declared before try (TDZ-safe) so catch can clear it
  const _tdHolder = {}; // [2026-12-06] turn-level hard deadline (outermost stall net) — see turn-deadline-wire.js
  // [AME C305] ActionLedger construction + trace-session id moved to ./action-ledger-init
  // (factory-return-handle - many downstream _actionLedger consumers re-bind from {ledger}).
  const _actionLedger = require("./action-ledger-init").createActionLedger({
    dataDir: this.dataDir,
  }).ledger;
  this._activeAbortController = null; // exposed so relay can abort externally
  const _taskTimeoutHandle = null;
  // B5-FIX: error loop early abort — track consecutive all-error steps
  let _consecutiveErrorSteps = 0;
  const ERROR_LOOP_THRESHOLD = resolveErrorLoopThreshold(this.config); // configurable: env YOY_ERROR_LOOP_THRESHOLD > config.advanced.automation.errorLoopThreshold > config.errorLoopThreshold > 8
  let _errorNudgesSent = 0; // [F-03 promotion] error-spiral nudges sent this turn (max 2)
  // 2026-09-25 THRESHOLD-LOOSEN: only REPEATED identical failures count toward
  // the abort. A changing failure signature means the model is still exploring
  // (trying different tools/paths) — a healthy run, not a stuck loop.
  let _lastErrorSignature = "";

  try {
    // [AME u264 seam-13] Request preamble (thinking-depth + provider options +
    // CoT prefix into last user msg + o-series temperature gate + system-prompt
    // assembly + Anthropic cache options) lifted VERBATIM (79L) to
    // ./run-inner-request-preamble.js (value-return contract: 4 outputs).
    const _preambleOut = await require("./run-inner-request-preamble").build.call(this, {
      text,
      thinkDepth,
      provider,
      modelName,
      allMessages, // in-place CoT-prefix mutation of the last user msg preserved (reference)
      _isSimpleMsg,
      finalSystemPrompt,
      _dnaInjection,
      _dciMemBlockText,
      isTrivialMessage,
    });
    const providerOptions = _preambleOut.providerOptions;
    const isOSeries = _preambleOut.isOSeries;
    const effectiveSystemPrompt = _preambleOut.effectiveSystemPrompt;
    const _cacheProviderOptions = _preambleOut._cacheProviderOptions;
    const MAX_AUTO_CONTINUE = 5;
    let _autoContinueCount = 0; // per-run (this.run) continuation budget
    let _abortStopLogged = false; // [P3-138] abort-storm guard logs once per run
    let _stuckLoopNudgesSent = 0; // [2026-10-29] stuck-loop: nudge before stop (max 2)
    let _lastFinishReason = null; // updated in onStepFinish — final step's reason
    // [TDZ P0 2026-11-05] hoisted ABOVE onStepFinish: was declared ~L571 AFTER its
    // use at L507 (`if (_sb.wasTruncated) _wasTruncated = true;`) — run-before-decl
    // = ReferenceError. Pinned by tdz-declaration-order-guard.test.js.
    let _wasTruncated = false; // set when finishReason=length/max_tokens — user should know response was cut
    let _stoppedByStuckLoop = false; // [#960 F4] set by stopWhen island via _st when stuck-loop nudges exhaust — delivery appends the honest-stop hint
    let _stoppedByStepBudget = false; // [w1130b] set by the stop island when the per-turn budget ceiling fires
    const _milestones = []; // [P2 過程可見度] step 邊界里程碑（spec: agent-visibility-spec-v1.md）

    const _psf = require("./run-inner-prepare-step"); // [AME u264 seam-9] prepareStep factory
    const _swf = require("./run-inner-stop-when"); // [AME u264 seam-10] stopWhen factory
    // [AME u264 seam-10] live state handle. 4 write-back counters need getter+setter;
    // 3 names mutated elsewhere in this file need getter-only so the island never reads a
    // frozen snapshot (plain destructure would silently kill abort + error-spiral detection).
    const _st = {
      get _abortStopLogged() {
        return _abortStopLogged;
      },
      set _abortStopLogged(v) {
        _abortStopLogged = v;
      },
      get _autoContinueCount() {
        return _autoContinueCount;
      },
      set _autoContinueCount(v) {
        _autoContinueCount = v;
      },
      get _errorNudgesSent() {
        return _errorNudgesSent;
      },
      set _errorNudgesSent(v) {
        _errorNudgesSent = v;
      },
      get _stuckLoopNudgesSent() {
        return _stuckLoopNudgesSent;
      },
      set _stuckLoopNudgesSent(v) {
        _stuckLoopNudgesSent = v;
      },
      // [#960 F4] write-back pair for the honest-stop flag (set inside the
      // stopWhen island, read by delivery to append ./stuck-stop-hint.js).
      get _stoppedByStuckLoop() {
        return _stoppedByStuckLoop;
      },
      set _stoppedByStuckLoop(v) {
        _stoppedByStuckLoop = v;
      },
      get _stepBudgetCapped() {
        return _stepBudgetCapped;
      },
      get _stoppedByStepBudget() {
        return _stoppedByStepBudget;
      },
      set _stoppedByStepBudget(v) {
        _stoppedByStepBudget = v;
      },
      get maxSteps() {
        return maxSteps;
      },
      get _consecutiveErrorSteps() {
        return _consecutiveErrorSteps;
      },
      get _taskAbort() {
        return _taskAbort;
      },
    };
    // [2026-11-22 13:30 row 80 DIAGNOSTIC] One line immediately before the provider call: how many tools, how big the
    // prompt, which model. Silence after `register topic=home` means the turn dies somewhere between registration and
    // here — this line tells us whether we reached the call at all, and how much we were asking the provider to swallow.
    try {
      const _toolCount = tools && typeof tools === "object" ? Object.keys(tools).length : 0;
      const _promptChars =
        String(effectiveSystemPrompt || "").length +
        allMessages.reduce((n, m) => n + String(m && m.content ? m.content : "").length, 0);
      logger.warn(
        "[turn-trace] provider-call model=" + modelName + " tools=" + _toolCount + " promptChars=" + _promptChars,
      );
    } catch (err) {
      // diagnostics must never block the call — but say that they failed
      logger.warn("[turn-trace] emit failed: " + (err && err.message));
    }
    // [w1219] Remember the model that answers this turn so provenance-stamping
    // tools (document footers) can name it. Best-effort — never blocks the call.
    try {
      require("./tool-state").setLastModelUsed(
        modelName || (effectiveModel && (effectiveModel.modelId || effectiveModel.apiName)) || "",
      );
    } catch (_mmErr) {
      // provenance is optional — but never silent about *why* it is missing
      logger.warn("[w1219] model-label record failed: " + (_mmErr && _mmErr.message));
    }
    const streamArgs = {
      model: effectiveModel,
      system: effectiveSystemPrompt, // always string, never in messages[]
      messages: allMessages, // only user/assistant messages
      tools,

      // ── Item 3: stopWhen — natural exit + stuck-loop protection ─────────────
      //
      // Philosophy: the model governs its own pace. Simple tasks exit in 1 step
      // naturally. Complex tasks run as many steps as they need. MAX_STEPS (40) is
      // the final safety net — never a capability cap.
      //
      // Two exit conditions:
      // 1. NATURAL: model finished with text, no tool calls, clean finishReason.
      // 2. STUCK LOOP: same tool called with same args 3× in a row = infinite loop.
      //    This is the ONLY artificial stop — protects against rare error spirals.
      stopWhen: _swf.makeStopWhen({
        logger,
        allMessages,
        ERROR_LOOP_THRESHOLD,
        MAX_AUTO_CONTINUE,
        checkErrorSpiral,
        detectStuckLoop,
        // [win-sync w1130c] the island cannot read `this.toolExecutor` (module scope after seam-10)
        toolExecutor: this.toolExecutor,
        _st,
      }),

      // ── Item 2: prepareStep — dynamic context injection between steps ─────────
      prepareStep: _psf.makePrepareStep({
        maxSteps,
        finalSystemPrompt,
        _actionLedger,
        detectReadOnlyStagnationNudge,
        detectTrueRepeatNudge,
        detectBlindRetryNudge,
        contextWindow: this._contextWindow || DEFAULT_CONTEXT_WINDOW,
        contextProfile,
        logger,
      }),
      // [P2-13] Terminal-dead providers get NO SDK retries — terminal quota
      // cannot succeed on attempt 2-4; skip straight to cascade failover
      // (fleet incident: 4 guaranteed-dead attempts every ~15 min for hours).
      maxRetries: isProviderTerminalDead(provider) ? 0 : 3,
      // maxTokens removed (Boss directive, 2026-05-17): let SDK + provider API decide output limit.
      // Anthropic SDK auto-clamps. OpenAI/Google enforce at API level. No more stale registry caps.
      experimental_transform: smoothStream(),

      // All tool schemas sent — model selects tools based on task context.
      // Namespace pre-filtering removed: regex gaps caused wrong tools to be locked,
      // breaking tasks. Full schema set (~7K tokens) is the correct tradeoff.

      // ── Item 1: onStepFinish — per-step telemetry + step progress callback ───
      onStepFinish: (step) => {
        // [AME C385] step-boundary telemetry + truncation detection extracted VERBATIM to
        // ./step-boundary-telemetry.js (was L1192-1206, 15L). Two write-out vars come back as
        // a decision object: _lastFinishReason is assigned unconditionally (as before), and
        // _wasTruncated may only ever be SET TRUE — never reset.
        const _sb = require("./step-boundary-telemetry").handleStepBoundary({
          step,
          touchProgress: () => require("./stream-timers-consume").beatProgress(), // lazy: no require cycle
        });
        _lastFinishReason = _sb.lastFinishReason;
        if (_sb.wasTruncated) _wasTruncated = true;
        require("./turn-heartbeat").touch(this.dataDir); // [P3-85] step done → still LIVE
        require("./turn-deadline-wire").touchTurnDeadline(_tdHolder);
        const stepTools = _sb.stepTools;
        const tok = _sb.tok;
        // [AME C384] step-milestone build + onStep emission extracted VERBATIM to
        // ./step-milestone-emit.js (was L1207-1226, 20L). Build failure is still
        // swallowed inside the module; onStep payload is byte-identical.
        require("./step-milestone-emit").emitStepMilestone({
          step,
          stepTools,
          tok,
          t0,
          _milestones,
          onStep,
        });

        // B5-FIX: update error loop counter
        // A step "all errors" = had tool calls AND every tool result indicates failure
        const toolResults = step.toolResults || [];
        const hadToolCalls = (step.toolCalls?.length || 0) > 0;
        // [AME C346] Extracted VERBATIM to ./error-loop-counter.js (zero behaviour change).
        // State stays owned here; the module computes and returns the next values.
        {
          const _elc = require("./error-loop-counter").countErrorStep({
            step,
            toolResults,
            hadToolCalls,
            ERROR_LOOP_THRESHOLD,
            isEnvironmentalError,
            errorSignature,
            _consecutiveErrorSteps,
            _lastErrorSignature,
          });
          _consecutiveErrorSteps = _elc._consecutiveErrorSteps;
          _lastErrorSignature = _elc._lastErrorSignature;
        }
      },

      onFinish: async () => {
        // Reset idle timer for local AI runtimes after each successful call
        // Token accounting moved to await result.usage (post-stream) — more reliable
        if (LOCAL_AI_PROVIDERS.has(provider)) lifecycle.use(provider);
      },
    };
    if (!isOSeries) streamArgs.temperature = 0.7;

    // ── Output limit: registry-driven, passed as `maxOutputTokens` ─────
    // [AME C336] Extracted VERBATIM to ./output-limit-resolve.js (zero behaviour change).
    streamArgs.maxOutputTokens = require("./output-limit-resolve").resolveOutputLimit({
      registryLoader,
      modelName,
      model,
      contextWindow: this._contextWindow,
      effectiveSystemPrompt,
      allMessages,
      tools,
      logger,
    });
    // SEV-1: MERGE, never overwrite — cache flags + thinking flags share one bag.
    const _mergedPO = _mergeProviderOptions(_cacheProviderOptions, providerOptions);
    if (_mergedPO) streamArgs.providerOptions = _mergedPO;

    // ── Task timeout REMOVED — tasks run until completion ──────────────────
    // AbortController still wired for USER-INITIATED abort (stop button only).
    _taskAbort = new AbortController();
    this._activeAbortController = _taskAbort;
    // [AME C390] Extracted VERBATIM → ./scoped-abort.js registerTopicAbort().
    require("./scoped-abort").registerTopicAbort(this, topicContext && topicContext.id, _taskAbort, { source }); // [E2 2026-10-29] source lets a user message abort only BACKGROUND runs
    if (this.toolExecutor && typeof this.toolExecutor.setAbortSignal === "function") {
      this.toolExecutor.setAbortSignal(_taskAbort.signal);
    }
    streamArgs.abortSignal = _taskAbort.signal;
    require("./turn-deadline-wire").armTurnDeadline({ holder: _tdHolder, taskAbort: _taskAbort, logger });

    // [AME u264 seam-14] Stream-consume + success-finalize island lifted VERBATIM
    // (163L, zone sha1 b56de1e3c3ab) to ./run-inner-stream-success.js.
    // The island owns: stream consume wiring (idle timer + watchdog +
    // fullStream consume), clean-completion flag, S1 post-stream recovery,
    // truncation hint, ledger finalize + playbook capture + last-turn bookkeeping,
    // token accounting, onStream(null) done-signal, post-response side effects,
    // empty-response fallback and quality gate. `.call(this)` preserves the host
    // receiver (._lastActionLedger/._lastTurnTime/._lastToolsUsed writes stay
    // verbatim); caller re-binds the let flags and owns _usageData + collected
    // attachments via the return handle (success-path return reads the handle copy;
    // catch keeps the ORIGINAL input attachments — semantics identical).
    const _scs = await require("./run-inner-stream-success").fire.call(this, {
      text,
      label,
      source,
      threadId,
      provider,
      modelName,
      selected,
      plan,
      thinkDepth,
      tools,
      model,
      providerOptions,
      finalSystemPrompt,
      effectiveSystemPrompt,
      allMessages,
      onStream,
      streamArgs,
      toolsUsed,
      fullText,
      thinkText,
      _streamError,
      _streamErrRetryable,
      _fullTextIsError,
      _streamCompletedCleanly,
      _taskAbort,
      _idleTimer,
      _watchdog,
      _toolRunning,
      _actionLedger,
      _toolResultDigest,
      _friendlyError,
      maskSecrets,
      _consecutiveErrorSteps,
      ERROR_LOOP_THRESHOLD,
      _taskTimeoutHandle,
      _wasTruncated,
      _lastFinishReason,
      _stageT,
      t0,
      logger,
    });
    fullText = _scs.fullText;
    thinkText = _scs.thinkText;
    _streamError = _scs.streamError;
    _streamErrRetryable = _scs.streamErrRetryable;
    _fullTextIsError = _scs.fullTextIsError;
    _streamCompletedCleanly = _scs.streamCompletedCleanly;
    _idleTimer = _scs.idleTimer;
    _watchdog = _scs.watchdog;
    _toolRunning = _scs.toolRunning;
    const _usageData = _scs.usageData;
    const _attachments = _scs.attachments;
    // ── Reset thinking depth (prevent leak into next non-think request) ──
    // setZaiThinkingDepth() only clears _zaiThinkingDepth, which the live fetch
    // wrapper never reads (it reads _compatThinkingDepth). Reset both, for EVERY
    // provider: buildProviderOptions() returns early on depth 0, so nothing else
    // ever clears _compatThinkingDepth and a Think request would silently leak
    // thinking into the next plain one.
    // [AME u264 f0209 seam-8] provider think-depth reset + cold-start guard + task-card gate
    // lifted VERBATIM (36L, zone sha1 a2e4138e1bad) to ./run-inner-provider-reset-task-card.js.
    // Both requires (./cold-start-guard, ./task-card-gate) stay inside the island; `this`
    // preserved via .call(this); returns { fullText, taskCard } — caller owns both.
    const _prtc = require("./run-inner-provider-reset-task-card").applyProviderResetAndTaskCard.call(this, {
      provider,
      setZaiThinkingDepth,
      setCompatThinkingDepth,
      _streamCompletedCleanly,
      _streamError,
      toolsUsed,
      _fullTextIsError,
      fullText,
      _cascadeAttempt,
      MAX_CASCADE_ATTEMPTS,
      selected,
      modelName,
      _actionLedger,
      t0,
      _milestones,
    });
    fullText = _prtc.fullText;
    const _taskCard = _prtc.taskCard;
    // ── [#960 F4 2026-11-08] Honest-stop suffix ─────────────────────────────
    // A stuck-loop stop used to deliver a bare cut-off reply with zero
    // explanation. Mirror of the truncation-hint pattern (AME C345): pure
    // builder in ./stuck-stop-hint.js, idempotent, skipped on error text.
    const _stuckHinted = require("./stuck-stop-hint").buildStuckStopHint({
      fullText,
      _stoppedByStuckLoop,
      _fullTextIsError,
    });
    if (_stuckHinted !== null) fullText = _stuckHinted;
    const _budgetHinted = require("./step-budget-hint").appendStepBudgetHint({ fullText, _stoppedByStepBudget, _fullTextIsError });
    if (_budgetHinted !== null) fullText = _budgetHinted;
    return {
      content: fullText,
      provider,
      model: modelName,
      toolsUsed,
      thinking: thinkText,
      usage: _usageData,
      attachments: _attachments,
      isSmartRouted,
      routeComplexity,
      taskCard: _taskCard,
      // [KEY-TRUTH 2026-11-08] The key that ACTUALLY served this turn (truthful
      // after cascade failover). Body lives in served-route-payload.js to keep
      // this host under its 724..800 line ratchet.
      ...buildServedRoutePayload(selected, this.config),
    };
  } catch (e) {
    clearTimeout(_idleTimer); // Clear stream idle timeout on error path
    if (_watchdog) _watchdog.disarm(); // watchdog no longer needed
    clearTimeout(_taskTimeoutHandle); // no-op safety (timeout removed)
    // Graceful timeout message — never silent
    // Task timeout REMOVED — this catch only fires for genuine errors now.
    // User-initiated aborts are handled by relay.js abortCurrentMission().
    // ── Cascade failover: if retryable and we still have other keys, try the next one ──
    // S3 FIX: Don't cascade if meaningful work was already done (tools ran or text generated).
    // The S1 fix only covers stream "error" chunks. Errors thrown by the SDK itself
    // (fetch failures, abort errors, network hiccups) bypass S1 and land here directly.
    // Without this guard, ANY transient throw during streaming kills completed tool work.
    // ── [#960 2026-10-31] Runtime aborts cascade BEFORE user-abort delivery ──
    // stream_idle_timeout / no_progress_watchdog are OUR timers firing on a
    // suspected-dead provider call — they are NOT user stops. If nothing
    // meaningful was produced yet (TTFT stall: the "no response for minutes"
    // bug), regenerate on the next key/entry instead of delivering nothing.
    // When work already exists, fall through to the S3 partial-delivery
    // paths below (completed tool work must never be thrown away — S3 guard).
    // [AME u264 seam-12] Remaining catch tail (seam-11 cascade bridge +
    // retry-exhausted graceful delivery + S3 partial-delivery + B2 context-
    // cap learning + retryable cascade + vision rejection + error-surface
    // tail) extracted VERBATIM to ./run-inner-catch-tail.js. Every path
    // returns a response; .call(this) keeps the host receiver identical.
    return await require("./run-inner-catch-tail").fire.call(this, {
      e,
      toolsUsed,
      fullText,
      selected,
      _cascadeAttempt,
      MAX_CASCADE_ATTEMPTS,
      logger,
      _watchdog,
      provider,
      modelName,
      thinkText,
      _taskTimeoutHandle,
      _taskAbort,
      text,
      attachments,
      history,
      source,
      onStream,
      onStep,
      thinkDepth,
      contextUtilization,
      _skipEntries,
      _sticky,
      buildCascadeSkipSet,
      selectModel,
      applyCircuitBreaker,
      _fullTextIsError,
      _streamError,
      _streamErrRetryable,
      _streamCompletedCleanly,
      _friendlyError,
      isRetryableProviderError,
      __turnResumeRound,
      maxSteps,
      threadId,
      compressionTier,
      contextProfile,
      systemPromptOverride,
      deepThinking,
      topicContext,
      // [#960-d 2026-12-09] the run's own action ledger — the catch island reads
      // getDeliveryCheck() to tell the next key which tool work already happened
      actionLedger: _actionLedger,
      toolResultDigest: _toolResultDigest,
    });
  } finally {
    require("./turn-deadline-wire").disarmTurnDeadline(_tdHolder); // success, error or cascade
  }
}

module.exports = { runInner };
