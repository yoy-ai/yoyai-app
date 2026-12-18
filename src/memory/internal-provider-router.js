/**
 * Internal Provider Router — Scans ALL saved API keys and picks the cheapest
 * available provider for YOY's internal services (generative LLM).
 * Embeddings are internal ONNX BGE-M3 (owner: local-embedder) — this router is LLM-only.
 * LLM economy models resolve from the auto-updated OnlyTruth registry.
 *
 * Goal: User saves ANY provider key → all internal services work automatically.
 *       No forced OpenAI dependency.
 *
 * Provider priority (cheapest first):
 *   LLM Tasks:  Z.AI (GLM-4-Flash, FREE) → Groq → Mistral → DeepSeek → Qwen → OpenAI
 *
 * Usage:
 *   const router = require('./internal-provider-router');
 *   router.scanKeys(configApiKeys);
 *   const llmProvider = router.getCheapestLLM();
 */

const fs = require("fs");
const path = require("path");
const { getPath } = require("../runtime/paths");
const logger = require("../runtime/logger.js");

// ── Degraded-path trail ──────────────────────────────────────────────────────
// Single owner for every optional/non-fatal failure in this module. These six
// sinks used to swallow with a comment only, so a degraded router (missing
// resolver, unreadable heartbeat, no keyring) left no trace anywhere and the
// fallback looked identical to normal operation. Detail is bounded to 200
// chars: the heartbeat write repeats on every extraction, so an unbounded
// error object would flood the log.
function _routerTrail(site, e) {
  const detail = String((e && e.message) || e || "error").slice(0, 200);
  logger.debug(`[IntRouter] ${site}: ${detail}`);
}
let normalizeApiModel = null;
try {
  ({ normalizeApiModel } = require("../runtime/sdk/providers"));
} catch (_) {
  _routerTrail("sdk/providers require — optional", _);
}

// ── Provider Definitions ────────────────────────────────────────────────────

const LLM_PROVIDERS = {
  zai: {
    providerId: "zai",
    displayName: "Z.AI (Zhipu)",
    baseUrl: "https://api.z.ai/api/paas/v4",
    chatPath: "/chat/completions",
    model: "glm-5.3-flash",
    costInPer1M: 0.0,
    costOutPer1M: 0.0,
    costPer1M: 0.0,
    authHeader: "Bearer",
    note: "GLM-4-Flash is FREE on standard API (z.ai). Coding Plan keys skip this and use glm-5.1 instead.",
    codingPlanModel: "glm-5.3-flash",
  },
  groq: {
    providerId: "groq",
    displayName: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    chatPath: "/chat/completions",
    model: "gpt-oss-120b",
    costInPer1M: 0.05,
    costOutPer1M: 0.08,
    authHeader: "Bearer",
    note: "Fastest + cheapest LLM, OpenAI-compatible",
  },
  mistral: {
    providerId: "mistral",
    displayName: "Mistral",
    baseUrl: "https://api.mistral.ai/v1",
    chatPath: "/chat/completions",
    model: "mistral-small-4-0-26-03",
    costInPer1M: 0.1,
    costOutPer1M: 0.3,
    authHeader: "Bearer",
    note: "Reliable JSON output, OpenAI-compatible",
  },
  deepseek: {
    providerId: "deepseek",
    displayName: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    chatPath: "/chat/completions",
    model: "deepseek-flash",
    costInPer1M: 0.14,
    costOutPer1M: 0.28,
    authHeader: "Bearer",
    note: "Excellent code/reasoning, OpenAI-compatible",
  },
  qwen: {
    providerId: "qwen",
    displayName: "Qwen (DashScope)",
    baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
    chatPath: "/chat/completions",
    model: "qwen3.8-flash",
    costInPer1M: 0.15,
    costOutPer1M: 0.6,
    authHeader: "Bearer",
    note: "Multilingual, OpenAI-compatible",
  },
  google: {
    providerId: "google",
    displayName: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    chatPath: "/chat/completions",
    model: "gemini-3.1-flash-lite",
    costInPer1M: 0.1,
    costOutPer1M: 0.4,
    costPer1M: 0.5,
    authHeader: "Bearer",
    note: "OpenAI-compatible endpoint, fast, multilingual, reliable JSON",
  },
  openai: {
    providerId: "openai",
    displayName: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    chatPath: "/chat/completions",
    model: "gpt-5.5",
    costInPer1M: 0.15,
    costOutPer1M: 0.6,
    authHeader: "Bearer",
    note: "Reference quality, reliable JSON",
  },
};

// ── Instance State ──────────────────────────────────────────────────────────

let _llmProvider = null;
// ── Runtime failover state (Boss directive 2026-10-19) ─────────────────────
// _llmCandidates is the SAME list startup selection built (primary → cheapest),
// already cost-sorted. On a hard failure we cool one provider down and move to
// the next entry. Deliberately simple: no cross-provider live price polling,
// no per-turn re-selection, no priority re-ranking — those cause churn/fragility.
const _LLM_COOLDOWN_MS = 15 * 60 * 1000;
const _llmCooldown = new Map(); // providerId -> expiresAt (ms)
let _llmCandidates = []; // ordered candidates from scanKeys()
let _llmIndex = 0; // current position in _llmCandidates
let _primaryProvider = null;
let _initialized = false;

// ── Key Detection ───────────────────────────────────────────────────────────

// Single owner for the Z.AI alias table. "zhipu", "z.ai", "zai-coding" and
// "zai_coding" all name the same provider; a Coding Plan key is that same
// provider with a restricted model list (and no embedding endpoint).
const _ZAI_ALIASES = new Set(["zhipu", "z.ai", "zai-coding", "zai_coding"]);

function _normalizeProviderId(raw) {
  const p = String(raw || "")
    .toLowerCase()
    .trim();
  return _ZAI_ALIASES.has(p) ? "zai" : p;
}

function _isCodingPlanKey(raw) {
  const p = String(raw || "")
    .toLowerCase()
    .trim();
  return p === "zai-coding" || p === "zai_coding";
}

function detectProviderFromKey(key, providerField) {
  if (!key) return null;
  if (providerField) return _normalizeProviderId(providerField);
  if (key.startsWith("sk-proj-") || (key.startsWith("sk-") && key.length > 50)) return "openai";
  if (key.startsWith("AIza")) return "google";
  if (key.startsWith("gsk_")) return "groq";
  if (key.startsWith("sk-or-")) return "openrouter";
  return null;
}

// ── Registry-driven economy model (Boss directive 2026-09-12) ───────────────
// The hardcoded model IDs above were snapshots of "cheapest at coding time".
// Resolve the cheapest VISIBLE chat model from the auto-updated OnlyTruth
// workspace registry (same provider). Falls back to the hardcoded snapshot
// only if the registry is unreadable or has no visible chat model.
function resolveRegistryEconomyModel(providerId) {
  try {
    const rl = require("../ai/registry-loader");
    const models = rl
      .getModelsByProvider(providerId)
      .filter((m) => m.uiPlacement?.mainApiSelectable && m.hidden !== true && (m.categories || []).includes("chat"));
    if (models.length === 0) return null;
    const cost = (m) => (m.costIn == null || m.costOut == null ? Infinity : m.costIn + m.costOut);
    models.sort((a, b) => cost(a) - cost(b));
    const pick = models[0];
    return {
      model: pick.modelId,
      costInPer1M: pick.costIn ?? 0,
      costOutPer1M: pick.costOut ?? 0,
      contextWindow: pick.contextWindow ?? null,
      source: "registry",
    };
  } catch (e) {
    return null;
  }
}

// ── scanKeys single-owner decomposition (debt row 5.0, CC50 → <30) ──────────
// Bands extracted verbatim from the former scanKeys monolith; scanKeys is now
// a thin orchestrator. Behaviour unchanged: same logs, same ordering, same
// state writes, same sentinel trail message (w1110).

// Single owner for the empty-config guard: log + reset stale provider state.
function _resetProviderStateOnEmptyKeys() {
  logger.debug("[IntRouter] No API keys found in config");
  // Reset stale state so we don't keep dead provider references
  _llmProvider = null;
  _initialized = true;
}

// Single owner for building one LLM candidate from a config key entry.
// Returns null when the provider is unknown (no candidate to push).
function _buildKeyCandidate(entry, providerId, llmCandidates) {
  if (!LLM_PROVIDERS[providerId]) return null;

  // Single owner for "is this a Coding Plan key" — both tables below need it.
  const isCodingKey = _isCodingPlanKey(entry.provider);
  const { llmEndpoint, chosenModel, regCost } = _resolveKeyModel(entry, providerId, isCodingKey);
  // [P3-76 2026-10-29] Per-KEY cooldown id. All sibling keys of one provider
  // (e.g. Boss's 5 zai-coding keys) used to share providerId as the cooldown
  // key, so ONE 429 cooled the whole family for 15 min and the cascade fell
  // straight to the expensive tail (gpt-5.6-luna) despite healthy keys
  // remaining — exactly what Boss reported. cooldownId is unique per entry;
  // everything else that reads providerId is untouched.
  const siblingIdx = llmCandidates.filter((c) => c.providerId === providerId).length;
  return {
    ...LLM_PROVIDERS[providerId],
    apiKey: entry.key,
    endpoint: llmEndpoint,
    model: chosenModel,
    modelSource: entry.model ? "user-saved" : regCost ? "registry-economy" : "hardcoded-fallback",
    ...(regCost ? { costInPer1M: regCost.costInPer1M, costOutPer1M: regCost.costOutPer1M } : {}),
    cooldownId: providerId + "#" + siblingIdx,
  };
}

// Single owner for "which endpoint + model does this key call" and whether
// registry-economy cost applies. A Coding Plan key may only reach models
// inside the coding subscription: a saved flagship id there returns 429 "no
// resource package", which reads as "no money left" but means "model not in
// your plan". Standard keys honour the saved id.
function _resolveKeyModel(entry, providerId, isCodingKey) {
  const llmEndpoint = isCodingKey
    ? "https://api.z.ai/api/coding/paas/v4"
    : entry.endpoint || LLM_PROVIDERS[providerId].baseUrl;
  // Registry-driven economy model (auto-updated OnlyTruth registry).
  // Same provider, cheapest VISIBLE chat model. entry.model (user-saved
  // selection) wins, then registry economy, then hardcoded snapshot.
  const regEcon = resolveRegistryEconomyModel(providerId);
  const { codingPlanModel } = LLM_PROVIDERS[providerId];
  // Order: saved (plan-legal) -> registry economy -> hardcoded snapshot.
  let chosenModel =
    (isCodingKey ? codingPlanModel : entry.model) ||
    (regEcon ? regEcon.model : null) ||
    entry.model ||
    LLM_PROVIDERS[providerId].model;
  // Saved ids are UI display ids; providers reject them with 400, which the
  // internal chain treated as a silent null and starved fact extraction.
  // Translate to the wire id — coding keys already carry the wire id.
  if (!isCodingKey && typeof normalizeApiModel === "function") {
    try {
      chosenModel = normalizeApiModel(providerId, chosenModel);
    } catch (_) {
      _routerTrail("scanKeys normalizeApiModel — expected fallback, non-fatal", _);
    }
  }
  const regCost = regEcon && regEcon.model === chosenModel ? regEcon : null;
  return { llmEndpoint, chosenModel, regCost };
}

// Selection priority 1: user's primary provider.
function _selectPrimaryProvider(llmCandidates) {
  if (_primaryProvider && llmCandidates.length > 0) {
    // 1st: Try user's primary provider (already has economical model from provider def)
    const primaryMatch = llmCandidates.find((c) => c.providerId === _primaryProvider);
    if (primaryMatch) {
      logger.debug(
        `[IntRouter] LLM: user's primary provider (${primaryMatch.displayName} / ${primaryMatch.model}) selected`,
      );
      return primaryMatch;
    }
  }
  return null;
}

// Selection priority 2: cheapest across all saved keys.
function _selectCheapestCandidate(llmCandidates) {
  const selectedLLM = llmCandidates[0] || null;
  if (selectedLLM) {
    logger.debug(`[IntRouter] LLM: cheapest available (${selectedLLM.displayName} / ${selectedLLM.model}) selected`);
  }
  return selectedLLM;
}

// Single owner for failover bookkeeping + final state commit.
function _commitProviderSelection(selectedLLM, llmCandidates) {
  _llmProvider = selectedLLM;
  // Failover bookkeeping: remember the full ordered list + where we are in it.
  _llmCandidates = Array.isArray(llmCandidates) ? llmCandidates : [];
  _llmIndex = Math.max(
    0,
    _llmCandidates.findIndex((c) => c === selectedLLM),
  );
  _llmCooldown.clear(); // fresh scan = fresh start
  _initialized = true;

  if (_llmProvider) {
    logger.debug(
      `[IntRouter] LLM provider: ${_llmProvider.displayName} (${_llmProvider.model}, $${_llmProvider.costInPer1M}/1M in)`,
    );
  } else {
    logger.debug("[IntRouter] No LLM provider — regex fallback only");
  }
}

function scanKeys(apiKeys, primaryProvider) {
  if (!Array.isArray(apiKeys) || apiKeys.length === 0) {
    _resetProviderStateOnEmptyKeys();
    return;
  }

  // Normalize primary provider id (handles "zai-coding" → "zai", etc.)
  _primaryProvider = primaryProvider ? _normalizeProviderId(primaryProvider) : null;

  const llmCandidates = [];

  for (const entry of apiKeys) {
    if (!entry || !entry.key) continue;
    const providerId = detectProviderFromKey(entry.key, entry.provider);
    if (!providerId) continue;
    const candidate = _buildKeyCandidate(entry, providerId, llmCandidates);
    if (candidate) llmCandidates.push(candidate);
  }

  // LLM Selection Priority (Boss's requirement):
  // 1. User's PRIMARY provider with a more economical model (if cheaper variant exists)
  // 2. Other saved keys sorted by cost (most economical first)
  // 3. User's primary chat key as-is (fallback)
  llmCandidates.sort((a, b) => a.costInPer1M + a.costOutPer1M - (b.costInPer1M + b.costOutPer1M));

  let selectedLLM = _selectPrimaryProvider(llmCandidates);
  if (!selectedLLM) {
    // 2nd: Cheapest across all saved keys
    selectedLLM = _selectCheapestCandidate(llmCandidates);
  }
  _commitProviderSelection(selectedLLM, llmCandidates);
}

// ── Extraction heartbeat (2026-09-18) ─────────────────────────────────────
// The fact-extraction pipeline starved silently for 25 days (8/24-9/18) when
// a stale model id got 400 every turn. Now the summarizer reports each
// successful extraction and any consumer (health check / startup banner)
// can ask: "has extraction produced anything in the last N days?"
let _lastExtractionOk = 0; // ms epoch of last successful enrichment

// 2026-09-18 (Brian): persist the heartbeat timestamp so a restart doesn't
// fake-reset extraction health (starvation was invisible for 25 days partly
// because nothing remembered when extraction last worked).
function _extractionStateFile() {
  try {
    return getPath("extractionHeartbeat", "");
  } catch (_) {
    return null;
  }
}

function _loadExtractionHeartbeat() {
  try {
    const f = _extractionStateFile();
    if (!f || !fs.existsSync(f)) return;
    const ms = parseInt(fs.readFileSync(f, "utf8").trim(), 10);
    if (Number.isFinite(ms) && ms > _lastExtractionOk) {
      _lastExtractionOk = ms;
    }
  } catch (_) {
    _routerTrail("heartbeat load — state file unreadable, in-memory only, non-fatal", _);
  }
}

function _saveExtractionHeartbeat() {
  try {
    const f = _extractionStateFile();
    if (!f) return;
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, String(_lastExtractionOk), "utf8");
  } catch (_) {
    _routerTrail("heartbeat save — best-effort persistence", _);
  }
}

function reportExtractionSuccess() {
  _lastExtractionOk = Date.now();
  _saveExtractionHeartbeat();
}

function getExtractionHealth(maxSilenceDays = 3) {
  _loadExtractionHeartbeat(); // 2026-09-18: restore across restarts
  if (!_initialized) return { healthy: false, reason: "router-not-initialized" };
  if (!_llmProvider) return { healthy: false, reason: "no-llm-provider" };
  if (!_lastExtractionOk) return { healthy: null, reason: "no-extraction-yet-since-boot" };
  const silentMs = Date.now() - _lastExtractionOk;
  const silentDays = silentMs / 86400000;
  if (silentDays > maxSilenceDays) {
    return { healthy: false, reason: "extraction-silent", silentDays: Math.floor(silentDays) };
  }
  return { healthy: true, silentDays: 0 };
}

// Both accessors now auto-skip a cooled-down provider so a stale key can never
// keep being handed out to internal services between explicit failure reports.
function getCheapestLLM() {
  return _activeLLM();
}
function getPreferredLLM() {
  return _activeLLM();
} // Preferred (primary → cheap → fallback) — clearer name
function initializeFromConfig(userDataPath) {
  const configPaths = [getPath("config", userDataPath), getPath("legacyRootConfig", userDataPath)];

  for (const cfgPath of configPaths) {
    if (!fs.existsSync(cfgPath)) continue;
    try {
      const raw = fs.readFileSync(cfgPath, "utf8");
      const cfg = JSON.parse(raw);
      let apiKeys = (cfg.apiKeys || []).filter((k) => k && k.key && !k._locked);

      // 2026-09-12: try file-keyring fallback for per-key encrypted entries
      // BEFORE the (mostly-unset) cfg._encrypted top-level flag blocks the
      // decrypt path. SSH agents otherwise starve the internal router.
      try {
        const fileKeyring = require("../runtime/file-keyring");
        apiKeys = apiKeys
          .map((k) => {
            if (k._encrypted && k.key && !k.key.startsWith("yoyfs1|")) {
              // Keychain ciphertext — only desktop sessions can decrypt
              try {
                const { safeStorage } = require("electron");
                if (safeStorage?.isEncryptionAvailable()) {
                  k.key = safeStorage.decryptString(Buffer.from(k.key, "base64"));
                }
              } catch (e) {
                _routerTrail("keychain decrypt — optional, safe to ignore", e);
              }
            } else if (k.key && k.key.startsWith("yoyfs1|")) {
              const plain = fileKeyring.decryptString(k.key, userDataPath);
              if (plain) k.key = plain;
            }
            return k;
          })
          .filter((k) => k && k.key);
      } catch (e) {
        _routerTrail("file-keyring unavailable — optional, non-fatal", e);
      }

      scanKeys(apiKeys, apiKeys.length > 0 ? apiKeys[0].provider || null : null);
      return;
    } catch (e) {
      logger.debug(`[IntRouter] Config read error: ${e.message}`);
    }
  }

  _initialized = true;
  logger.debug("[IntRouter] No config file found");
}

// ── Runtime LLM Failover (Boss directive 2026-10-19) ───────────────────────
// Problem this solves: _llmProvider was chosen once at startup and never
// rotated. If that key ran out of credit mid-session, every internal service
// (summarizer, fact extraction, topic detection, reflection) failed silently.
//
// Design constraints from Boss (deliberate anti-complexity):
//   • Use the user's own saved providers only — never force a vendor.
//   • Prefer their primary provider's cheapest sufficient model.
//   • If it dies, fall back to their next saved provider's cheapest model.
//   • No live price comparison across providers (too fragile / too much churn).

/** Hard failures worth rotating away from (auth / billing / quota). */
function _isHardLLMFailure(errMsg) {
  if (!errMsg) return true; // unknown failure — assume it needs rotation
  return /(401|402|403|429|quota|insufficient|balance|credit|exhaust|invalid[_ -]?api[_ -]?key|unauthor|expired|no resource package)/i.test(
    String(errMsg),
  );
}

/** Drop expired cooldowns. Cheap — at most a handful of entries. */
function _pruneCooldowns() {
  const now = Date.now();
  for (const [id, exp] of _llmCooldown) {
    if (exp <= now) _llmCooldown.delete(id);
  }
}

/**
 * Next usable LLM candidate after the current one, skipping cooled providers.
 * Returns the current provider if literally everything is cooling down.
 */
function getNextLLMProvider() {
  _pruneCooldowns();
  if (!_llmCandidates.length) return _llmProvider;
  const start = _llmIndex;
  for (let step = 1; step <= _llmCandidates.length; step++) {
    const idx = (start + step) % _llmCandidates.length;
    const cand = _llmCandidates[idx];
    if (cand && !_llmCooldown.has(cand.cooldownId || cand.providerId)) {
      _llmIndex = idx;
      _llmProvider = cand;
      logger.info?.(`[IntRouter] LLM failover → ${cand.displayName} / ${cand.model}`);
      return cand;
    }
  }
  return _llmProvider; // everything cooling — stay put, caller will log
}

/**
 * Report a failed internal LLM call. Rotates only on hard failures.
 * @returns the provider to retry with (may be unchanged for transient errors)
 */
function reportLLMFailure(providerId, errMsg) {
  // [P3-76] callers pass the candidate's cooldownId when available (per-KEY);
  // legacy callers still pass a bare providerId (cools every sibling — old
  // behaviour preserved for them).
  const id = providerId || (_llmProvider && (_llmProvider.cooldownId || _llmProvider.providerId));
  if (!id) return null;
  if (!_isHardLLMFailure(errMsg)) return _llmProvider;
  // [2026-12-05] A stated reset time beats our fixed window: "…after 2026-12-07 20:51:27" is two days, not 15 min.
  let _until = Date.now() + _LLM_COOLDOWN_MS;
  let _why = "15min";
  try {
    const { parseQuotaResetMs } = require("../runtime/sdk/quota-reset-parse");
    const _stated = parseQuotaResetMs(errMsg);
    if (_stated > _until) {
      _until = _stated;
      _why = "until the provider's stated reset";
    }
  } catch (e) {
    // best-effort: the parser is pure and total, so this is unreachable in practice — but the fixed window is the
    // safe answer if it ever fires, and the census must see an accounting call rather than an empty catch.
    logger.debug?.("[IntRouter] quota-reset parse failed, keeping the fixed cooldown: " + ((e && e.message) || e));
  }
  _llmCooldown.set(id, _until);
  logger.warn?.(`[IntRouter] LLM ${id} cooled ${_why} — ${String(errMsg).slice(0, 140)}`);
  return getNextLLMProvider();
}

/** Report a successful internal LLM call — clears that provider's cooldown. */
function reportLLMSuccess(providerId) {
  const id = providerId || (_llmProvider && _llmProvider.providerId);
  if (id && _llmCooldown.delete(id)) {
    logger.info?.(`[IntRouter] LLM ${id} recovered — cooldown cleared`);
  }
}

/** Current provider, auto-rotating away if it is cooling down. */
function _activeLLM() {
  if (!_llmProvider) return null;
  _pruneCooldowns();
  if (!_llmCooldown.has(_llmProvider.cooldownId || _llmProvider.providerId)) return _llmProvider;
  return getNextLLMProvider();
}

/** Diagnostics for health checks / settings UI. */
function getLLMFailoverState() {
  _pruneCooldowns();
  return {
    current: _llmProvider ? { providerId: _llmProvider.providerId, model: _llmProvider.model } : null,
    candidates: _llmCandidates.map((c) => ({ providerId: c.providerId, model: c.model })),
    cooling: Array.from(_llmCooldown.keys()),
    index: _llmIndex,
  };
}

module.exports = {
  reportExtractionSuccess,
  getExtractionHealth,

  LLM_PROVIDERS,
  scanKeys,

  getCheapestLLM,
  getPreferredLLM,

  initializeFromConfig,

  detectProviderFromKey,
};

// Runtime failover (Boss directive 2026-10-19)
module.exports.reportLLMFailure = reportLLMFailure;
module.exports.reportLLMSuccess = reportLLMSuccess;
module.exports.getLLMFailoverState = getLLMFailoverState;
