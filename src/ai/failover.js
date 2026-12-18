/**
 * YOY Universal Failover Engine v1.1
 *
 * Provider-agnostic failover across ALL saved API keys.
 * Features:
 * - Priority-based ordering (user configurable)
 * - Health tracking with auto-demotion
 * - Cost tracking per provider
 * - Transparent provider switching
 * - One-click "Test All Keys" support
 * - v1.1: Error classification ladder (OpenHuman-inspired)
 *   - Non-retryable quota/billing → long cooldown, skip key immediately
 *   - Rate-limited (429 + Retry-After) → wait, retry SAME key once
 *   - Unknown → legacy behaviour (next key) — zero-regression default
 */

const fs = require("fs");
const path = require("path");
const logger = require("../runtime/logger.js");
const { writeJsonAtomicSync } = require("../runtime/util/atomic-write.js");
const { getPath } = require("../runtime/paths.js");

// ============================================
// ERROR CLASSIFICATION (v1.1)
// ============================================

/**
 * Classify a provider error into a failure class.
 * Semantics adopted from OpenHuman error_classify.rs:
 *   - Product/account-state failures are terminal even when an upstream proxy
 *     wrapped them in a nominally retryable status (e.g. a 500 carrying
 *     MONTHLY_REQUEST_COUNT). These rules intentionally stay host-side.
 *   - 429 + Retry-After is worth waiting for on the SAME key.
 *   - Anything unrecognised keeps legacy behaviour (try next key).
 */
const ERROR_CLASS = {
  NON_RETRYABLE_QUOTA: "non_retryable_quota", // dead key / billing — skip for a long cooldown
  RATE_LIMITED: "rate_limited", // 429 — wait Retry-After, retry same key
  MODEL_NOT_FOUND: "model_not_found", // 1311 etc - model invalid for this key; skip key, short cooldown
  // R03-F001 (2026-10-11): a bare 401/403 (status only, generic "Unauthorized"
  // body) used to fall through to UNKNOWN => no cooldown => the dead key was
  // re-tried on EVERY turn. Auth failure is deterministic until a human fixes
  // the key, so it gets its own class + long cooldown like terminal quota.
  AUTH_FAILED: "auth_failed", // 401/403 — bad/revoked key; park the key, try next
  UNKNOWN: "unknown", // legacy behaviour: next key
};

const QUOTA_TERMINAL_PATTERNS = [
  /insufficient_quota/i,
  /quota\s+exhausted/i,
  /MONTHLY_REQUEST_COUNT/i,
  /billing\s+hard\s+limit/i,
  /exceeded\s+your\s+current\s+quota/i,
  /please\s+add\s+a\s+payment\s+method/i,
  /your\s+credit\s+balance/i,
  /insufficient\s+balance/i, // Z.AI/GLM wording (code 1113 / 1301)
  /"code"\s*:\s*"?1113"?/i, // Z.AI: insufficient balance
  /"code"\s*:\s*"?1301"?/i, // GLM: arrears / balance exhausted
  /"code"\s*:\s*"?1310"?/i, // GLM: insufficient balance quota
  /account\s+suspended/i,
  // [U3 matrix 2026-11-08] 402 Payment Required + "Insufficient credits" is the
  // account-drained shape from OpenRouter (and DeepSeek 402 insufficient_balance).
  // Was classified UNKNOWN: no park, no family skip — the cascade burned every
  // sibling key of the drained account before reaching the next provider.
  /insufficient\s+credits/i,
  // DashScope/StepFun wording for a drained account (欠費). "Arrearage" is
  // deterministic account state — never succeeds by retrying.
  /\barrearage\b/i,
  // [P0 2026-10-28] Plan-cap wording was falling through to RATE_LIMITED because
  // it arrives with status 429. RATE_LIMITED = "wait and retry the SAME key", so
  // the SDK re-sent 4 times with exponential backoff (~15 s) per cascade attempt,
  // then the next attempt hit the next capped sibling key and did it again.
  // Fleet measurement (Brian, 21:05): send -> reply 63.7 s while the model call
  // itself was 2.2 s; David 37 s / 5.6 s. The cap is a plan-state fact with a
  // published reset time — it can never succeed by retrying, so it belongs with
  // the terminal quota class (0 in-SDK retries + provider parked).
  // ── SECURITY NOTE (T2-BC 2026-11-16, Grace debt beat) ───────────────
  // security/detect-unsafe-regex findings below are safe-by-construction:
  // every quantifier spans a disjoint or fixed character class (\d+, \s*,
  // short word alternations) applied to attacker-supplied error-message TEXT
  // only — no user-controlled regex SOURCE reaches RegExp() here, and no two
  // adjacent quantifiers accept the same character, so catastrophic
  // backtracking is impossible. Sole consumer classifyError() feeds
  // message = error.message || String(error) — a bounded runtime string.
  // eslint-disable-next-line security/detect-unsafe-regex -- bounded-by-construction (see SECURITY NOTE above)
  /\d+[\s-]*day\s+(?:usage\s+)?limit/i, // "7-day usage limit", "30 day limit"
  // eslint-disable-next-line security/detect-unsafe-regex -- bounded-by-construction (see SECURITY NOTE above)
  /weekly\s+(?:usage\s+)?limit/i,
  // eslint-disable-next-line security/detect-unsafe-regex -- bounded-by-construction (see SECURITY NOTE above)
  /monthly\s+(?:usage\s+)?limit/i,
  /usage\s+limit\s+(?:reached|exceeded|exhausted|hit)/i,
  // [2026-10-28 window-verified port] Chinese-plan exhaustion phrasings seen on
  // Z.AI/GLM coding plans ("no resource package", "please recharge") — terminal
  // quota class: every sibling key of that plan is dead, skip the provider.
  /no\s+resource\s+package/i,
  /please\s+recharge/i,
  /you\s+have\s+reached\s+the\s+\d/i,
  // eslint-disable-next-line security/detect-unsafe-regex -- bounded-by-construction (see SECURITY NOTE above)
  /quota\s+(?:will\s+)?resets?\s+(?:at|on|in)\b/i,
  /api\s+key\s+has\s+been\s+revoked/i,
  /invalid\s+api\s+key/i,
];
// R03-F001: auth-shaped bodies that arrive WITHOUT a usable status code.
// Deliberately narrow — only phrases that mean "this credential is not valid",
// never transient wording (that stays RATE_LIMITED/UNKNOWN).
const AUTH_FAILED_PATTERNS = [
  /unauthorized/i,
  /unauthenticated/i,
  /authentication\s+(failed|error|required)/i,
  /invalid[_-]?api[_-]?key/i,
  /incorrect\s+api\s+key/i,
  // eslint-disable-next-line security/detect-unsafe-regex -- bounded-by-construction (see SECURITY NOTE above)
  /api\s*key\s*(is\s*)?(not\s*valid|invalid)/i,
  /invalid\s+(bearer|access)\s+token/i,
  /permission\s+denied/i,
  /"code"\s*:\s*"?401"?/i,
  /"code"\s*:\s*"?40101"?/i, // Z.AI/GLM: auth failed
];
const AUTH_STATUS_CODES = [401, 403];

// R03-F002: deterministic context/token-ceiling failures. Covers the canonical
// underscore codes, the "maximum context length is N tokens" notice, and the
// older space-separated prose. Kept as NON_RETRYABLE_QUOTA by contract
// (tier1-verify locks this) — the fix is coverage, not a new class.
const CONTEXT_LIMIT_PATTERNS = [
  /context[\s_-]*(?:length|window|size)?[\s_-]*(?:exceed|overflow|too\s*(?:large|long))/i,
  /max(?:imum)?[\s_-]*context[\s_-]*(?:length|window|size|tokens?)/i,
  /string[\s_-]*above[\s_-]*max[\s_-]*length/i,
  /(?:max|maximum)[\s_-]*tokens?[\s_-]*(?:exceed|too\s*(?:large|long)|limit[\s_-]*exceed)/i,
  /token[\s_-]*limit[\s_-]*(?:exceed|reached)/i,
];

const RATE_LIMIT_PATTERNS = [
  /\b429\b/,
  /rate\s*limit/i,
  /too\s+many\s+requests/i,
  /resource\s+exhausted/i, // Google-style
];

/**
 * Structured terminal-quota codes — the provider ships these in a JSON BODY, and
 * the transport routinely discards the body text (a real GLM 429 arrives with the
 * message "429 status code (no body)" while `{"error":{"code":1310}}` sits one
 * level down on the error object). QUOTA_TERMINAL_PATTERNS only ever sees a
 * MESSAGE, so a drained account used to fall through to RATE_LIMITED —
 * "wait, then retry the SAME key" — which is the one thing a dead account can
 * never pass. Every sibling key then paid the same wait before the turn died.
 * Single owner for "read the code out of the body", covering the shapes that
 * actually show up: SDK errors (`.body` string or object), axios-style
 * (`.response.data`), and pre-unwrapped envelopes (`.data` / `.error`).
 */
const TERMINAL_QUOTA_CODES = new Set([1113, 1301, 1310]);

/** Body may arrive already parsed (object) or as the raw JSON string an SDK kept. */
function _parseMaybeJson(candidate) {
  if (typeof candidate !== "string") return candidate;
  try {
    return JSON.parse(candidate);
  } catch (_notJson) {
    // A non-JSON body carries no structured code — the caller skips it.
    return null;
  }
}

function _structuredErrorCode(error) {
  if (!error || typeof error !== "object") return null;
  const candidates = [
    error.body,
    error.data,
    error.response && error.response.data,
    error.response && error.response.body,
    error.error,
  ];
  for (let candidate of candidates) {
    if (!candidate) continue;
    candidate = _parseMaybeJson(candidate);
    if (!candidate || typeof candidate !== "object") continue;
    const inner = candidate.error && typeof candidate.error === "object" ? candidate.error : candidate;
    const raw = inner.code !== undefined ? inner.code : inner.error_code;
    if (raw === undefined || raw === null || raw === "") continue;
    const code = Number(raw);
    if (!Number.isNaN(code)) return code;
  }
  return null;
}

/**
 * @param {Error|{message:string,status?:number,code?:string|number,headers?:object}} error
 * @returns {string} one of ERROR_CLASS
 */
/**
 * [2026-11-24 P0] Providers deliver the machine-readable error CODE in the
 * response BODY (`{"error":{"code":"1310"}}`) while `error.message` carries only
 * generic prose ("Request failed with status code 429"). classifyError() used to
 * test `error.message` alone, so every body-borne code (1310 drained balance,
 * 1113, 1301, 40101 auth) was invisible: the 429 fell through to RATE_LIMITED,
 * whose contract is "wait, then retry the SAME key", so the cascade slept up to
 * MAX_SAME_KEY_WAIT_MS on a key that could never succeed and re-sent it — then
 * died on the 95s G6 backstop instead of failing over to a healthy provider.
 * This is the single owner that flattens a body into the classifier haystack.
 * Bounded to 8 KB so a pathological body cannot become a regex-scan cost; the
 * patterns remain bounded-by-construction (see SECURITY NOTE at
 * QUOTA_TERMINAL_PATTERNS).
 */
function classificationText(error) {
  const parts = [];
  if (error && error.message != null) parts.push(String(error.message));
  if (!error || typeof error !== "object") {
    if (error != null) parts.push(String(error));
    return parts.filter(Boolean).join(" | ").slice(0, 8192);
  }
  const bodies = [
    error.response && error.response.data,
    error.data,
    error.body,
    error.error, // OpenAI-style {error:{code}} attached to the thrown object
    error.responseText,
  ];
  for (const body of bodies) {
    if (body == null) continue;
    try {
      parts.push(typeof body === "string" ? body : JSON.stringify(body));
    } catch (e) {
      // Circular/unserialisable body: the message alone must still classify.
      logger.debug(`[Failover] unstringifiable error body ignored: ${e && e.message ? e.message : e}`);
    }
  }
  return parts.filter(Boolean).join(" | ").slice(0, 8192);
}

/**
 * [GapClose P0a G2 2026-12-01] BUDGET_STOPS ≠ ACCOUNT_STOPS (OpenMausBot
 * turn-stop semantics). Context-limit blowouts share the NON_RETRYABLE_QUOTA
 * class with account deaths (tier1 contract — the same payload fails on any
 * key), but they are payload-size evidence, never key-health evidence. This
 * seam lets the parking consumers tell them apart WITHOUT splitting the class.
 */
function isContextLimitError(error) {
  if (!error) return false;
  const message = classificationText(error);
  return CONTEXT_LIMIT_PATTERNS.some((rx) => rx.test(message));
}

function classifyError(error) {
  if (!error) return ERROR_CLASS.UNKNOWN;
  const message = classificationText(error);
  const status = error.status || error.statusCode || error.response?.status || null;

  // 1) Terminal quota / account-state failures — even if wrapped in 5xx.
  //    Checking the body message is deliberate: proxies love to re-wrap
  //    quota deaths as generic 500s.
  if (QUOTA_TERMINAL_PATTERNS.some((rx) => rx.test(message))) {
    return ERROR_CLASS.NON_RETRYABLE_QUOTA;
  }
  // The same terminal verdict when the code only exists in the BODY. Checked
  // BEFORE the 429 branch on purpose: a drained account answers 429, and classing
  // it RATE_LIMITED makes the cascade wait and retry a key that cannot recover.
  const bodyCode = _structuredErrorCode(error);
  if (bodyCode !== null && TERMINAL_QUOTA_CODES.has(bodyCode)) {
    return ERROR_CLASS.NON_RETRYABLE_QUOTA;
  }
  // Context-window blowouts are deterministic for this request — retrying
  // any key with the same payload will fail identically. Bail early.
  // R03-F002 (2026-10-11): the old regex only matched space-separated prose
  // ("context length exceeded"). The canonical codes that providers actually
  // emit use underscores ("context_length_exceeded", "string_above_max_length",
  // "max_tokens_exceeded") and the "maximum context length is N tokens" form —
  // all of which fell through to UNKNOWN, so the whole key ring got burned on a
  // request that can never succeed.
  if (CONTEXT_LIMIT_PATTERNS.some((rx) => rx.test(message))) {
    return ERROR_CLASS.NON_RETRYABLE_QUOTA;
  }

  // 2) Rate limiting — worth waiting on the same key.
  const is429 = status === 429 || RATE_LIMIT_PATTERNS.some((rx) => rx.test(message));
  if (is429) {
    return ERROR_CLASS.RATE_LIMITED;
  }

  // 2.5) Model-not-found: requested model invalid/unavailable for this key
  // (Z.AI/GLM 1311, OpenAI model_not_found, Anthropic not_found_error).
  // Retrying the SAME key+model is pointless; failover must try the next key
  // (which may carry a different model).
  if (
    /"code"\s*:\s*"?1311"?/i.test(message) ||
    /model\s*_?not\s*_?found/i.test(message) ||
    /does\s+not\s+exist\s+or\s+you\s+do\s+not\s+have\s+access/i.test(message) ||
    /not_found_error/i.test(message) ||
    (/\bmodel\b/i.test(message) && /invalid|unknown|unsupported/i.test(message))
  ) {
    return ERROR_CLASS.MODEL_NOT_FOUND;
  }

  // 2.7) Auth failure — deterministic until a human fixes the key.
  //      Runs LATE on purpose: quota/billing and 429 keep their existing
  //      precedence, so no previously-classified error changes class.
  if (AUTH_STATUS_CODES.includes(status) || AUTH_FAILED_PATTERNS.some((rx) => rx.test(message))) {
    return ERROR_CLASS.AUTH_FAILED;
  }

  // 3) Unrecognised → legacy behaviour.
  return ERROR_CLASS.UNKNOWN;
}

/**
 * Parse Retry-After from an error (header value, seconds or HTTP-date,
 * or provider message hints like "retry in 1.2s").
 * @returns {number|null} milliseconds, or null if absent
 */
function parseRetryAfterMs(error) {
  if (!error) return null;
  const headers = error.headers || error.response?.headers || null;
  if (headers) {
    const raw =
      (typeof headers.get === "function" && headers.get("retry-after")) ||
      headers["retry-after"] ||
      headers["Retry-After"] ||
      null;
    if (raw != null) {
      const asInt = parseInt(raw, 10);
      if (!Number.isNaN(asInt)) return Math.max(0, asInt * 1000);
      const asDate = Date.parse(raw);
      if (!Number.isNaN(asDate)) return Math.max(0, asDate - Date.now());
    }
  }
  // Message hints: "retry in 1.2s" / "retry after 30 seconds" / "try again in 500ms"
  const m = /(?:retry|try\s+again)[^0-9]{0,12}([\d.]+)\s*(ms|s|sec|seconds?)/i.exec(error.message || "");
  if (m) {
    const val = parseFloat(m[1]);
    const unitMs = /^ms$/i.test(m[2]) ? 1 : 1000;
    return Math.max(0, val * unitMs);
  }
  return null;
}

/** Cap same-key waits so one bad Retry-After can't stall a whole turn. */
const MAX_SAME_KEY_WAIT_MS = 30_000;
// Coding Plan coverage clamp — SOLE OWNER since 2026-11-14 (relay-pm-dispatch.js
// requires it from here; its inline copy is deleted). The zai-coding endpoint
// rejects models it does not serve (HTTP 1311, 2026-09-23 outage) — clamp first.
const CODING_PLAN_MODELS = new Set(["glm-5.3-flash", "glm-5.3", "glm-5.2", "glm-5.1", "glm-5"]);

/** Single owner for "park this key, warn once, move on" — the three classes differ
 *  only by cooldown/wording/flag; copying that branch is what broke bare-401 (R03). */
const PARK_RULES = {
  [ERROR_CLASS.MODEL_NOT_FOUND]: {
    cooldownMs: 5 * 60 * 1000, // key fine, model wrong
    prefix: "MODEL_NOT_FOUND",
    label: "- cooldown 5min",
    flag: "modelNotFound",
  },
  [ERROR_CLASS.NON_RETRYABLE_QUOTA]: {
    cooldownMs: 30 * 60 * 1000, // no point retrying a drained account
    prefix: "⛔",
    label: "terminal quota/billing failure — cooldown 30min",
    flag: "terminal",
  },
  [ERROR_CLASS.AUTH_FAILED]: {
    cooldownMs: 30 * 60 * 1000, // same parking as terminal quota
    prefix: "🔐",
    label: "authentication failed — cooldown 30min",
    flag: "authFailed",
  },
};

class UniversalFailover {
  constructor(options = {}) {
    this.dataDir = options.dataDir || "";
    this.healthMap = {}; // providerId -> health records[]
    this.costMap = {}; // providerId -> { totalTokensIn, totalTokensOut, totalCost }
    this.failoverLog = []; // recent failover events
    this.listeners = new Map(); // event listeners
    this.quotaCooldowns = new Map(); // providerId -> until-timestamp (ms)

    // Load persisted state
    this._loadState();
  }

  // ============================================
  // CORE: Call with automatic failover
  // ============================================

  /**
   * Try calling LLM with failover across all healthy providers
   * @param {Array} keys - API key entries from config [{key, provider, model, name, ...}]
   * @param {Array} messages - Chat messages [{role, content}]
   * @param {Object} options - {tools, timeout, maxRounds}
   * @param {Function} callFn - async (keyEntry, messages, options) => {response, usage}
   * @returns {Object} {response, provider, model, latencyMs, failovers}
   */
  /**
   * G6 backstop (2026-11-03): a provider that never answers must not hang the
   * whole turn. Provider SDKs carry their own transport timeout and normally
   * fire first — this race is a safety net set slightly ABOVE that budget, so
   * it only wins when the transport timeout itself is dead (e.g. a stalled SSE
   * stream). Budget: options.callTimeoutMs | options.timeoutMs, else 1.5x
   * options.timeout + 5s. No budget = unchanged legacy behaviour.
   */
  _callWithBackstop(callFn, keyEntry, messages, options) {
    const explicit = Number(options.callTimeoutMs || options.timeoutMs || 0);
    const base = Number(options.timeout || 0);
    const budgetMs = explicit > 0 ? explicit : base > 0 ? Math.round(base * 1.5) + 5000 : 0;

    const call = Promise.resolve().then(() => callFn(keyEntry, messages, options));
    if (!budgetMs) return call;
    // Any late settlement after the race is already decided must not surface as
    // an unhandled rejection (Node would crash the run) — W1110-A92 policy: a
    // dropped error with zero trace is undiagnosable, so leave a bounded line.
    call.catch((e) => {
      logger.debug(`[Failover] late settlement after race decided: ${e && e.message ? e.message : e}`);
    });

    let timer = null;
    const guard = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const err = new Error(`Provider call timed out after ${budgetMs}ms with no response (G6 backstop)`);
        err.code = "ETIMEDOUT";
        reject(err);
      }, budgetMs);
    });
    return Promise.race([call, guard]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  }

  /**
   * G6 (2026-11-03) single owner: an attempt that resolves with nothing usable is
   * a FAILED attempt, not a success. Before this guard an empty provider body
   * propagated as {success:true, response:""} — the user got a blank reply and no
   * error existed anywhere (silent failure). Throws so the catch path records it.
   */
  _assertUsableResult(result) {
    if (!result || typeof result !== "object") {
      throw new Error("Malformed provider result: callFn resolved without an object");
    }
    const rawResp = result.response;
    const text = typeof rawResp === "string" ? rawResp : rawResp == null ? "" : String(rawResp);
    // Detect both "Error:" prefix and ⚠️ friendly errors.
    if (text.startsWith("Error:") || text.includes("\u26a0\ufe0f")) {
      throw new Error(text);
    }
    // A tool-call-only turn legitimately carries no prose — never treat it as a
    // silent failure (that would retry the key and duplicate tools).
    const hasToolWork =
      (Array.isArray(result.toolCalls) && result.toolCalls.length > 0) ||
      (Array.isArray(result.tool_calls) && result.tool_calls.length > 0);
    if (text.trim() === "" && !hasToolWork) {
      throw new Error("Empty response body from provider (silent failure)");
    }
  }

  /**
   * Coding Plan coverage clamp — SOLE OWNER. The zai-coding endpoint rejects
   * models it does not serve (HTTP 1311, 2026-09-23 outage), so clamp first.
   */
  _clampCodingPlanModel(keyEntry) {
    const provider = String(keyEntry.provider || "").toLowerCase();
    const isCodingPlan = provider === "zai-coding" || provider === "zai_coding";
    if (isCodingPlan && !CODING_PLAN_MODELS.has(String(keyEntry.model || ""))) {
      return { ...keyEntry, model: "glm-5.3-flash" };
    }
    return keyEntry;
  }

  /** Single owner for the human-readable key label (name falls back to provider). */
  _displayName(keyEntry) {
    return keyEntry.name || keyEntry.provider;
  }

  /** Single owner for a provider row in the failover report (identical shape at every site). */
  _recordFailover(failovers, keyEntry, { error, latencyMs, ...extra }) {
    failovers.push({
      provider: keyEntry.provider,
      providerName: this._displayName(keyEntry),
      error,
      latencyMs,
      ...extra,
    });
  }

  /** Park a key for its class cooldown, warn once, record the attempt — single owner. */
  _parkKey(keyEntry, providerId, rule, lastError, latencyMs, failovers) {
    this.quotaCooldowns.set(providerId, Date.now() + rule.cooldownMs);
    logger.warn(
      `[Failover] ${rule.prefix} ${this._displayName(keyEntry)} ${rule.label}: ${lastError.substring(0, 120)}`,
    );
    this._recordFailover(failovers, keyEntry, { error: lastError, latencyMs, [rule.flag]: true });
  }

  async callWithFailover(keys, messages, options = {}, callFn) {
    if (!keys || keys.length === 0) {
      return {
        success: false,
        error: "⚠️ No API keys configured. Please add one in Settings → API.",
      };
    }

    // Sort keys by priority + health
    const sortedKeys = this._sortByPriorityAndHealth(keys);
    const failovers = [];
    let lastError = null;

    for (let i = 0; i < sortedKeys.length; i++) {
      let keyEntry = sortedKeys[i];
      const providerId = this._getProviderId(keyEntry);
      const startTime = Date.now();

      // Coding Plan coverage clamp (see CODING_PLAN_MODELS above)
      keyEntry = this._clampCodingPlanModel(keyEntry);

      // v1.1: skip keys under terminal quota cooldown
      const cooldownUntil = this.quotaCooldowns.get(providerId) || 0;
      if (cooldownUntil > Date.now()) {
        this._recordFailover(failovers, keyEntry, {
          error: "skipped: terminal quota/billing cooldown",
          latencyMs: 0,
          skipped: true,
        });
        continue;
      }

      // v1.1: rate-limited keys get ONE same-key retry after waiting.
      let sameKeyAttempts = 0;
      const MAX_SAME_KEY_RETRIES = 1;

      while (true) {
        try {
          const result = await this._callWithBackstop(callFn, keyEntry, messages, options);
          const latencyMs = Date.now() - startTime;

          // G6 (2026-11-03): an attempt that resolves with nothing usable is a
          // FAILED attempt, not a success. Before this guard an empty provider
          // body propagated as {success:true, response:""} — the user got a
          // blank reply and no error existed anywhere (silent failure).
          this._assertUsableResult(result);

          // Record success
          this._recordHealth(providerId, {
            success: true,
            latencyMs,
            timestamp: Date.now(),
            model: keyEntry.model,
          });

          // Track cost if usage provided
          if (result.usage) {
            this._trackCost(providerId, result.usage, keyEntry.model);
          }

          // Emit failover event if we switched
          if (i > 0) {
            const event = {
              from: this._getProviderId(sortedKeys[0]),
              to: providerId,
              reason: lastError,
              timestamp: Date.now(),
            };
            this.failoverLog.push(event);
            if (this.failoverLog.length > 100) this.failoverLog = this.failoverLog.slice(-100);
            this._emit("failover", event);
          }

          // Save state periodically
          this._saveState();

          return {
            success: true,
            response: result.response,
            provider: keyEntry.provider,
            providerName: this._displayName(keyEntry),
            model: keyEntry.model,
            latencyMs,
            failovers,
            usage: result.usage || null,
          };
        } catch (error) {
          const latencyMs = Date.now() - startTime;
          lastError = error.message || String(error);
          const errClass = classifyError(error);
          const retryAfterMs = parseRetryAfterMs(error);

          // Record failure
          this._recordHealth(providerId, {
            success: false,
            latencyMs,
            error: lastError,
            errorCode: error.status || error.code || null,
            timestamp: Date.now(),
            model: keyEntry.model,
            errorClass: errClass,
          });

          // v1.1: rate-limited → wait (capped), retry SAME key once
          if (errClass === ERROR_CLASS.RATE_LIMITED && sameKeyAttempts < MAX_SAME_KEY_RETRIES) {
            sameKeyAttempts++;
            const waitMs = Math.min(retryAfterMs || 2_000, MAX_SAME_KEY_WAIT_MS);
            logger.warn(
              `[Failover] ⏳ ${this._displayName(keyEntry)} rate-limited — waiting ${waitMs}ms then retrying same key (${sameKeyAttempts}/${MAX_SAME_KEY_RETRIES})`,
            );
            await new Promise((r) => setTimeout(r, waitMs));
            continue; // same key retry
          }
          // [GapClose P0a G2 2026-12-01] BUDGET_STOPS ≠ ACCOUNT_STOPS: a context-limit
          // blowout is payload-size evidence, never key-health evidence. The tier1
          // class stays NON_RETRYABLE_QUOTA (same payload fails on every key), but
          // parking the key for 30min removes a HEALTHY key from the ring — it would
          // succeed instantly on a smaller request. Skip the park, keep the ring intact.
          if (isContextLimitError(error)) {
            this._recordFailover(failovers, keyEntry, { error: lastError, latencyMs, contextLimit: true });
            logger.warn(
              `[Failover] 📏 ${this._displayName(keyEntry)} context-limit blowout — key NOT parked (payload too large, key healthy); ACO trims upstream`,
            );
            break; // next key — turn-scope skip only
          }
          // v1.1/v1.2/R03-F001: one owner for every "park, record why, move on" class.
          const parkRule = PARK_RULES[errClass];
          if (parkRule) {
            this._parkKey(keyEntry, providerId, parkRule, lastError, latencyMs, failovers);
            break; // next key — a parked key cannot be retried into success
          }

          this._recordFailover(failovers, keyEntry, { error: lastError, latencyMs });

          logger.debug(`[Failover] ❌ ${this._displayName(keyEntry)} failed: ${lastError.substring(0, 100)}`);
          break; // next key
        }
      }
    }

    // All providers failed
    this._saveState();
    return {
      success: false,
      error: `⚠️ All ${sortedKeys.length} API providers failed. Last error: ${lastError || "Unknown"}`,
      failovers,
    };
  }

  // ============================================
  // HEALTH TRACKING
  // ============================================

  /**
   * Get health score for a provider (0.0 = dead, 1.0 = perfect)
   */
  getHealthScore(providerId) {
    const records = this.healthMap[providerId] || [];
    if (records.length === 0) return 0.5; // Unknown = neutral

    // Use last 20 records
    const recent = records.slice(-20);
    const successRate = recent.filter((r) => r.success).length / recent.length;

    // Average latency score (under 2s = great, over 10s = bad)
    const latencies = recent.filter((r) => r.success && r.latencyMs).map((r) => r.latencyMs);
    const avgLatency = latencies.length > 0 ? latencies.reduce((a, b) => a + b, 0) / latencies.length : 5000;
    const latencyScore = Math.max(0, Math.min(1, 1 - avgLatency / 10000));

    // Recency penalty: if last 3 calls all failed, heavy penalty
    const last3 = recent.slice(-3);
    const recentFailStreak = last3.length === 3 && last3.every((r) => !r.success) ? 0.3 : 1.0;

    return (successRate * 0.6 + latencyScore * 0.2) * recentFailStreak;
  }

  /**
   * Get health status string: healthy, degraded, down, unknown
   */
  getHealthStatus(providerId) {
    const score = this.getHealthScore(providerId);
    if (score >= 0.7) return "healthy";
    if (score >= 0.3) return "degraded";
    if (score > 0) return "down";
    return "unknown";
  }

  /**
   * Get health summary for all providers (for UI display)
   */
  getHealthSummary(keys) {
    return keys.map((k) => {
      const id = this._getProviderId(k);
      const records = this.healthMap[id] || [];
      const lastRecord = records[records.length - 1];
      const cooldownUntil = this.quotaCooldowns.get(id) || 0;
      return {
        providerId: id,
        name: k.name || k.provider,
        provider: k.provider,
        model: k.model,
        score: this.getHealthScore(id),
        status: this.getHealthStatus(id),
        lastSuccess: records.filter((r) => r.success).slice(-1)[0]?.timestamp || null,
        lastError: records.filter((r) => !r.success).slice(-1)[0]?.error || null,
        avgLatencyMs: this._getAvgLatency(id),
        callCount: records.length,
        quotaCooldownUntil: cooldownUntil > Date.now() ? cooldownUntil : null, // v1.1
      };
    });
  }

  // ============================================
  // COST TRACKING
  // ============================================

  /**
   * Get cost summary for all providers
   */
  getCostSummary() {
    const summary = {
      totalCost: 0,
      totalTokensIn: 0,
      totalTokensOut: 0,
      totalMessages: 0,
      byProvider: {},
      thisMonth: { cost: 0, messages: 0 },
    };

    const now = Date.now();
    const monthStart = new Date();
    monthStart.setDate(1);
    monthStart.setHours(0, 0, 0, 0);
    const monthStartMs = monthStart.getTime();

    for (const [id, data] of Object.entries(this.costMap)) {
      summary.totalCost += data.totalCost || 0;
      summary.totalTokensIn += data.totalTokensIn || 0;
      summary.totalTokensOut += data.totalTokensOut || 0;
      summary.totalMessages += data.messageCount || 0;
      summary.byProvider[id] = { ...data };

      // This month
      if (data.entries) {
        for (const entry of data.entries) {
          if (entry.timestamp >= monthStartMs) {
            summary.thisMonth.cost += entry.cost || 0;
            summary.thisMonth.messages++;
          }
        }
      }
    }

    summary.avgCostPerMessage = summary.totalMessages > 0 ? summary.totalCost / summary.totalMessages : 0;

    return summary;
  }

  // ============================================
  // FAILOVER LOG + KEY PROBE (public API used by engine.js + IPC)
  // ============================================

  /**
   * Recent failover events, newest last. Bounded to the last 100 events.
   * @param {number} [limit] - optional cap, most recent N
   */
  getFailoverLog(limit) {
    if (!limit || limit <= 0) return this.failoverLog.slice();
    return this.failoverLog.slice(-limit);
  }

  getFailoverCount() {
    return this.failoverLog.length;
  }

  /**
   * Probe every key once and report per-key outcome.
   * @param {Array} keys - [{key, provider, model, name}]
   * @param {Function} callFn - async (keyEntry, messages) => {response}
   * @returns {Promise<Array>} [{ keyId, provider, ok, status, latencyMs, error? }]
   */
  async testAllKeys(keys, callFn) {
    const list = Array.isArray(keys) ? keys : [];
    const probeMessages = [{ role: "user", content: "ping" }];
    const results = [];
    for (const keyEntry of list) {
      if (!keyEntry?.key) continue;
      const providerId = this._getProviderId(keyEntry);
      const startedAt = Date.now();
      try {
        await callFn(keyEntry, probeMessages);
        results.push({
          keyId: keyEntry.name || providerId,
          provider: keyEntry.provider,
          ok: true,
          status: "ok",
          latencyMs: Date.now() - startedAt,
        });
      } catch (e) {
        logger.warn("[Failover] provider key check failed:", e.message);
        results.push({
          keyId: keyEntry.name || providerId,
          provider: keyEntry.provider,
          ok: false,
          status: "error",
          error: e?.message ? e.message : String(e),
          latencyMs: Date.now() - startedAt,
        });
      }
    }
    return results;
  }

  // ============================================
  // KEY SORTING & IDS
  // ============================================

  _sortByPriorityAndHealth(keys) {
    return [...keys].sort((a, b) => {
      const aId = this._getProviderId(a);
      const bId = this._getProviderId(b);

      // v1.1: terminal-cooldown keys sort to the very end as a second
      // layer of defence (the in-loop skip remains authoritative).
      const aCd = this.quotaCooldowns.get(aId) || 0;
      const bCd = this.quotaCooldowns.get(bId) || 0;
      const aHot = aCd > Date.now();
      const bHot = bCd > Date.now();
      if (aHot !== bHot) return aHot ? 1 : -1;

      // Health-aware ordering
      const aHealth = this.getHealthScore(aId);
      const bHealth = this.getHealthScore(bId);
      if (Math.abs(aHealth - bHealth) > 0.15) return bHealth - aHealth;

      // Explicit priority
      const aP = typeof a.priority === "number" ? a.priority : 50;
      const bP = typeof b.priority === "number" ? b.priority : 50;
      if (aP !== bP) return aP - bP;

      return 0;
    });
  }

  _getProviderId(keyEntry) {
    return `${keyEntry.provider}:${keyEntry.key ? keyEntry.key.substring(0, 8) : "none"}`;
  }

  // ============================================
  // EVENT SYSTEM
  // ============================================

  on(event, callback) {
    if (!this.listeners.has(event)) this.listeners.set(event, []);
    this.listeners.get(event).push(callback);
    return () => this.listeners.get(event).splice(this.listeners.get(event).indexOf(callback), 1);
  }

  _emit(event, data) {
    const cbs = this.listeners.get(event) || [];
    for (const cb of cbs) {
      try {
        cb(data);
      } catch (e) {
        // W1110-A92: listener errors must never break failover (dispatch
        // continues), but they used to vanish with zero trail — log a bounded
        // debug line so a broken listener is diagnosable. Best-effort, non-fatal.
        logger.debug(`[Failover] listener error on "${event}": ${e && e.message ? e.message : e}`);
      }
    }
  }

  // ============================================
  // HEALTH RECORDING
  // ============================================

  _recordHealth(providerId, record) {
    if (!this.healthMap[providerId]) this.healthMap[providerId] = [];
    this.healthMap[providerId].push(record);
    // Keep last 50 records per provider
    if (this.healthMap[providerId].length > 50) this.healthMap[providerId] = this.healthMap[providerId].slice(-50);
  }

  _getAvgLatency(providerId) {
    const records = (this.healthMap[providerId] || []).filter((r) => r.success && r.latencyMs);
    if (records.length === 0) return 0;
    return Math.round(records.slice(-20).reduce((a, b) => a + b.latencyMs, 0) / Math.min(20, records.length));
  }

  _trackCost(providerId, usage, model) {
    if (!this.costMap[providerId]) {
      this.costMap[providerId] = {
        totalTokensIn: 0,
        totalTokensOut: 0,
        totalCost: 0,
        messageCount: 0,
        entries: [],
      };
    }
    const data = this.costMap[providerId];
    data.totalTokensIn += usage.input_tokens || usage.prompt_tokens || 0;
    data.totalTokensOut += usage.output_tokens || usage.completion_tokens || 0;
    data.totalCost += usage.total_cost || 0;
    data.messageCount += 1;
    data.entries.push({ timestamp: Date.now(), cost: usage.total_cost || 0 });
    if (data.entries.length > 200) data.entries = data.entries.slice(-200);
  }

  // ============================================
  // PERSISTENCE
  // ============================================

  _saveState() {
    try {
      if (!this.dataDir) return;
      const stateDir = getPath("systemDir", this.dataDir);
      if (!fs.existsSync(stateDir)) fs.mkdirSync(stateDir, { recursive: true });
      const stateFile = path.join(stateDir, "failover-state.json");
      writeJsonAtomicSync(stateFile, {
        healthMap: this.healthMap,
        costMap: this.costMap,
        quotaCooldowns: [...this.quotaCooldowns.entries()], // v1.1
      }); // batch154: dropped save reset health/cost/quota-cooldown history
    } catch (e) {
      logger.debug(`[Failover] state save failed: ${e.message}`);
    }
  }

  _loadState() {
    try {
      if (!this.dataDir) return;
      const stateFile = getPath("failoverState", this.dataDir);
      if (!fs.existsSync(stateFile)) return;
      const raw = JSON.parse(fs.readFileSync(stateFile, "utf8"));
      this.healthMap = raw.healthMap || {};
      this.costMap = raw.costMap || {};
      this.quotaCooldowns = new Map(raw.quotaCooldowns || []); // v1.1
    } catch (e) {
      logger.debug(`[Failover] state load failed: ${e.message}`);
    }
  }
}

module.exports = { UniversalFailover, classifyError, isContextLimitError, parseRetryAfterMs, ERROR_CLASS, CODING_PLAN_MODELS };
