// relay-slash-format-helpers.js — format helper family split from relay-slash-commands.js (AME u275)
// Zone: _formatModelLabel + _providerDisplay + _formatKeyEntry + _formatTopicsList, byte-verbatim
// Re-anchor log: W1110 #1698 catch sentinel; r211 row-304 nlfs; 0711 #3506 fs->boundary-fs; 0216 #3933
// served-route ladder -> _servedKeyMatch module helper (pure extraction, zero behaviour change).
// Re-anchor 2026-12-07 (Charles, Grace): _resolveCurrentKey reads entry 0 via the shared priority-list resolver (list-format aware). Zone sha 7841fed98bf11903 -> 170e8f4d38a84632.
// Current zone sha256-170e8f4d38a84632 (split @ 8fca35678; pins 0e05f8ad.. -> 0cbb98381d2e3acf -> fea7c8d4a0a7cc6c -> 713fe0e5cb2df38b -> 7841fed98bf11903)
const { getPath } = require("../runtime/paths"); // ...and getPath likewise (silent catch hid both)
const registryLoader = require("../ai/registry-loader"); // friendly provider/model labels for /model & friends
const boundary = require("../runtime/util/boundary-fs");
const PriorityList = require("../shared/priority-list-resolver.js"); // single owner for priorityList read/write

function _labelVendors(m) {
  // claude/gemini/grok/glm label families -> module helper (2026-11-19 fay1 debt beat, row L22); family needles are disjoint so cross-family order is semantics-free
  const claudeMatch = m.match(/^claude-(opus|sonnet|haiku)-?(\d+)[-.]?(\d*)[-.]?(\d*)$/);
  if (claudeMatch) {
    const tier = claudeMatch[1].charAt(0).toUpperCase() + claudeMatch[1].slice(1);
    const major = claudeMatch[2];
    const minor = claudeMatch[3] || "";
    const patch = claudeMatch[4] || "";
    const version = patch ? `${major}.${minor}.${patch}` : minor ? `${major}.${minor}` : major;
    return `Claude ${tier} ${version}`;
  }
  if (m.includes("claude-opus")) return "Claude Opus";
  if (m.includes("claude-sonnet")) return "Claude Sonnet";
  if (m.includes("claude-haiku")) return "Claude Haiku";
  if (m.includes("claude")) return "Claude";
  const geminiMatch = m.match(/gemini-(\d+[.\d]*)/);
  if (geminiMatch) return `Gemini ${geminiMatch[1]}`;
  if (m.includes("gemini")) return "Gemini";
  const grokMatch = m.match(/grok-(\d+[.\d]*(?:-mini)?)/);
  if (grokMatch) return `Grok ${grokMatch[1]}`;
  const glmMatch = m.match(/glm[-.]?(\d+[.\d]*)/);
  if (glmMatch) return `GLM ${glmMatch[1]}`;
  if (m.includes("glm")) return "GLM";
  return null;
}

// Resolve a served route against the current key list.
// [KEY-TRUTH FIX v2 2026-11-08] Fingerprint FIRST, stored index second — the
// fingerprint is the only identity that survives apiKeys edits: idx is positional
// (delete/reorder shifts it; an in-bounds stale idx silently resolves to a DIFFERENT
// key, E2E-proven). idx stays as fallback for legacy records without keyFp.
function _servedKeyMatch(keys, route) {
  if (route.keyFp) {
    const _fpIdx = keys.findIndex((k) => k && k.key && "fp:" + String(k.key).slice(-8) === route.keyFp);
    if (_fpIdx >= 0) return { idx: _fpIdx, key: keys[_fpIdx] };
  }
  if (Number.isInteger(route.idx) && route.idx >= 0 && route.idx < keys.length) {
    const _cand = keys[route.idx];
    if (_cand && _cand.provider === route.provider) {
      return { idx: route.idx, key: _cand };
    }
  }
  let idx = -1;
  if (route.model) {
    idx = keys.findIndex((k) => k && k.provider === route.provider && k.model === route.model);
  }
  if (idx < 0) idx = keys.findIndex((k) => k && k.provider === route.provider);
  if (idx >= 0) return { idx, key: keys[idx] };
  return null;
}

function applySlashFormatHelpers(proto) {
  /**
   * Format a model id exactly like the API key tab does (port of renderer's
   * _formatModelLabel in channel-tools-integrations.js). Keeps the slash
   * command list IN SYNC with what the user configured in the API key tab.
   */
  proto._formatModelLabel = (model) => {
    if (!model) return "Cloud AI";
    const base = String(model).split("/").pop().split(":")[0];
    const m = base.toLowerCase();
    const vendorLabel = _labelVendors(m); // claude/gemini/grok/glm -> module helper (2026-11-19 fay1 debt beat, byte-behaviour identical)
    if (vendorLabel !== null) return vendorLabel;
    // OpenAI GPT
    if (m === "gpt-4o" || m === "gpt-4o-latest") return "GPT-4o";
    if (m === "gpt-4o-mini") return "GPT-4o mini";
    if (m.startsWith("gpt-5.6-luna")) return "GPT-5.6 Luna";
    if (m.startsWith("gpt-5.6-sol")) return "GPT-5.6 Sol";
    if (m.startsWith("gpt-5.6-terra")) return "GPT-5.6 Terra";
    if (m.startsWith("gpt-5.6")) return "GPT-5.6";
    if (m.startsWith("gpt-5.4-nano")) return "GPT-5.4 nano";
    if (m.startsWith("gpt-5.4-mini")) return "GPT-5.4 mini";
    if (m.startsWith("gpt-5.4")) return "GPT-5.4";
    if (m.startsWith("gpt-5")) return "GPT-5";
    if (m.includes("gpt-4")) return "GPT-4";
    if (m.includes("gpt-3.5")) return "GPT-3.5";
    if (m.includes("o1") || m.includes("o3") || m.includes("o4")) return base.toUpperCase();
    // Others
    if (m.startsWith("step-")) return "Step " + base.replace("step-", "");
    if (m.includes("deepseek")) return "DeepSeek";
    if (m.includes("llama")) return "Llama";
    if (m.includes("mistral")) return "Mistral";
    if (m.includes("qwen")) return "Qwen";
    // Fallback: return cleaned base name
    return base;
  };

  /**
   * Friendly provider display name — mirrors what the API key tab shows.
   */
  proto._providerDisplay = (provider) => {
    if (!provider) return "AI";
    const map = {
      openai: "OpenAI",
      anthropic: "Anthropic",
      google: "Google",
      zai: "Z.AI",
      "zai-coding": "Z.AI (Coding Plan)",
      "zai-cn": "Z.AI (China)",
      qwen: "Qwen",
      "qwen-coding": "Qwen Coding Plan",
      "qwen-coding-cn": "Qwen Coding Plan (CN)",
      "qwen-cn": "Qwen (China)",
      openrouter: "OpenRouter",
      deepseek: "DeepSeek",
      groq: "Groq",
      mistral: "Mistral",
      "x-ai": "xAI",
      minimax: "MiniMax",
      cerebras: "Cerebras",
      perplexity: "Perplexity",
      together: "Together",
      moonshot: "Moonshot",
      stepfun: "StepFun",
      doubao: "Doubao",
      ernie: "ERNIE",
      hunyuan: "Hunyuan",
      ollama: "Ollama",
      lmstudio: "LM Studio",
      jan: "Jan",
      llamacpp: "llama.cpp",
      custom: "Custom Endpoint",
      "custom-endpoint": "Custom Endpoint",
    };
    const lower = String(provider).toLowerCase().trim();
    if (map[lower]) return map[lower];
    try {
      const pInfo = registryLoader.getProviderInfo(lower);
      if (pInfo?.name) return pInfo.name;
    } catch (_) {
      /* intentional, non-fatal: registry lookup is best-effort — unknown/deleted
         provider falls through to the capitalized raw name returned below */
    }
    return provider.charAt(0).toUpperCase() + provider.slice(1);
  };

  /**
   * Build a user-readable label for a saved API key entry.
   * Uses the SAME model formatting as the API key tab so the slash command
   * list always matches what the user configured in Settings → API Keys.
   * e.g. "GPT-4o · OpenAI"  or  "Claude Sonnet 4.6 · Anthropic"
   * Flags keys that can't be used for chat (media-only) or have no model.
   */
  // ── [FIX 2026-10-29] Track the key that ACTUALLY served the last turn ──────
  // /status and /model used to resolve the "current" key from
  // routing.priorityList[0] — the user's static #1 preference. A cascade
  // failover serves from key #2/#3 while priorityList never reorders, so both
  // commands reported the wrong key indefinitely. relay-pm-run.js knows the
  // real provider/model; it calls this recorder and both commands resolve
  // through _resolveCurrentKey (in-memory → persisted → priorityList[0]).
  proto._recordServedRoute = function (res) {
    try {
      if (!res || !res.provider) return;
      // [KEY-TRUTH FIX] A provider+model pair is NOT unique — a user can hold
      // several keys for the same provider/model (David: 3x zai-coding|
      // glm-5.3-flash). Record the exact key (fingerprint + index) so the slash
      // commands can report the key that ACTUALLY served, not a first-match guess.
      const _kf = (kk) => (kk && kk.key ? "fp:" + String(kk.key).slice(-8) : null);
      let _servedIdx = Number.isInteger(res.idx) ? res.idx : -1;
      const _servedFp = res.keyFp || null;
      if (_servedIdx < 0 && _servedFp) {
        const _allKeys = (this.config && this.config.apiKeys) || [];
        _servedIdx = _allKeys.findIndex((kk) => _kf(kk) === _servedFp);
      }
      if (_servedIdx < 0 && res.provider) {
        const _allKeys = (this.config && this.config.apiKeys) || [];
        _servedIdx = _allKeys.findIndex(
          (kk) => kk && kk.provider === res.provider && (!res.model || kk.model === res.model),
        );
      }
      // [KEY-TRUTH FIX 2] Derive the fingerprint from the resolved key when the
      // caller only supplied an index. The fingerprint is the ONLY identity that
      // survives apiKeys reordering/deletion (idx shifts, fp does not) — so
      // persisting an idx without its fp loses key-truth after the user edits
      // their key list.
      let _finalFp = _servedFp;
      if (!_finalFp && _servedIdx >= 0) {
        const _k = ((this.config && this.config.apiKeys) || [])[_servedIdx];
        _finalFp = _kf(_k);
      }
      const served = {
        provider: String(res.provider),
        model: res.model ? String(res.model) : null,
        keyFp: _finalFp,
        idx: _servedIdx >= 0 ? _servedIdx : null,
        at: Date.now(),
      };
      this._lastServedRoute = served;
      const configPath = getPath("config", this.dataDir || ".");
      if (!boundary.exists(configPath)) return;
      const cfg = JSON.parse(boundary.read(configPath, "utf8"));
      cfg.routing = cfg.routing || {};
      cfg.routing.lastServed = served;
      boundary.write(configPath, JSON.stringify(cfg, null, 2));
    } catch (e) {
      if (global.YOY_DEBUG) console.warn("[lastServed]", e && e.message ? e.message : String(e).slice(0, 80));
    }
  };

  // Resolve the index of the key that is actually serving traffic.
  // Order: in-memory served route -> persisted routing.lastServed -> priorityList[0].
  proto._resolveCurrentKey = function (cfg) {
    const keys = cfg && Array.isArray(cfg.apiKeys) ? cfg.apiKeys : [];
    const route = this._lastServedRoute || (cfg && cfg.routing && cfg.routing.lastServed) || null;
    if (route && route.provider) {
      const _served = _servedKeyMatch(keys, route);
      if (_served) return { idx: _served.idx, key: _served.key, source: "served" };
    }
    const priorityList = (cfg && cfg.routing && cfg.routing.priorityList) || [];
    if (priorityList.length > 0) {
      // [2026-12-07 Grace] entry 0 is read in the LIST's format by the shared resolver: digits alone are not an index, and the old `|| k` tail could report another provider's key.
      const hit = PriorityList.resolveFirst(priorityList, keys);
      const k = hit.key;
      const match = k || keys.find((kk) => kk && kk.provider === PriorityList.providerName(priorityList[0])) || null;
      const matchIdx = match ? keys.indexOf(match) : -1;
      if (matchIdx >= 0) return { idx: matchIdx, key: match, source: "priority" };
    }
    if (keys.length > 0) return { idx: 0, key: keys[0], source: "first" };
    return { idx: -1, key: null, source: "none" };
  };

  proto._formatKeyEntry = function (k, i) {
    if (!k) return "YOY AI Key " + (i + 1);
    const providerName = this._providerDisplay(k.provider);
    let label = "";
    if (k.smartRoute) {
      label = providerName + " ⚡ Smart";
    } else if (k.model) {
      label = this._formatModelLabel(k.model);
    } else {
      label = providerName || "AI Key";
    }
    const flags = [];
    if (Array.isArray(k.useFor) && k.useFor.length > 0 && !k.useFor.includes("chat")) {
      flags.push("🎨 " + k.useFor.join("/"));
    }
    if (!k.model && !k.smartRoute) {
      flags.push("⚠️ no model");
    }
    const parts = [label];
    if (providerName && !label.includes(providerName)) parts.push(providerName);
    if (flags.length) parts.push(flags.join(" "));
    return parts.join(" \u00b7 ");
  };

  /**
   * Build the topic listing (name + message count) shared by /topics,
   * /switch, /deltopic and /renametopic. Returns null when the topics
   * system is unavailable.
   */
  proto._formatTopicsList = function () {
    if (!this.topicManager) return null;
    const topics = this.topicManager.listTopics();
    const activeId = this._activeTopicId;
    const lines = topics
      .filter((t) => !t.archived)
      .map((t) => {
        const marker = t.id === activeId ? "→ " : "  ";
        const pin = t.pinned ? "📌 " : "";
        const icon = t.isHome ? "🏠" : "💬";
        return `${marker}${icon} ${pin}${t.name} (${t.messageCount} msgs)`;
      })
      .join("\n");
    return lines;
  };
}

module.exports = { applySlashFormatHelpers };
