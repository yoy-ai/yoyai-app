// relay-prompt-methods.js
// System prompt building logic extracted from _processMessage.
// Builds personality, self-knowledge, memory context, USAP, and final system prompt.

const chatroomFs = require("./chatroom-fs");
const logger = require("../runtime/logger");
const fs = require("fs");

function applyPromptMethods(proto) {
  /**
   * Build the full system prompt from personality, self-knowledge, memory, and USAP components.
   * Returns { personality, aiName, fullSystemPrompt, liveConfig, _promptTokens }
   */
  proto._buildSystemPromptPipeline = async function (messageData, options = {}) {
    // [P2-16 2026-10-26] DEAD IMPORT FIX — relay-helpers.js has NEVER exported
    // getPath (single source of truth is runtime/paths.js). The destructure
    // yielded undefined, so both call sites below threw inside their own
    // try/catch: _activeModelHint stayed null on EVERY turn (personality prompt
    // lost its model hint) and the on-disk aiModels.activeModel refresh never
    // ran. Dead since the 2026-08-06 extraction (cf054e29b) — the catch blocks
    // made it invisible. Same failure class as P2-8.
    const { getPath } = require("../runtime/paths");
    const { buildSystemPrompt } = require("../runtime/sdk/context");
    const { getSelfKnowledge } = require("../self-knowledge");

    // === BUILD SYSTEM PROMPT VIA CONTEXT MANAGER ===
    const personality = this.config?.personality || {};
    const aiName = personality.aiName || "AI Agent";

    // --- Component 1: Personality prompt (PROTECTED - never compressed) ---
    let _activeModelHint = null;
    try {
      const _freshCfg = JSON.parse(chatroomFs.readFileSync(getPath("config", this.dataDir || "."), "utf8"));
      const _keys = _freshCfg?.apiKeys || [];
      const _routing = _freshCfg?.routing || {};
      const _pList = _routing.priorityList || [];
      if (_pList.length > 0) {
        const [, _idx] = (_pList[0] || "").split(":");
        const _k = _keys[parseInt(_idx, 10)];
        if (_k) _activeModelHint = { provider: _k.provider, model: _k.model };
      }
      if (!_activeModelHint && _keys[0]) {
        _activeModelHint = { provider: _keys[0].provider, model: _keys[0].model };
      }
    } catch (_) {
      /* intentional, non-fatal: model hint from fresh config is an optional enhancement; a null hint is handled by _buildUnifiedSystemPrompt (cf. [P2-16] above — this catch once hid a dead import) */
    }

    const personalityPrompt = this._buildUnifiedSystemPrompt(
      personality,
      _activeModelHint,
      messageData,
      this.config,
      null,
      options.topicContext || null,
    );

    // --- Component 2: Self-knowledge (LAZY LOADED) ---
    let selfKnowledge = "";
    try {
      const _msgText = (messageData?.text || "").toLowerCase();
      const _needsFullManual =
        /settings|config|preference|how do i|how to|setup|change.*name|change.*voice|enable|disable|api key|personality|security|memory|skills|integrat|where.*setting|what can you|your features|feature|capability|yoy.*setting/i.test(
          _msgText,
        );
      if (_needsFullManual) {
        selfKnowledge = getSelfKnowledge();
      } else {
        selfKnowledge =
          "YOY SELF-KNOWLEDGE (compact): You are YOY, a desktop AI Agent. Settings: ⚙️ → API (AI brains), Security (PC access), Personality (how you act), Memory (brain), AnyWhere (phone channels), Skills (tools), Integrations (apps). Safe Mode = all PC tools locked. Ask me about any setting.";
      }
    } catch (e) {
      logger.debug("[Chatroom] Self-knowledge load skipped:", e.message);
    }

    logger.debug("[Chatroom] Using Personality Config: name=" + aiName);

    // --- Component 3: Deep Memory Context ---
    // Pure DCI handles memory injection via getMemoryMessageForQuery() in agent.js
    // Legacy buildMemoryBundle() removed — was !isPureDCI gated, always dead code
    const memoryContext = "";

    let liveConfig = this.config || {};
    try {
      const configPath = getPath("config", this.dataDir || ".");
      if (chatroomFs.existsSync(configPath)) {
        const diskCfg = JSON.parse(chatroomFs.readFileSync(configPath, "utf8"));
        if (diskCfg?.aiModels?.activeModel && !liveConfig?.aiModels?.activeModel) {
          liveConfig = liveConfig || {};
          liveConfig.aiModels = liveConfig.aiModels || {};
          liveConfig.aiModels.activeModel = diskCfg.aiModels.activeModel;
        }
      }
    } catch (e) {
      /* intentional fallback: use cached config — the disk refresh is optional and cached values are always present */
    }

    // [V1 Cleanup] Wave C StateExtractor + Wave E domainKnowledgeStore removed
    // Both depended on V1 OperationalStateStore which is now a null stub in Pure DCI.

    // USAP Assembly
    let usapSection = "";
    try {
      if (this.tokenBudgetManager) {
        const budgetStatus = this.tokenBudgetManager.formatForUSAP();
        // [u5 B2 — m-64380a85] Wrap in a recognised dynamic heading so the
        // engine-side cache splitter (prompt-cache-split.js) always moves this
        // line into the per-turn tail. The used-token count changes every turn;
        // left unheaded it sat inside the byte-stable cached prefix and busted
        // the provider prompt cache for paid users past 70% of budget.
        if (budgetStatus) usapSection += "## TOKEN BUDGET STATUS\n" + budgetStatus;
      }
      // [P2-16 2026-10-26] _buildSelfAccessContext lives in relay-utils.js (see
      // relay.js:1780). Requiring it from relay-helpers.js made it undefined →
      // Self-Access Mode (Advanced → Developer) never injected its prompt, and
      // the TypeError was swallowed by the catch below.
      const { _buildSelfAccessContext } = require("./relay-utils");
      if (liveConfig?.advanced?.dev?.selfAccess) {
        usapSection += (usapSection ? "\n\n" : "") + _buildSelfAccessContext();
      }
      // [V1 Cleanup] lifeArchive removed — never created in Pure DCI
    } catch (e) {
      logger.debug("[Chatroom] USAP section build error:", e.message);
    }

    // Assemble final system prompt
    const parts = [personalityPrompt];
    if (selfKnowledge) parts.push(selfKnowledge);
    if (memoryContext) parts.push(memoryContext);
    if (usapSection) parts.push(usapSection);

    // Multi-angle verification: MOVED to agent.js _dnaInjection (Boss directive Aug 2026)
    // Previously injected here but this fullSystemPrompt was NEVER passed to agent.run()
    // making it dead code. Now injected directly in agent.js where it actually reaches the LLM.
    // Transparency notification still fires here (for UI status indicator):
    const _thinkDepth = messageData?.thinkDepth || 0;
    if (_thinkDepth > 0) {
      try {
        const _desc = getVerificationDescription(_thinkDepth);
        this._emitTransparency("verification_active", `Multi-angle verification: ${_desc}`);
      } catch (_e) {
        /* intentional, non-fatal: transparency notification is optional UI status and must never break prompt assembly */
      }
    }

    // [win-sync w1131a] per-turn task list (todo_write). LAST part on purpose: the cache splitter treats
    // everything after the earliest dynamic heading as the per-turn tail, so placing it here keeps that tail small.
    try {
      const _todo = this.toolExecutor?.getTodoPromptSection ? await this.toolExecutor.getTodoPromptSection() : "";
      if (_todo) parts.push(_todo);
    } catch (e) {
      logger.debug("[Chatroom] todo section build error:", e?.message || e);
    }

    const fullSystemPrompt = parts.join("\n\n");

    const _promptTokens = Math.ceil(fullSystemPrompt.length / 4);
    logger.debug(`[Context] 📊 System prompt: ~${_promptTokens}t | components: personality+self+memory+tools+security`);

    return {
      personality,
      aiName,
      fullSystemPrompt,
      liveConfig,
      _promptTokens,
    };
  };
}

// Multi-angle verification engine
const { buildVerificationPrompt, getVerificationDescription } = require("./multi-angle-verifier");

module.exports = { applyPromptMethods };
