const { DEFAULT_CONTEXT_WINDOW } = require("../runtime/sdk/context-defaults");
/**
 * relay-config-methods.js
 * Extracted from relay.js — config/context utility methods
 * Mixed into ChatroomRelay prototype
 */

const path = require("path");
const { getPath } = require("../runtime/paths");
const contextCapRegistry = require("../runtime/sdk/context-cap-registry");
const logger = require("../runtime/logger");
// Single owner for this file's swallowed best-effort failures (debt beat 2026-11-14T14:03):
// replaces 4 zero-statement catch sinks with ONE bounded trail (site + 200 chars).
const noteSwallowed = (site, e) => {
  const line = ("[RelayConfig] " + site + (e && e.message ? ": " + e.message : "")).slice(0, 200);
  try {
    logger.warn(line);
  } catch (err) {
    console.warn(line);
  }
};

/**
 * Apply these methods to a target prototype (ChatroomRelay.prototype)
 * @param {Object} proto - ChatroomRelay.prototype
 */
const { stripToolMarkup, hasToolMarkup } = require("./sanitize-tool-markup");
const boundary = require("../runtime/util/boundary-fs");

function applyConfigMethods(proto) {
  /**
   * Think Depth Premium Gate
   */
  proto._clampThinkDepth = (depth) => {
    // Sandbox = full premium — no clamps. All think depths (0-3) fully unlocked.
    // Free-tier clamping will be handled in the PUBLIC repo build via build-time
    // tree-shaking (the clamp code won't even exist in the public package).
    return depth;
  };

  /**
   * Load security config fresh from disk
   */
  proto._loadSecurityConfig = function () {
    try {
      const configPath = getPath("config", this.dataDir || ".");
      const secPath = path.join(this.dataDir || ".", "security.json");
      let sec = { lockedMode: true };
      if (boundary.exists(configPath)) {
        sec = JSON.parse(boundary.read(configPath, "utf8")).security || { lockedMode: true };
      }
      // Merge enhancements from security.json (shell block, blocked paths, etc.)
      if (boundary.exists(secPath)) {
        try {
          const enh = JSON.parse(boundary.read(secPath, "utf8"));
          if (enh.enhancements) {
            sec = { ...sec, enhancements: enh.enhancements };
            if (enh.enhancements.shell?.enabled === false) sec.shell = false;
          }
        } catch (e) {
          /* optional: malformed security.json — enhancements skipped, base security config still applies (W1110-A60) */
          noteSwallowed("security.json enhancements", e);
        }
      }
      return sec;
    } catch (e) {
      /* cleanup: security-load failure is best-effort — the fail-safe return below locks down to lockedMode:true (most restrictive) (W1110-A60) */
      noteSwallowed("security.load", e);
    }
    return { lockedMode: true };
  };

  /**
   * Query the provider's /models API endpoint to get the actual context window.
   * Cached per provider/model — only one API call ever made per combination.
   */
  proto._queryContextWindowFromAPI = async function (provider, model, apiKey) {
    const cacheKey = `${provider}/${model}`;
    if (this._contextWindowCache.has(cacheKey)) {
      return this._contextWindowCache.get(cacheKey);
    }

    // Single owner: zai and zai-coding served the same URL + same parseResponse,
    // written twice (drift hazard) — one definition, two providers.
    const zaiEndpoint = {
      url: `https://api.z.ai/api/paas/v4/models`,
      authHeader: `Bearer ${apiKey}`,
      parseResponse: (data) => {
        const m = data?.data?.find((x) => x.id === model);
        return m?.context_window || m?.max_tokens || null;
      },
    };
    const providerModelsEndpoints = {
      openai: {
        url: `https://api.openai.com/v1/models`,
        authHeader: `Bearer ${apiKey}`,
        parseResponse: (data) => {
          const m = data.data?.find((x) => x.id === model);
          return m?.context_window || null;
        },
      },
      zai: zaiEndpoint,
      "zai-coding": zaiEndpoint,
      qwen: {
        url: `https://dashscope.aliyuncs.com/compatible-mode/v1/models`,
        authHeader: `Bearer ${apiKey}`,
        parseResponse: (data) => {
          const m = data?.data?.find((x) => x.id === model);
          return m?.max_context_length || m?.context_window || null;
        },
      },
      google: {
        url: null, // Google uses a different API structure
        authHeader: null,
        parseResponse: () => null,
      },
    };

    // Single owner: the "cache a miss, return null" path was written 3x
    // (no-endpoint, !ok, throw) — one definition so the three can't drift.
    const cacheMiss = () => {
      this._contextWindowCache.set(cacheKey, null);
      return null;
    };

    const endpoint = providerModelsEndpoints[provider];
    if (!endpoint?.url) return cacheMiss();

    try {
      const response = await fetch(endpoint.url, {
        headers: { Authorization: endpoint.authHeader },
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) return cacheMiss();
      const data = await response.json();
      const ctxWindow = endpoint.parseResponse(data);
      this._contextWindowCache.set(cacheKey, ctxWindow);
      return ctxWindow;
    } catch (e) {
      return cacheMiss();
    }
  };

  /**
   * Get context window for a model — take the MINIMUM of every known source.
   *
   * ROOT CAUSE 2026-09-25 (B1): this used to return the registry value FIRST and
   * unconditionally, so a registry that over-reported (e.g. glm-5.3 = 1,000,000)
   * permanently blinded ACO. Utilization stayed ~0.25 → trim never fired → the
   * real (lower) API ceiling hard-failed with "conversation too long" and no
   * failover. We now take min(registry, API-probed, learned-cap) so we can never
   * over-estimate the window. Registry values are static metadata and may drift
   * from the true served limit — they must never override a smaller measured one.
   */
  proto._getContextWindowForModel = function (provider, model) {
    const cacheKey = `${provider}/${model}`;

    // 1) Registry value (static metadata — a hint, NOT the only truth)
    let registryCw = null;
    try {
      const reg = this.modelRegistry?.getModel(provider, model);
      registryCw = reg?.limits?.contextWindow || reg?.contextWindow || null;
    } catch (e) {
      /* optional: registry lookup failure — registryCw stays null, the probed/learned caps below still resolve the window (W1110-A60) */
      noteSwallowed("registry.getModel " + cacheKey, e);
    }

    // 2) API-probed value (runtime probe — reflects the real served ceiling)
    let probedCw = null;
    if (this._contextWindowCache && this._contextWindowCache.has(cacheKey)) {
      const v = this._contextWindowCache.get(cacheKey);
      if (typeof v === "number" && v > 0) probedCw = v;
    }

    // 3) Learned effective cap (B2: set the moment the API actually rejects us)
    //    Sourced from BOTH the instance map and the shared runtime registry so a
    //    cap learned inside the SDK (agent.js) is visible here.
    let learnedCw = null;
    {
      const vals = [this._effectiveContextCap?.get?.(cacheKey), contextCapRegistry.getCap(provider, model)].filter(
        (v) => typeof v === "number" && v > 0,
      );
      if (vals.length) learnedCw = Math.min(...vals);
    }

    // Never over-estimate: use the smallest trustworthy value we have.
    const candidates = [registryCw, probedCw, learnedCw].filter((v) => typeof v === "number" && v > 0);
    if (candidates.length) return Math.min(...candidates);

    // Defaults by provider (2026 floor: most current models are >=200K.
    // Boss directive 2026-09-12: never assume 128K anymore)
    const defaults = {
      openai: 400000,
      // zai serves GLM — raised 200K -> 1M per Boss directive 2026-11-09
      zai: 1000000,
      "zai-coding": 1000000,
      qwen: 262144,
      google: 1000000,
      ollama: 8192,
    };
    return defaults[provider] || DEFAULT_CONTEXT_WINDOW;
  };

  /**
   * B2 — Learn the real context cap from an actual rejection.
   *
   * When the provider rejects with context_length_exceeded we KNOW the true
   * ceiling is below the token count we just sent. Record an effective cap
   * slightly under it so ACO trims aggressively from the very next turn.
   */
  proto._learnEffectiveContextCap = function (provider, model, usedTokens) {
    if (!provider || !model || !usedTokens || usedTokens <= 0) return;
    if (!this._effectiveContextCap) this._effectiveContextCap = new Map();
    const cacheKey = `${provider}/${model}`;
    const effective = contextCapRegistry.learnCap(provider, model, usedTokens);
    if (typeof effective === "number" && effective > 0) {
      this._effectiveContextCap.set(cacheKey, effective);
    }
    try {
      if (this._acoLog)
        this._acoLog(`[B2] learned effective context cap ${cacheKey} → ${effective} (sent ~${usedTokens})`);
    } catch (e) {
      /* best-effort: _acoLog telemetry emit is cosmetic — the learned cap is already stored in the map above (W1110-A60) */
      noteSwallowed("acoLog emit " + cacheKey, e);
    }
  };

  /**
   * Adaptive Context Optimization — tier-based context management
   */
  proto._acoTier = (pct, profileName = "balanced") => {
    const profiles = {
      conservative: {
        warn: 0.65,
        compress: 0.75,
        reset: 0.85,
      },
      balanced: {
        warn: 0.7,
        compress: 0.82,
        reset: 0.9,
      },
      aggressive: {
        warn: 0.8,
        compress: 0.9,
        reset: 0.96,
      },
    };
    const profile = profiles[profileName] || profiles.balanced;

    if (pct >= profile.reset) return "reset";
    if (pct >= profile.compress) return "compress";
    if (pct >= profile.warn) return "warn";
    return "ok";
  };

  /**
   * Sanitize AI response text — strip injection attempts, clean formatting
   */
  proto._sanitizeResponse = (text) => {
    if (!text) return "";
    // [FIX 2026-11-18, port of window-sandbox #794] Non-string response content
    // crashed this chokepoint: tool-heavy turns return content as an ARRAY of
    // parts (or object/number). `!text` passes for those, then `cleaned.replace`
    // threw "TypeError: cleaned.replace is not a function" — the generic catch
    // then surfaced it to users as "Sorry, something went wrong. Technical
    // details: cleaned.replace is not a function" (reported fleet-wide).
    // Coerce to text FIRST, then run the normal string pipeline.
    if (typeof text !== "string") {
      if (Array.isArray(text)) {
        text = text
          .map((part) =>
            typeof part === "string"
              ? part
              : part && typeof part.text === "string"
                ? part.text
                : "",
          )
          .join("");
      } else if (typeof text === "number" || typeof text === "boolean") {
        text = String(text);
      } else if (text && typeof text.text === "string") {
        text = text.text;
      } else {
        return "";
      }
      if (!text) return "";
    }
    let cleaned = text;

    // Strip markdown code fences that wrap entire responses
    // Whole-string anchor (no /m): strip only a fence wrapping the ENTIRE
    // response. The old /gm anchored ^/$ to every LINE and stripped ANY
    // mid-response fenced block before marked.parse could render it
    // [row 347 root cause, 2026-11-23].
    cleaned = cleaned.replace(/^\s*```[\w-]*\n([\s\S]*?)\n```\s*$/, "$1");

    // Strip <think> blocks
    cleaned = cleaned.replace(/<think>[\s\S]*?<\/think>\s*/g, "");

    // Strip system prompt leakage attempts
    cleaned = cleaned.replace(/\[SYSTEM\][\s\S]*$/gi, "");
    cleaned = cleaned.replace(/<{!?-?-?}SYSTEM[\s\S]*$/gi, "");

    // ── INTERNAL MEMORY CONTEXT (root cause fix 2026-09-14) ──────────────
    // The DCI memory recall block (📌 RELEVANT FACTS / 📋 RELATED SESSIONS /
    // KNOWLEDGE BASE PREVIEWS) is INTERNAL context — it must never reach the
    // user. agent.js marks it with [[INTERNAL-MEMORY-CONTEXT]] … [[/…]].
    // 1) Strip the marked block (with or without a closing marker).
    cleaned = cleaned.replace(/\[\[INTERNAL-MEMORY-CONTEXT\]\][\s\S]*?\[\[\/INTERNAL-MEMORY-CONTEXT\]\]\s*/g, "");
    cleaned = cleaned.replace(/\[\[INTERNAL-MEMORY-CONTEXT\]\][\s\S]*$/g, "");
    // 2) Defence in depth — an UNMARKED DCI block (older path / model dropped the
    //    markers). Only fires on the unmistakable 2-header signature, then cuts
    //    from the first header to the end of the echoed block.
    if (
      cleaned.includes("RELEVANT FACTS:") &&
      (cleaned.includes("KNOWLEDGE BASE PREVIEWS:") || cleaned.includes("RELATED SESSIONS"))
    ) {
      // T2-BC wave-24: the old nested-lazy regex (star height 2) could scan
      // quadratically on long model output. indexOf + slice is O(n) and cuts the
      // same region: the block runs from an optional "pin + whitespace" (when
      // present) through the header, to end of text.
      const _rfAt = cleaned.indexOf("RELEVANT FACTS:");
      let _rfPin = _rfAt;
      while (_rfPin > 0 && /\s/.test(cleaned[_rfPin - 1])) _rfPin--;
      if (_rfPin >= 2 && cleaned.slice(_rfPin - 2, _rfPin) === "📌") _rfPin -= 2;
      else _rfPin = _rfAt;
      cleaned = cleaned.slice(0, _rfPin);
    }

    // ── TOOL-CALL MARKUP (root cause fix 2026-10-19) ─────────────────────
    // Providers may stream tool-call syntax inside `content` instead of the
    // structured tool_calls field. Before this fix only __YOY_THINK__ and
    // [[INTERNAL-MEMORY-CONTEXT]] were stripped, so raw DSML blocks were shown
    // in the chatroom, saved to history.json, and re-sent in every later
    // prompt (observed: 8 polluted messages in Brian/home).
    if (hasToolMarkup(cleaned)) cleaned = stripToolMarkup(cleaned);

    // W1 (2026-10-20) — SINGLE marker registry. Final pass covers every marker
    // defined in src/runtime/leak-markers.js (memory blocks, unmarked DCI
    // headers, __YOY_THINK__ frames, all tool-markup dialects) so this
    // chokepoint can never drift from agent.js / topic-manager again. Idempotent.
    cleaned = require("../runtime/leak-markers").stripLeaks(cleaned);

    return cleaned.trim();
  };
}

module.exports = { applyConfigMethods };
