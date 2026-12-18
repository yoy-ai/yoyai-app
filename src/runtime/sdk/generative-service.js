/**
 * YOY GenerativeService — Multi-Provider API (Local AI Removed)
 * ─────────────────────────────────────────────────────────────────────────────
 * Uses internal-provider-router to pick cheapest available LLM API.
 * All local AI (Qwen ONNX, EmbeddingGemma ONNX) has been removed for reliability.
 *
 * Consumers call methods like generateText(), summarise(), extractLesson(), etc.
 * Each method returns null on any error → consumers fall back to regex/keyword.
 *
 * Methods:
 *   - generate(prompt, input, opts) → entity-relation extraction
 *   - generateText(prompt, input, opts) → general text generation
 *   - summarise(text, opts) → text summarization
 *   - summariseToolOutput(type, content, opts) → tool output summarization
 *   - generateSessionTitle(history) → session title
 *   - extractLesson(taskSummary, taskResult) → lesson extraction
 *   - scoreImportance(content) → 1-10 importance score
 *
 * Provider priority (cheapest first):
 *   Z.AI GLM-4-Flash (FREE) → Groq → Mistral → DeepSeek → Qwen → OpenAI
 */

const https = require("https");
const http = require("http");
const { URL } = require("url");
const logger = require("../logger.js");

// [LaneB 2026-11-09 batch 15] Silent-catch visibility (AME audit). Init-time
// fail-open paths were fully silent: service quietly degraded to regex-only
// or cheapest-fallback with zero signal. Counters + warn-once below.
// Fail-open semantics UNCHANGED — this only adds visibility.
const laneBInitIssues = { primaryConfigFailed: 0, economySelectFailed: 0, endpointResolveFailed: 0 };
const laneBInitWarned = { primaryConfigFailed: false, economySelectFailed: false, endpointResolveFailed: false };

/**
 * Stable per-instance identifier for DeepSeek KVCache isolation.
 *
 * DeepSeek's own docs state that user_id isolates KVCache per user on your side. A fleet sharing
 * one account therefore benefits twice: each instance's prefixes stay in its own cache namespace
 * (so a chatty agent cannot evict a quiet one's cache) and cache hit rate reflects that instance's
 * own traffic instead of the whole fleet's mixing.
 *
 * Derived from the build config filename (yoy-fay1.config.json -> yoy-fay1), falling back to the
 * data directory name. Sanitised to ASCII letters/digits/_/- per the documented recommendation,
 * 64 chars max, and deliberately contains no personal information.
 */
function instanceUserId() {
  let raw = process.env.YOY_BUILD_CONFIG || "";
  const m = /([a-z0-9][a-z0-9._-]*)\.config\.json$/i.exec(raw);
  if (m) {
    raw = m[1];
  } else if (process.env.YOY_AGENT_DATA_DIR) {
    raw = require("path").basename(String(process.env.YOY_AGENT_DATA_DIR));
  } else {
    raw = "yoy-default";
  }
  const safe = String(raw)
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64);
  return safe || "yoy-default";
}

// [Debt beat 2026-11-18 — CC53->0 fold] Single owner of the counter+warn-once
// visibility pattern that init()'s three fail-open catches used to carry as
// three hand-copied 9-line blocks. LaneB batch-15 semantics verbatim:
// count every failure, warn exactly once, keep failing open.
function laneBInitWarnOnce(issueKey, err, message) {
  laneBInitIssues[issueKey] += 1;
  if (!laneBInitWarned[issueKey]) {
    laneBInitWarned[issueKey] = true;
    logger.warn(message + ": " + (err && err.message ? err.message : String(err)));
  }
}

// Phase 1 owner — read the primary chat key's config.json (null outside
// electron or unreadable). Body relocated verbatim from init(); fail-open
// UNCHANGED.
function readPrimaryConfig() {
  var primaryConfig = null;
  try {
    var yoyConfig = require("electron").app
      ? require("path").join(require("electron").app.getPath("userData"), "config.json")
      : null;
    if (yoyConfig && require("fs").existsSync(yoyConfig)) {
      primaryConfig = JSON.parse(require("fs").readFileSync(yoyConfig, "utf8"));
    }
  } catch (_) {
    /* not in electron yet — fail-open: economy-model selection skipped */
    laneBInitWarnOnce("primaryConfigFailed", _, "[GenService] Primary config unreadable — cheapest-fallback applies");
  }
  return primaryConfig;
}

// Phase 2 owner — economy model from the primary provider (Boss Directive
// Aug 2026: SAME provider as primary chat key, ECONOMY model for internal
// tasks). Body relocated verbatim from init() with early-return guards at
// the seams; returns null to fall through to cheapest.
function selectEconomyFromPrimary(primaryConfig) {
  if (!(primaryConfig?.apiKeys && primaryConfig.apiKeys.length > 0)) return null;
  var primaryEntry = primaryConfig.apiKeys[0];
  if (!(primaryEntry?.key && primaryEntry.provider)) return null;
  try {
    var providersMod = require("./providers");
    var selected = providersMod.selectInternalModel(primaryConfig);
    if (!selected?.model) return null;
    // Use the economy model from the primary provider
    const llm = {
      providerId: primaryEntry.provider,
      apiKey: primaryEntry.key,
      endpoint: primaryEntry.endpoint || null,
      model: selected.modelName,
      displayName: selected.label || primaryEntry.provider,
      chatPath: "/chat/completions",
    };
    logger.debug("[GenService] Using economy model from primary provider: " + llm.model);
    return llm;
  } catch (_) {
    /* fall through to cheapest — fail-open: economy select threw */
    laneBInitWarnOnce("economySelectFailed", _, "[GenService] Economy-model selection failed — cheapest-fallback applies");
    return null;
  }
}

// Phase 3 owner — 2026-10-15 RUNTIM-11 fix: primary-provider economy path may
// carry no endpoint (custom config entries often omit it) → _baseUrl null →
// _chatCompletion TypeError on .replace(). Resolve from the router's provider
// map before accepting. Mutates llm.endpoint in place; fail-open UNCHANGED.
function resolveEndpointFromRouter(providerRouter, llm) {
  if (!(llm && !llm.endpoint && llm.providerId)) return;
  try {
    const provMap = providerRouter.LLM_PROVIDERS || {};
    const def = provMap[llm.providerId];
    if (def && def.baseUrl) llm.endpoint = def.baseUrl;
  } catch (_) {
    /* hard guard below rejects null baseUrl — fail-open by design */
    laneBInitWarnOnce("endpointResolveFailed", _, "[GenService] Provider endpoint resolve failed — hard guard (null baseUrl) rejects below");
  }
}

class GenerativeService {
  constructor() {
    this.isReady = false;
    this._provider = null;
    this._cooldownId = null;
    this._apiKey = null;
    this._baseUrl = null;
    this._model = null;
    this._chatPath = "/chat/completions";
  }

  /**
   * Initialize from internal-provider-router.
   * Called after scanKeys() has been run by main.js.
   */
  init(providerRouter) {
    if (!providerRouter) {
      try {
        providerRouter = require("../../memory/internal-provider-router");
      } catch (_) {
        this.isReady = false;
        return false;
      }
    }

    // ── Boss Directive (Aug 2026): SAME provider as primary chat key, but
    //    with an ECONOMY model from that provider for internal tasks. Only
    //    fall back to cheapest overall if primary provider is unavailable.
    const primaryConfig = readPrimaryConfig();
    var llm = selectEconomyFromPrimary(primaryConfig);

    // Fallback: use cheapest available LLM (original behavior)
    if (!llm) {
      llm = providerRouter.getCheapestLLM ? providerRouter.getCheapestLLM() : providerRouter;
    }

    resolveEndpointFromRouter(providerRouter, llm);

    if (!llm?.apiKey) {
      this.isReady = false;
      logger.debug("[GenService] No LLM provider available — regex fallback only");
      return false;
    }

    this._provider = llm.providerId || "unknown";
    this._cooldownId = llm.cooldownId || null; // [P3-76] per-key cooldown
    this._apiKey = llm.apiKey;
    this._baseUrl = llm.endpoint || llm.baseUrl;
    this._model = llm.model;
    this._chatPath = llm.chatPath || "/chat/completions";
    this.isReady = true;

    logger.debug("[GenService] Ready: " + (llm.displayName || this._provider) + " / " + this._model);
    return true;
  }

  _needsNewFormat() {
    return /gpt-5|o1|o3|o4/i.test(this._model || "");
  }

  // ── Core API Call ────────────────────────────────────────────────────────

  async _chatCompletion(systemPrompt, userContent, opts = {}) {
    // Bounded failover (Boss directive 2026-10-19): when a provider returns a
    // HARD failure (bad key / no credit / quota), rotate to the user's next
    // saved provider and retry. Transient failures never rotate. Healthy path
    // is a single attempt — identical behaviour to before.
    const MAX_ATTEMPTS = 3;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const r = await this._chatCompletionOnce(systemPrompt, userContent, opts);
      if (!r) return null; // not ready — nothing to report
      if (r.ok) {
        this._reportLLMSuccess();
        return r.content;
      }
      if (!r.hardFailure) return null; // transient — do not rotate
      if (!this._rotateLLMAfterFailure(r.errText)) return null;
      logger.debug(`[GenService] Retrying internal LLM after failover (attempt ${attempt + 2}/${MAX_ATTEMPTS})`);
    }
    return null;
  }

  /** Report a healthy call so any prior cooldown is cleared. */
  _reportLLMSuccess() {
    try {
      const router = require("../../memory/internal-provider-router");
      if (typeof router.reportLLMSuccess === "function") router.reportLLMSuccess(this._cooldownId || this._provider);
    } catch (e) {
      logger.debug(`[GenService] LLM success report failed: ${e && e.message}`);
    }
  }

  /**
   * Ask the router for the next usable provider and adopt it.
   * @returns {boolean} true if a DIFFERENT provider was adopted
   */
  _rotateLLMAfterFailure(errText) {
    try {
      const router = require("../../memory/internal-provider-router");
      if (typeof router.reportLLMFailure !== "function") return false;
      const next = router.reportLLMFailure(this._cooldownId || this._provider, errText);
      if (!next || !next.apiKey) return false;
      if (next.providerId === this._provider && next.model === this._model) return false;
      this._provider = next.providerId || this._provider;
      this._cooldownId = next.cooldownId || null;
      this._apiKey = next.apiKey;
      this._baseUrl = next.endpoint || next.baseUrl || this._baseUrl;
      this._model = next.model || this._model;
      this._chatPath = next.chatPath || "/chat/completions";
      logger.info(`[GenService] LLM failover → ${this._provider} / ${this._model}`);
      return true;
    } catch (e) {
      logger.debug(`[GenService] LLM failover unavailable: ${e && e.message}`);
      return false;
    }
  }

  /**
   * [C773] Public read-only model id — lets usage attribution record the REAL
   * model that served an internal call instead of a placeholder like
   * "summarizer" (which the pricing registry cannot resolve, so the $ report
   * silently dropped the cost).
   */
  get model() {
    return this._model;
  }

  async _chatCompletionOnce(systemPrompt, userContent, { maxTokens = 300, temperature = 0.3, jsonMode = false } = {}) {
    if (!this.isReady || !this._apiKey || !this._baseUrl) return null;

    const baseUrl = this._baseUrl.replace(/\/$/, "");
    const fullUrl = baseUrl + this._chatPath;
    const parsed = new URL(fullUrl);

    const body = {
      model: this._model,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: typeof userContent === "string" ? userContent : JSON.stringify(userContent) },
      ],
      max_completion_tokens: this._needsNewFormat() ? maxTokens : undefined,
      max_tokens: this._needsNewFormat() ? undefined : maxTokens,
      temperature,
    };
    // [2026-11-16] DeepSeek isolates KVCache per user_id (official Rate Limit & Isolation doc).
    // One instance per dataRoot therefore gets its own cache namespace, so a fleet of agents
    // sharing a single account does not evict each other's prefixes — which is both a speed and
    // a cost property. Deliberately NOT sent to other providers: user_id is a DeepSeek field and
    // an OpenAI-compatible endpoint that does not know it may reject the body.
    if (this._provider === "deepseek") {
      const uid = instanceUserId();
      if (uid) body.user_id = uid;
    }
    if (jsonMode) {
      body.response_format = { type: "json_object" };
    }

    const bodyStr = JSON.stringify(body);
    const headers = {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(bodyStr),
    };
    headers.Authorization = `Bearer ${this._apiKey}`; // All providers use OpenAI-compatible Bearer auth

    return new Promise((resolve) => {
      const transport = parsed.protocol === "https:" ? https : http;
      const req = transport.request(
        {
          hostname: parsed.hostname,
          port: parsed.port || (parsed.protocol === "https:" ? 443 : 80),
          path: parsed.pathname + parsed.search,
          method: "POST",
          headers,
        },
        (res) => {
          let data = "";
          res.on("data", (chunk) => (data += chunk));
          res.on("end", () => {
            if (res.statusCode >= 200 && res.statusCode < 300) {
              try {
                const parsed = JSON.parse(data);
                const content = parsed.choices?.[0]?.message?.content;
                resolve({ ok: true, content: content || null });
              } catch {
                // 2xx but unparseable — treat as transient, never rotate on it
                resolve({ ok: false, hardFailure: false });
              }
            } else {
              const snippet = (data || "").substring(0, 200);
              logger.debug(`[GenService] API ${res.statusCode}: ${snippet}`);
              // Auth / billing / quota / plan errors are worth rotating away
              // from; 5xx and 408 are provider-wide blips, so retry the same one.
              const hard =
                [401, 402, 403, 429].includes(res.statusCode) ||
                /quota|insufficient|balance|credit|exhaust|invalid[_ -]?api[_ -]?key|unauthor|expired|no resource package/i.test(
                  snippet,
                );
              resolve({ ok: false, hardFailure: hard, errText: `HTTP ${res.statusCode}: ${snippet}` });
            }
          });
        },
      );

      req.on("error", (err) => {
        logger.debug(`[GenService] Request error: ${err.message}`);
        resolve({ ok: false, hardFailure: false });
      });

      req.setTimeout(15000, () => {
        req.destroy();
        resolve({ ok: false, hardFailure: false });
      });

      req.write(bodyStr);
      req.end();
    });
  }

  // ── Public Methods ──────────────────────────────────────────────────────

  /**
   * Entity-relation extraction for fact-to-graph-bridge.
   */
  async generate(prompt, input, opts = {}) {
    return this._chatCompletion(prompt, input, {
      maxTokens: opts.maxTokens || 400,
      temperature: 0.2,
      jsonMode: true,
    });
  }

  /**
   * General text generation for graduated-summarizer.
   */
  async generateText(prompt, input, opts = {}) {
    return this._chatCompletion(prompt, input, {
      maxTokens: opts.maxTokens || 300,
      temperature: 0.3,
    });
  }

  /**
   * Text summarization for session-bridge and transition-journal.
   */
  async summarise(text, opts = {}) {
    const systemPrompt =
      "You are a concise summarizer. Summarize the following text into key points. " +
      "Keep it under " +
      (opts.maxWords || 50) +
      " words. Be factual.";
    return this._chatCompletion(systemPrompt, text, {
      maxTokens: opts.maxTokens || 200,
      temperature: 0.2,
    });
  }

  /**
   * Tool output summarization for tool-executor.
   */
  async summariseToolOutput(toolType, output, opts = {}) {
    const systemPrompt =
      `Summarize the following ${toolType} tool output into a brief, useful summary. ` +
      "Focus on key results and actionable information. Max 2 sentences.";
    return this._chatCompletion(systemPrompt, output, {
      maxTokens: opts.maxTokens || 150,
      temperature: 0.2,
    });
  }

  /**
   * Session title generation for session-bridge.
   */
  async generateSessionTitle(history) {
    if (!history || history.length === 0) return null;
    const recent = history.slice(-6).map((h) => (h.role || "user") + ": " + (h.content || "").substring(0, 200));
    const systemPrompt =
      "Generate a concise session title (max 6 words) that captures the main topic of this conversation. " +
      "Write the title in the SAME language the conversation is mainly conducted in — NEVER translate it to English. " +
      "Return ONLY the title text, no quotes or explanations.";
    return this._chatCompletion(systemPrompt, recent.join("\n"), {
      maxTokens: 30,
      temperature: 0.5,
    });
  }

  /**
   * Lesson extraction for LessonExtractor.
   */
  async extractLesson(taskSummary, taskResult) {
    const systemPrompt =
      "Extract a concise lesson learned from this task. " +
      "If no meaningful lesson exists, return 'none'. " +
      "Max 2 sentences. Be specific about what was learned. " +
      "Write the lesson in the SAME language as the task summary — NEVER translate it.";
    // [2026-09-13] taskResult now carries toolResults digests (Evidence[tool]) —
    // JSON.stringify passes them through automatically. Bumped maxTokens so the
    // lesson can cite decisive evidence when it matters.
    const input = `Task: ${taskSummary}\nResult: ${JSON.stringify(taskResult)}`;
    return this._chatCompletion(systemPrompt, input, {
      maxTokens: 150,
      temperature: 0.2,
    });
  }

  /**
   * Importance scoring for importance-scorer.
   * Returns integer 1-10.
   */
  async scoreImportance(content) {
    const systemPrompt =
      "Score the importance of this message on a scale of 1-10. " +
      "10 = critical decision/blocker/deadline. 1 = trivial small talk. " +
      "Return ONLY the number, no explanation.";
    const result = await this._chatCompletion(systemPrompt, content, {
      maxTokens: 5,
      temperature: 0.1,
    });
    if (result) {
      const score = parseInt(result.trim(), 10);
      if (!isNaN(score) && score >= 1 && score <= 10) return score;
    }
    return null;
  }

  dispose() {
    this.isReady = false;
    this._provider = null;
    this._cooldownId = null;
    this._apiKey = null;
  }
}

const generativeService = new GenerativeService();
// [LaneB batch 15] test seam — read-only snapshot of init visibility counters.
generativeService.__getLaneBInitIssuesForTest = function () {
  return { counters: { ...laneBInitIssues }, warned: { ...laneBInitWarned } };
};
module.exports = generativeService;
module.exports.instanceUserId = instanceUserId;
