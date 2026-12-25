/**
 * DCI Pure Memory System v6.2 — Main Entry Point
 *
 * CHANGES FROM v6.1:
 * - Summarizer now uses internal-provider-router (ANY provider, not just OpenAI)
 * - Removed legacy gate flags (isV2, isPureDCI) — isDCI is the sole identifier
 * - Zero forced OpenAI dependency — works with ZAI, Google, Qwen, Groq, etc.
 *
 * ARCHITECTURE:
 * - SessionSummarizer: ONE API call → topic card + atomic facts
 * - FactIndex: In-memory index of structured facts (instant search)
 * - DCITools: Surfaces facts in memory_search, memory_read, memory_list
 * - Zero additional API cost — facts extracted in same call as topic cards
 *
 * PROVIDER STRATEGY:
 * - Summarizer uses internal-provider-router to pick cheapest available LLM
 * - Falls back to user's primary chat provider if no cheaper option exists
 * - Embedding uses local BGE-M3 ONNX (zero API cost, 1024D multilingual)
 */

const { DCIStore } = require("./store");
const { DCITools } = require("./tools");
const { DCIAgent } = require("./agent");
const { DCISemantic } = require("./semantic");
const { SessionSummarizer } = require("./summarizer");
const { FactIndex } = require("./fact-extractor");
const { Logger } = require("./logger");
const turnRecallStash = require("./turn-recall-stash");
const path = require("path");
const fs = require("fs");
// Paths come from the runtime owner — never re-derive them locally.
const { getPath } = require("../runtime/paths");

// [W410 2026-11-12] Vector-index starvation fix — process-wide semantic
// singleton. Measured root cause (see memories/vector-index-starvation-
// rootcause-20261112.json): DCIPureMemory was rebuilt ~30×/day (hot restarts,
// specialist wiring); every rebuild ran `new DCISemantic()` → a FRESH
// _embedBuffer, _table=null until its init raced, and the module RAM-governor
// re-bound to the newest instance. The store kept writing through whichever
// instance it was handed at ITS init, so turns queued into buffers nobody
// drained — or never queued at all (_writeReady() false on an un-init'd
// instance). Net effect: dci_conversations/dci_lessons lance tables stalled
// from 2026-08-23 while corpus JSONL stayed healthy (data safe, index
// starved — semantic recall silently degraded to keyword fallback).
// ONE shared instance keeps store.setSemantic, the drain worker and the RAM
// governor pointed at the SAME buffer. init() already dedupes via
// _initPromise, so repeated initialize() calls across rebuilds are safe.
// [2026-12-23] LanceDB runs in a child process — see semantic-owner.js.
// Evidence: Electron-2026-12-22-213904.ips — SIGABRT inside lancedb native addon
// on the main thread; a Rust panic calls abort(), which no JS handler can catch.
const _sharedDCISemantic = require("./semantic-owner").createSharedSemantic();

class DCIPureMemory {
  constructor(dataDir, opts = {}) {
    this.isDCI = true; // Sole identifier — Pure DCI is the only memory system
    this._log = new Logger("DCI:Pure");
    this._dataDir = dataDir;

    // Core components
    this._store = new DCIStore(dataDir);
    // [W410 2026-11-12] Use the shared semantic singleton — see definition
    // above. Fresh instances per rebuild orphaned every embed buffer and
    // re-raced init ~30×/day; one instance keeps store/tools/governor
    // coherent across DCIPureMemory rebuilds.
    this._semantic = _sharedDCISemantic;
    this._summarizer = new SessionSummarizer({ dataDir, apiKey: null, model: this._model, baseUrl: this._baseUrl });
    this._factIndex = new FactIndex(dataDir);
    this._tools = new DCITools(this._store, this._semantic, this._summarizer);

    // IdentityCore — loads identity/core.json (used by EnvProbes specialists)
    // Fail-open by design: identity is optional, but silence here disables
    // EnvProbes timezone baseline and personality identity reads.
    try {
      const { IdentityCore } = require("../memory/identity-core");
      this.identityCore = new IdentityCore(dataDir);
    } catch (err) {
      this.identityCore = null;
      this._log.warn("IdentityCore unavailable — EnvProbes timezone baseline & personality identity degraded", {
        error: err && err.message,
      });
    }

    this.activeWorkingMemory = {
      activeFiles: [],
      activeAttachments: [],
      currentTopic: null,
      topicIndex: null, // cross-topic memory map (all topics summary) — injected into LLM prompt
      topicWakeup: null, // per-topic WARRIOR_WAKEUP snapshot — prevents cold start on topic return
      pendingTasks: [],
      saveActiveWorkingMemory: () => this.saveActiveWorkingMemory(),
      resetActiveWorkingMemory: () => {
        this.activeWorkingMemory.currentTopic = null;
        this.activeWorkingMemory.topicIndex = null;
        this.activeWorkingMemory.topicWakeup = null;
        this.activeWorkingMemory.pendingTasks = [];
        this.activeWorkingMemory.activeFiles = [];
        this.activeWorkingMemory.activeAttachments = [];
        return { ok: true };
      },
    };

    // Adapter: outputQualityEngine stub (relay.js:5765 calls assessAndPolish)
    // FIX 2026-09-12: return the object shape relay.js expects ({text, changes, score}).
    // The old stub returned a raw string, so `_oqeP2.changes.length` threw
    // "Cannot read properties of undefined (reading 'length')" on EVERY reply
    // (8+ warn/day in main.log) and polish never ran.
    this.outputQualityEngine = {
      assessAndPolish(text, ctx) {
        return { text, changes: [], score: null };
      },
    };

    // Adapter: consolidation state stub (main.js:7266 reads .state)
    this._consolidation = {
      state: { phase: "idle", lastRun: null, pendingCount: 0 },
    };

    this._agent = null;
    this._apiKey = null;
    this._model = "gpt-4.1-mini";
    this._baseUrl = "https://api.openai.com/v1";
    this._providerId = null;
    this._embApiKey = null;
    this._embEndpoint = null;
    this._embModel = null;
    this._embDims = 1024; // Universal multi-provider dimension

    this._initialized = false;
    this._summarizedSessions = new Map();
    this._legacyDir = null;
  }

  // ── Public getters (mem-verify.js contract + legacy callers) ──
  get store() {
    return this._store;
  }
  get semantic() {
    return this._semantic;
  }
  get semanticSearch() {
    return this._semantic;
  }
  get consolidation() {
    return this._consolidation;
  }
  get memoriesPath() {
    return this._dataDir ? getPath("dciCorpus", this._dataDir) : null;
  }

  setLegacyDir(legacyPath) {
    if (legacyPath && this._store && typeof this._store.setLegacyDir === "function") {
      this._store.setLegacyDir(legacyPath);
      this._legacyDir = legacyPath;
    }
  }

  async initialize(config = {}) {
    await this._store.init();

    // ── Provider selection via internal-provider-router ──────────────────
    // Picks the cheapest available LLM from ALL saved API keys.
    // Falls back to direct OpenAI scan for backward compatibility.
    // This replaces the old OpenAI-only scan that left summarizer disabled
    // for users with ZAI, Google, Qwen, or other providers.
    let summarizerKey = null;
    let summarizerModel = null;
    let summarizerBaseUrl = null;
    let summarizerProviderId = null;

    try {
      const router = require("../memory/internal-provider-router");
      if (config.apiKeys && config.apiKeys.length > 0) {
        router.scanKeys(config.apiKeys, config.primaryProvider);
      }
      const preferred = router.getPreferredLLM();
      if (preferred?.apiKey) {
        summarizerKey = preferred.apiKey;
        summarizerModel = preferred.model;
        summarizerBaseUrl = preferred.baseUrl || preferred.endpoint;
        summarizerProviderId = preferred.providerId || "unknown";
        this._log.info(
          "Provider router selected: " +
            (preferred.displayName || summarizerProviderId) +
            " / " +
            summarizerModel +
            " for summarization",
        );
      }
    } catch (routerErr) {
      this._log.warn("Internal provider router unavailable: " + routerErr.message + " — falling back to direct scan");
    }

    // (Router handles all providers — no OpenAI-only fallback needed)

    // Store resolved provider info
    this._apiKey = summarizerKey;
    if (summarizerModel) this._model = summarizerModel;
    if (summarizerBaseUrl) this._baseUrl = summarizerBaseUrl;
    if (summarizerProviderId) this._providerId = summarizerProviderId;

    if (!summarizerKey) {
      this._log.warn(
        "No LLM provider available — topic cards + facts will be skipped (saveConversation still works, just no enrichment)",
      );
    }

    if (config.model) {
      this._model = config.model;
    }

    this.setProviderConfig(config);
    if (this._summarizer && typeof this._summarizer.setAuthErrorHandler === "function") {
      this._summarizer.setAuthErrorHandler(() => {
        // [2026-10-31 P0] Per-KEY skip, not per-PROVIDER: a terminal-quota death on
        // ONE zai-coding account used to skip the whole 'zai' family (norm() maps
        // every zai-coding key to 'zai'), so 3 healthy sibling keys were filtered
        // out and the summarizer fell straight to DeepSeek/OpenAI (Boss: "一條 key
        // 爆 quota 就成個 provider cut 咗…應該逐條 key 咁試"). Now we skip only
        // the dead KEY material; sibling keys of the same provider stay eligible.
        const deadKey = String(this._apiKey || "");
        if (deadKey) {
          const keySet = new Set(this._skipKeys || []);
          keySet.add(deadKey);
          this._skipKeys = Array.from(keySet);
        }
        this._log.warn("Summarizer auth failed — re-resolving (skipping dead key …" + deadKey.slice(-6) + ")");
        return this.refreshProviders(this._providerConfig || {}, { skipKeys: this._skipKeys });
      });
    }

    this._agent = new DCIAgent({
      tools: this._tools,
      apiKey: this._apiKey,
      model: this._model,
      baseUrl: this._baseUrl,
      providerId: this._providerId,
      maxTurns: 15,
    });

    // Initialize semantic index
    const vectorsPath = getPath("dciVectors", this._dataDir);
    try {
      const corpusDir = getPath("dciCorpus", this._dataDir);
      await this._semantic.init({ vectorsPath, corpusDir });
      this._store.setSemantic(this._semantic);
      this._tools.setSemantic(this._semantic);
      this._log.info("Semantic index initialized — hybrid DCI active");
    } catch (err) {
      this._log.warn("Semantic index init failed — grep-only mode: " + err.message);
    }

    // Initialize summarizer with resolved provider info
    this._applyProviderConfig(this._summarizer, this._apiKey);
    await this._summarizer.loadCache();
    this._tools.setSummarizer(this._summarizer);

    // Initialize fact index — load existing facts from disk
    await this._factIndex.load();
    this._tools.setFactIndex(this._factIndex);
    this._log.info("Fact index loaded — " + this._factIndex.count() + " facts indexed");

    this._initialized = true;

    const stats = await this._store.getStats();
    this._log.info(
      `Initialized — ${stats.sessionCount} sessions, ${stats.totalMessages} messages, ${this._factIndex.count()} facts in corpus`,
    );
  }

  /**
   * [W5 2026-11-03] Schedule the empty-table self-heal.
   *
   * Bounded poll: a fresh boot opens the LanceDB table asynchronously, so we
   * wait up to MAX_ATTEMPTS * RETRY_MS for the handle. Once open we look at the
   * real row count — this is what makes the check idempotent across restarts.
   */
  _scheduleEmptyTableSelfHeal(attempt = 0) {
    const MAX_ATTEMPTS = 20;
    const RETRY_MS = 1500;
    setImmediate(() => {
      (async () => {
        try {
          if (!this._semantic) return;
          const open = typeof this._semantic.isIndexOpen === "function" ? this._semantic.isIndexOpen() : true;
          if (!open) {
            if (attempt < MAX_ATTEMPTS) {
              setTimeout(() => this._scheduleEmptyTableSelfHeal(attempt + 1), RETRY_MS);
            } else {
              this._log.warn("Self-heal: semantic index never opened — skipped");
            }
            return;
          }
          const stats = await this._semantic.getStats();
          if ((stats.vectors || 0) > 0) return; // healthy — nothing to do
          const corpusDir = getPath("dciCorpus", this._dataDir);
          const fmod = require("fs");
          const corpusCount = fmod.existsSync(corpusDir)
            ? fmod.readdirSync(corpusDir).filter((f) => f.endsWith(".jsonl")).length
            : 0;
          if (corpusCount === 0) {
            this._log.info("Self-heal: vector table empty but no corpus on disk — nothing to recover");
            return;
          }
          this._log.info("Self-heal: vector table empty + " + corpusCount + " corpus files — rebuilding once...");
          await this._semantic.rebuild(corpusDir);
          const after = await this._semantic.getStats();
          this._log.info("Self-heal complete — vectors now " + (after.vectors || 0));
        } catch (err) {
          this._log.warn("Self-heal failed (non-critical): " + err.message);
        }
      })();
    });
  }

  setApiKey(key) {
    const wasNull = !this._apiKey;
    this._apiKey = key;
    if (this._agent) {
      this._agent.setApiKey(key);
    }
    if (this._semantic) {
      this._semantic.setApiKey(key);
      // [W5 2026-11-03] Empty-table self-heal — SINGLE path for both cases.
      //
      // The old code only backfilled when `wasNull` was true (key going from
      // unset → set), and even then gated on isReady(). Two failures fell out:
      //   1. Machines configured BEFORE the backfill feature existed
      //      (Fay: 2,782 real corpus files; Grace/Hugo/Brian: 0) hold an
      //      empty vector table that can never re-fire `wasNull`.
      //   2. isReady() is false whenever the embedder child is spun down
      //      (IDLE_SPIN_DOWN_MS frees ~1.3GB) — so the wasNull backfill also
      //      silently skipped on any idle machine. That is the FOURTH
      //      instance of this bug class.
      //
      // The helper below waits for the table handle to open, then checks the
      // LIVE row count: vectors > 0 → nothing to do (so it never re-embeds
      // on subsequent boots); vectors == 0 with corpus on disk → rebuild once.
      this._scheduleEmptyTableSelfHeal();
    }
    if (this._summarizer) {
      this._summarizer.setApiKey(key);
    }
    this._log.info("API key set");
  }

  setModel(model) {
    this._model = model;
    this._log.info(`Model set: ${model}`);
  }

  // [debt 2026-11-13] single owner for pushing provider fields onto an already-built
  // subsystem: 4 hand-copied guard blocks lived in initialize/setProvider/refreshProviders.
  // apiKey === undefined means "leave this target's key untouched" (setProvider path).
  _applyProviderConfig(target, apiKey, model = this._model, baseUrl = this._baseUrl) {
    if (!target) return;
    if (apiKey !== undefined && typeof target.setApiKey === "function") target.setApiKey(apiKey);
    if (typeof target.setModel === "function") target.setModel(model);
    if (typeof target.setBaseUrl === "function") target.setBaseUrl(baseUrl);
  }

  setProvider(baseUrl, model, providerId) {
    this._baseUrl = baseUrl;
    this._model = model || this._model;
    this._providerId = providerId || null;
    this._applyProviderConfig(this._agent, undefined, this._model, baseUrl);
    this._applyProviderConfig(this._summarizer, undefined, this._model, baseUrl);
    this._log.info(`Provider set: ${providerId || "unknown"} (${this._baseUrl}), model: ${this._model}`);
  }

  /**
   * Remember the config used at boot so a 401 can trigger a self-healing
   * re-resolve later (see the auth-error handler wired in initialize()).
   */
  setProviderConfig(config = {}) {
    this._providerConfig = {
      apiKeys: Array.isArray(config.apiKeys) ? config.apiKeys : [],
      primaryProvider: config.primaryProvider || null,
    };
  }

  /**
   * Re-resolve the summarizer provider from the latest config.
   *
   * FIX (2026-09-15): the provider + key were resolved ONCE at boot, so saving
   * new API keys mid-session left the summarizer holding the stale key, and a
   * dead saved key made every summarization 401 forever (looked like a hang).
   *
   * @param {Object} config - { apiKeys, primaryProvider }
   * @param {Object} [opts] - { skipProviderIds: string[] } providers to exclude
   * @returns {boolean} true when a usable provider was resolved
   */
  refreshProviders(config = {}, opts = {}) {
    try {
      const router = require("../memory/internal-provider-router");
      const norm = (p) =>
        String(p || "")
          .toLowerCase()
          .trim()
          .replace("zai-coding", "zai")
          .replace("zai_coding", "zai");
      const skip = new Set((opts.skipProviderIds || []).map(norm));
      // [2026-10-31 P0] per-KEY skip set (dead account material). Applied BEFORE
      // provider filtering so a single dead zai-coding account cannot evict its
      // healthy siblings. Provider-level skip stays for legacy callers only.
      const skipKeys = new Set((opts.skipKeys || []).map((k) => String(k || "").trim()).filter(Boolean));
      let keys = Array.isArray(config.apiKeys) ? config.apiKeys : [];
      if (skipKeys.size > 0) keys = keys.filter((k) => !skipKeys.has(String((k && k.key) || "").trim()));
      if (skip.size > 0) keys = keys.filter((k) => !skip.has(norm(k && k.provider)));
      if (keys.length === 0) {
        this._log.warn("refreshProviders: no usable API keys after skip filter");
        return false;
      }
      router.scanKeys(keys, config.primaryProvider || (keys[0] && keys[0].provider) || null);
      const preferred = router.getPreferredLLM();
      if (!preferred || !preferred.apiKey) {
        this._log.warn("refreshProviders: router returned no LLM provider");
        return false;
      }
      this._apiKey = preferred.apiKey;
      if (preferred.model) this._model = preferred.model;
      const newBase = preferred.baseUrl || preferred.endpoint;
      if (newBase) this._baseUrl = newBase;
      if (preferred.providerId) this._providerId = preferred.providerId;
      this._applyProviderConfig(this._summarizer, this._apiKey);
      // The agent holds its own key/model/baseUrl copies — sync it after every heal.
      this._applyProviderConfig(this._agent, this._apiKey);
      this._log.info("Provider refreshed → " + (this._providerId || "?") + " (" + this._model + ")");
      return true;
    } catch (err) {
      this._log.warn("refreshProviders failed: " + err.message);
      return false;
    }
  }

  setEmbeddingProvider(apiKey, endpoint, model, dimensions) {
    this._log.info("setEmbeddingProvider() is deprecated — local BGE-M3 (1024D) is always used");
  }

  setFileManager(fm) {
    if (this._tools && typeof this._tools.setFileManager === "function") {
      this._tools.setFileManager(fm);
      this._log.info("FileManager wired to DCI tools for KB previews");
    }
  }

  // ==================== CORE DCI METHODS ====================

  async saveConversation(first, userMessage, aiMessage) {
    if (!this._initialized) {
      await this.initialize();
    }

    const result = await this._store.saveConversation(first, userMessage, aiMessage);

    // summarize(sessionId, turns) needs {user, assistant, date} objects plus a
    // per-DAY session id: a bare channel name is cached forever, so a session
    // never re-summarises. The corpus jsonl keeps the original channel name.
    const channelSessionId = typeof first === "object" ? first.sessionId || result.sessionId : first;
    if (channelSessionId) {
      // [PROVEN 2026-11-06 port] Auto-summarize must inherit the SESSION's
      // real date, not the wall clock. Stamping `new Date()` on a historical
      // corpus duplicates each session's facts file under a "today" id and
      // poisons supersession (newest-wins) + recency decay in the ranker.
      const dateStr = (typeof first === "object" && first && first.date) || new Date().toISOString().slice(0, 10);
      const summarizeSessionId = `${channelSessionId}-${dateStr}`;
      const turnCount = Number(result.turnCount || result.turnIndex + 1 || 1);
      const lastSummarizedCount = this._summarizedSessions.get(summarizeSessionId) || 0;
      // Refresh on the first turn and then every five new turns. This keeps
      // topic cards/facts fresh without creating an API call on every message.
      if (lastSummarizedCount === 0 || turnCount - lastSummarizedCount >= 5) {
        this._summarizedSessions.set(summarizeSessionId, turnCount);
        // [2026-11-12 Boss directive — token/time efficiency] Summarising the
        // ENTIRE session on every 5th turn meant a 500-turn session shipped
        // ~120K tokens per call (600 chars x2 per turn, no cap): slow, costly,
        // and the direct cause of the 30s aborts. The topic card is cumulative
        // (topic/entities/facts persist), so the model only needs a bounded
        // recent window to refresh it.
        const SUMMARIZE_TURN_WINDOW = 40;
        const _allTurns = await this._store.getSessionTurns(channelSessionId);
        const turns = _allTurns.length > SUMMARIZE_TURN_WINDOW ? _allTurns.slice(-SUMMARIZE_TURN_WINDOW) : _allTurns;
        this._summarizer
          .summarize(summarizeSessionId, turns)
          .then((card) => {
            if (card) {
              this._log.info(`[${summarizeSessionId}] Auto-summarized: ${card.topic} (${turns.length} turns)`);
              if (card.facts && card.facts.length > 0) {
                // FactIndex exposes addFacts(sessionId, facts); keep the index in sync.
                this._factIndex.addFacts(summarizeSessionId, card.facts, dateStr);
              }
            }
          })
          .catch((err) => {
            this._log.debug(`[${summarizeSessionId}] Summarize deferred: ${err.message}`);
          });
      }
    }

    return result;
  }

  async getMemoryMessageForQuery(query, limit = 15) {
    // [single-recall-owner 2026-11-29] Consume the recall arm's search instead of
    // paying for a second one. working-memory.searchMemories already ran THIS
    // query in this turn at max(recallLimit, DCI_INJECT_LIMIT) and stashed the
    // formatted string; takeRecall hands it back only for the exact same query at
    // the exact same depth, single-use and short-lived. Any mismatch (different
    // text, deeper/shallower stash, expired entry) falls through to the original
    // search — the worst case is the old cost, never a wrong or larger inject.
    const stashed = turnRecallStash.takeRecall(this, query, limit);
    if (stashed) {
      this._log.debug("[DCI:Inject] reused this turn's recall search (0 extra searches)");
      return stashed;
    }
    return await this._tools.search(query, limit);
  }

  async getContext(query, opts = {}) {
    // Contract method — returns the canonical memory context package.
    // No external callers in src currently, but mem-verify.js expects it.
    const limit = opts?.limit || 8;
    const pkg = await this.buildPromptMemoryPackage(query, { limit });
    return pkg.memoryContext || "";
  }

  async search(query, limit = 15) {
    return await this._tools.search(query, limit);
  }

  async getStats() {
    const stats = await this._store.getStats();
    stats.factCount = this._factIndex.count();
    return stats;
  }

  // ── Wipe everything — corpus, vectors, facts, knowledge dirs ──────────────
  // Used by the Memory tab "Reset All Memories" danger zone. Resets the store
  // to a fresh-install state so all learned knowledge is truly gone.
  async wipe() {
    const results = { removed: 0, incomplete: false, failures: [] };
    // [W1110-1712] Every catch in this path used to be empty. wipe() backs the
    // Memory tab "Reset All Memories" danger zone — the user is told everything
    // is gone. A swallowed unlink/readdir/reset error means data SURVIVES a
    // "wipe" with zero signal, which is a privacy failure, not cosmetic.
    // Failures are now collected and returned (removed/incomplete/failures);
    // the happy path (nothing fails) behaves exactly as before.
    // [debt-beat 2026-11-16] one owner method per subsystem below; wipe() is
    // now a linear pipeline over those stages.
    await this._wipeStoreStage(results);
    this._wipeFactIndexStage(results);
    this._wipeSessionCounterStage(results);
    await this._wipeSummarizerStage(results);
    const fileFailures = [];
    results.removed += this._countKnowledgeFiles(fileFailures);
    for (const f of fileFailures) {
      results.incomplete = true;
      results.failures.push(f);
    }
    if (results.incomplete) {
      this._log.warn(
        "DCIPureMemory.wipe INCOMPLETE — " +
          results.removed +
          " item(s) removed, " +
          results.failures.length +
          " failure(s): " +
          results.failures.map((f) => f.stage + (f.code ? "(" + f.code + ")" : "")).join(", "),
      );
    } else {
      this._log.info("DCIPureMemory.wipe complete — " + results.removed + " items removed");
    }
    return results;
  }

  // Shared wipe-stage failure collector: marks the wipe incomplete and records
  // { stage, ...detail } exactly as the inline fail() helper used to.
  _stageFail(results, stage, detail) {
    results.incomplete = true;
    results.failures.push({ stage, ...detail });
  }

  async _wipeStoreStage(results) {
    try {
      if (this._store && typeof this._store.wipe === "function") {
        const r = await this._store.wipe();
        if (r && typeof r === "object") results.removed += r.removed || r.deleted || 0;
        else if (typeof r === "number") results.removed += r;
      }
    } catch (e) {
      this._log.warn("Wipe store error:", e.message);
    }
  }

  _wipeFactIndexStage(results) {
    try {
      if (this._factIndex && typeof this._factIndex.reset === "function") this._factIndex.reset();
      else if (this._factIndex && typeof this._factIndex.clear === "function") this._factIndex.clear();
    } catch (e) {
      // FactIndex still holds index entries for the facts we just deleted —
      // recall keeps answering from memory the user asked us to forget.
      this._stageFail(results, "fact-index-reset", { code: e && e.code, message: e && e.message });
      this._log.warn("Wipe fact-index reset FAILED (stale facts may survive):", e && e.message);
    }
  }

  _wipeSessionCounterStage(results) {
    // Bookkeeping only — recorded but never fatal, never marks incomplete.
    try {
      if (this._store) this._store._sessionCounter = 0;
    } catch (e) {
      results.failures.push({ stage: "session-counter-reset", fatal: false, message: e && e.message });
      this._log.debug("Wipe session-counter reset skipped: " + (e && e.message));
    }
  }

  // [PROVEN 2026-11-06 port] wipe() cleared store + FactIndex but NOT the
  // summarizer cache — stale .topic.json cards survived every wipe, and
  // summarize() short-circuits on cachedTurnCount >= incoming, so a re-ingest
  // never re-extracted facts (corpus refresh was silently a no-op).
  async _wipeSummarizerStage(results) {
    try {
      if (this._summarizer) {
        if (typeof this._summarizer.clearCache === "function") this._summarizer.clearCache();
        else if (this._summarizer._cache) {
          this._summarizer._cache.clear();
          this._summarizer._loaded = true;
        }
      }
      const corpusDir = this._summarizer && this._summarizer._corpusDir;
      if (corpusDir) await this._wipeCorpusFiles(corpusDir, results);
    } catch (e) {
      this._log.warn("Wipe summarizer cache error:", e.message);
    }
  }

  async _wipeCorpusFiles(corpusDir, results) {
    const fsp = require("fs").promises;
    let files = [];
    try {
      files = await fsp.readdir(corpusDir);
    } catch (e) {
      // ENOENT = nothing cached, which is already the desired end state.
      if (!e || e.code !== "ENOENT")
        this._stageFail(results, "corpus-scan", { dir: corpusDir, code: e && e.code, message: e && e.message });
    }
    for (const f of files) {
      if (f.endsWith(".topic.json") || f.endsWith(".facts.json")) {
        try {
          await fsp.unlink(require("path").join(corpusDir, f));
        } catch (e) {
          if (!e || e.code !== "ENOENT")
            this._stageFail(results, "corpus-delete", { file: f, code: e && e.code, message: e && e.message });
        }
      }
    }
  }

  // Optional `failures` array (W1110-1712): when supplied, per-file deletion
  // failures are collected instead of swallowed. Return value is unchanged
  // (number of files actually removed) so existing callers keep working.
  // [debt-beat 2026-11-16] per-dir / per-file work moved to single-owner
  // helpers; this method stays the only caller of both.
  _countKnowledgeFiles(failures = null) {
    const path = require("path");
    const dirs = ["learning", "long-term", "corrections", "briefings", "daily-log"];
    let count = 0;
    for (const d of dirs) {
      const dir = path.join(this._dataDir || "", "profile", "memories", "dci", d);
      count += this._wipeKnowledgeDir(dir, failures);
    }
    return count;
  }

  _wipeKnowledgeDir(dir, failures) {
    const fs = require("fs");
    let count = 0;
    try {
      if (!fs.existsSync(dir)) return 0;
      for (const f of fs.readdirSync(dir)) {
        if (f.endsWith(".md") || f.endsWith(".json") || f.endsWith(".jsonl")) {
          count += this._deleteKnowledgeFile(require("path").join(dir, f), failures);
        }
      }
    } catch (e) {
      // ENOENT = directory never existed → nothing to wipe (not a failure).
      if (e && e.code === "ENOENT") return count;
      if (failures) failures.push({ stage: "knowledge-dir-scan", dir, code: e && e.code, message: e && e.message });
      else this._log.warn("Wipe could not scan " + dir + ": " + (e && e.message));
    }
    return count;
  }

  _deleteKnowledgeFile(full, failures) {
    const fs = require("fs");
    try {
      fs.unlinkSync(full);
      return 1;
    } catch (e) {
      // ENOENT = already gone (goal reached). Anything else (EPERM /
      // EBUSY / EACCES) means the file SURVIVES the wipe — the user
      // was still told everything was deleted.
      if (e && e.code === "ENOENT") return 0;
      if (failures)
        failures.push({
          stage: "knowledge-file-delete",
          path: full,
          code: e && e.code,
          message: e && e.message,
        });
      else this._log.warn("Wipe could not delete " + full + ": " + (e && e.message));
      return 0;
    }
  }

  getDCIFileMap() {
    try {
      return this._tools.getDCIFileMap();
    } catch (_) {
      return null;
    }
  }

  // ==================== ADAPTER METHODS (for main.js / relay.js compatibility) ====================

  async init(dataDir, config) {
    if (dataDir) this._dataDir = dataDir;
    return await this.initialize(config);
  }

  getAdaptiveContext() {
    return "";
  }

  getV21Injection() {
    return null; // Legacy method — Pure DCI uses file map injection instead
  }

  buildMemoryBundle() {
    return { memoryContext: "" };
  }

  getMemoryContext() {
    return "";
  }

  /**
   * buildPromptMemoryPackage — canonical memory injection for prompts.
   * main.js:2272 calls this on every message to inject relevant memory.
   * Restored from contract (mem-verify.js) — was missing, silently disabling
   * the "SUPREME MEMORY V3" injection in main.js.
   *
   * [2026-11-09, Bible §5] This path runs on EVERY message, so a persistent
   * failure must not degrade every prompt to zero memory in silence. The
   * warn-once-per-outage + re-arm-on-recovery policy is owned by `_warnOnce`
   * (2026-11-13: was hand-copied per stage — a dedup fix to one missed others).
   * @returns {Promise<{memoryContext: string, facts: Array, recent: Array}>}
   */
  // Single owner for the per-stage warn-once + re-arm policy used below.
  // Was copy-pasted into each of the 3 stage catches (differing only in stage
  // key and label), so a dedup/re-arm fix to one silently missed the rest.
  _warnOnce(stage, label, err) {
    const msg = String((err && err.message) || err);
    if (this._injWarns[stage] === msg) return; // already voiced this outage
    this._injWarns[stage] = msg;
    this._log.warn("buildPromptMemoryPackage: " + label + ": " + msg);
  }

  async buildPromptMemoryPackage(query, opts = {}) {
    if (!this._injWarns) this._injWarns = {};
    try {
      const limit = opts?.limit || 8;
      const parts = [];
      // 1. Relevant conversation memory (grep + semantic hybrid)
      const searchText = await this._pmpSearchStage(query, limit);
      if (searchText && typeof searchText === "string" && searchText.trim()) {
        parts.push("=== Relevant Memories ===\n" + searchText.trim());
      }
      // 1.5 [2026-11-15 T2-B cat-3] Multi-fact synthesis — same corpus the
      // extractive path answered from ONE ranked fact of, composed into ONE
      // additive composite block so multi-fact questions get every facet.
      // Existing sections untouched; fail-open like every other stage.
      this._pmpSynthesisStage(query, parts);
      // 2. Facts are already included by the canonical memory_search result.
      // Keep the structured return value for callers, but do not append a second
      // copy into memoryContext (which used to double-inject facts and tokens).
      const facts = this._pmpFactStage(query, limit);
      // 3. Recent context (last N days), excluding sessions already represented
      // in the canonical search result.
      const recent = await this._pmpRecentStage(query, searchText, parts);
      const memoryContext = parts.length > 0 ? parts.join("\n\n") : "";
      return { memoryContext, facts, recent };
    } catch (e) {
      this._log?.warn?.("buildPromptMemoryPackage error (non-fatal): " + e.message);
      return { memoryContext: "", facts: [], recent: [] };
    }
  }

  // [debt-beat 2026-11-16] buildPromptMemoryPackage decomposition — each
  // injection stage below is a single owner; the pipeline itself stays linear
  // and every stage keeps its original fail-open semantics.
  async _pmpSearchStage(query, limit) {
    let searchText = "";
    try {
      searchText = await this.search(query, limit);
      delete this._injWarns.search; // re-arm warn on recovery
    } catch (e) {
      this._warnOnce("search", "search failed — memory injection degraded", e);
    }
    return searchText;
  }

  _pmpSynthesisStage(query, parts) {
    try {
      const ranker = require("./relevance-ranker.js");
      if (this._factIndex && typeof ranker.synthesizeAnswer === "function") {
        const synthesis = ranker.synthesizeAnswer(this._factIndex._facts || [], query, {
          // [2026-11-15 T2-F cat-1] 8 -> 10 candidate facts. Measured on the frozen
          // sample (t2-samples-v1.json, exact ids) with a control on the
          // unpatched ranker: 10 delivers the SAME cat-1 10.0% -> 15.0% and
          // cat-4 35.0% -> 40.0% as 12, for 6.7% fewer injected chars
          // (50,027 vs 53,760). 9 lifts cat-1 alone; 11/12 add accuracy none.
          limit: 10,
          idfModel: this._factIndex._idf ? { ...this._factIndex._idf, _rareThreshold: null } : undefined,
        });
        if (synthesis && synthesis.trim()) {
          parts.push("=== Synthesized Answer (merged from matched facts) ===\n" + synthesis.trim());
        }
      }
      delete this._injWarns.synthesis; // re-arm warn on recovery
    } catch (e) {
      this._warnOnce("synthesis", "synthesis failed — composite facts degraded", e);
    }
  }

  _pmpFactStage(query, limit) {
    let facts = [];
    try {
      if (this._factIndex && typeof this._factIndex.search === "function") {
        facts = this._factIndex.search(query, limit) || [];
      }
      delete this._injWarns.factIndex; // re-arm warn on recovery
    } catch (e) {
      this._warnOnce("factIndex", "factIndex search failed — structured facts degraded", e);
    }
    return facts;
  }

  async _pmpRecentStage(query, searchText, parts) {
    let recent = [];
    try {
      if (this._store && typeof this._store.getRecent === "function") {
        recent = await this._store.getRecent(7);
      }
      delete this._injWarns.getRecent; // re-arm warn on recovery
    } catch (e) {
      this._warnOnce("getRecent", "getRecent failed — recent-context injection degraded", e);
    }
    this._pushRecentContextParts(parts, searchText, recent);
    return recent;
  }

  _pushRecentContextParts(parts, searchText, recent) {
    if (!recent || recent.length === 0) return;
    const represented = new Set();
    const searchString = typeof searchText === "string" ? searchText : "";
    for (const match of searchString.matchAll(/Session:\s*([^\s|]+)/g)) represented.add(match[1]);
    const distinctRecent = recent.filter((r) => !represented.has(r.session_id || r.sessionId)).slice(0, 5);
    if (distinctRecent.length === 0) return;
    parts.push("=== Recent Context (" + distinctRecent.length + " additional sessions) ===");
    for (const r of distinctRecent) {
      const first = r.turns?.[0];
      if (first) parts.push("- [" + (r.date || "") + "] " + String(first.user || first.assistant || "").slice(0, 120));
    }
  }

  /**
   * resetMemory — wipe all corpus, facts, and vectors.
   * Called by IPC memory-session-handlers.js:85.
   */
  async resetMemory() {
    // [W1110-1712] This is the method the IPC "wipe-memory" handler actually
    // calls (memory-session-handlers.js). It used to do store.wipe() +
    // factIndex.clear() ONLY — skipping the summarizer cache and knowledge dirs
    // that wipe() clears, so the UI's "Memory wiped" toast left stale
    // .topic.json cards behind and summarize() kept short-circuiting on
    // cachedTurnCount (the exact bug wipe() was patched for on 2026-11-06).
    // Delegate so there is a single wipe implementation, and surface whether it
    // was complete. Return shape stays backward compatible ({ ok }).
    try {
      const r = await this.wipe();
      this._summarizedSessions = new Map();
      if (r && r.incomplete) {
        this._log?.warn?.(
          "resetMemory INCOMPLETE — " + (r.failures || []).length + " failure(s) opposite the wipe-memory contract",
        );
      } else {
        this._log?.info?.("Memory reset complete");
      }
      return {
        ok: true,
        removed: r && r.removed,
        incomplete: !!(r && r.incomplete),
        failures: (r && r.failures) || [],
      };
    } catch (e) {
      this._log?.warn?.("resetMemory error: " + e.message);
      return { ok: false, error: e.message };
    }
  }

  // ==================== LIFECYCLE ====================

  async flush() {
    if (this._store && typeof this._store.flush === "function") {
      return await this._store.flush();
    }
  }

  async close() {
    if (this._store && typeof this._store.close === "function") {
      return await this._store.close();
    }
  }

  // ==================== TOPIC MANAGEMENT ====================

  getActiveTopic() {
    return this.activeWorkingMemory?.currentTopic || null;
  }

  setActiveTopic(topic) {
    if (this.activeWorkingMemory) {
      this.activeWorkingMemory.currentTopic = topic;
    }
  }

  // ==================== SESSION BRIDGE ====================

  getSessionBridge() {
    return {
      getSessionTitle: (history) => {
        if (!history || history.length === 0) return "New Session";
        const first = history[0];
        if (first?.content) {
          return first.content.substring(0, 50) + (first.content.length > 50 ? "..." : "");
        }
        return "New Session";
      },
    };
  }
}

// [AME monster-clearance f318] working-memory methods + COMPAT ADAPTERS were
// extracted byte-verbatim to ./working-memory.js (see provenance header there).
require("./working-memory").install(DCIPureMemory);

module.exports = { DCIPureMemory };
