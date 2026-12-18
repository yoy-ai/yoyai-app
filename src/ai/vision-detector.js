/**
 * YOY Vision Capability Detector — REGISTRY-FIRST
 * ─────────────────────────────────────────────────────────────────────────────
 * Determines whether a model can natively read images in a chat turn.
 *
 * ARCHITECTURE — the registry is the ONLY TRUTH:
 *
 *   Layer 1: Empirical runtime probe (24h cache)
 *            — the API actually accepted/rejected an image. Ground truth.
 *   Layer 2: REGISTRY (ai-model-registry.json, via registry-loader)
 *            — the SINGLE SOURCE OF TRUTH. If the registry declares
 *              capabilities.visionChat for this EXACT model, that verdict is
 *              authoritative and overrides every provider-level heuristic.
 *              Vision is a MODEL-level property, NOT a provider-level one
 *              (DeepSeek ships both text-only and vision models).
 *   Layer 3: Heuristic fallback
 *            — ONLY for models the registry does not know about.
 *   Layer 4: Optimistic — let the API decide; runtime probe self-corrects.
 *
 * All routing consumers (agent.js, relay-ai-methods.js, engine.js,
 * specialist-router.js) call detect()/detectAsync() and therefore follow the
 * registry automatically. No consumer should maintain its own provider list.
 *
 * Usage:
 *   const visionDetector = require('./ai/vision-detector');
 *
 *   const supports = visionDetector.detect(provider, model);            // sync
 *   const supports = await visionDetector.detectAsync(provider, model); // async
 *
 * Author: YOY AI  Date: 2026-07-18  (registry-first rework: 2026-09-14)
 */



const fs = require("fs");
const path = require("path");
const os = require("os");
const logger = require("../runtime/logger.js");

// ── Cache ─────────────────────────────────────────────────────────────────────
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const CACHE_FILE = path.join(os.homedir(), ".yoy-vision-cache.json");

/** @type {Map<string, {supports: boolean, checkedAt: number, source: string}>} */
const _cache = new Map();
let _cacheLoaded = false;

// ── Known text-only endpoints (FALLBACK ONLY — registry wins) ───────────────
// These are subscription/PLAN aliases that only serve coding-only models. They
// are consulted ONLY for models the registry does not know about; the registry
// (ai-model-registry.json) is the single source of truth and is checked first.
//
// NOTE: "deepseek" used to be listed here. That was WRONG. DeepSeek ships both
// text-only (deepseek-v4 / deepseek-v4-pro) and vision-capable
// (deepseek-v4.1-flash) models, so vision is a MODEL-level property, never a
// provider-level one. Removing it lets the registry decide per model.
const TEXT_ONLY_PROVIDERS = new Set([
  "zai-coding",
  "qwen-coding",
  "qwen-coding-cn",
  "stepfun-plan",
]);

// ── Heuristic model patterns (Layer 0 — fast pre-check before cache) ──────────
// These are COMMON model names that are well-known to support or NOT support vision.
// This is NOT the primary gate — it's just a fast-path to avoid unnecessary probing.
const KNOWN_VISION_PATTERNS = /gpt-4o|gpt-4\.1|gpt-4\.5|gpt-5\.4|gpt-5\.5|gpt-5|o1|o3|o4|claude-3|claude-4|claude-5|gemini|pixtral|llava|bakllava|cogvlm|internvl|minicpm-v|qwen.*vl|qwen.*vision|deepseek.*vl|phi.*vision|phi-4|llama.*vision|llama.*vl/i;

const KNOWN_TEXT_ONLY_PATTERNS = /coding|coder|code-only|text-only|deepseek-coder|starcoder|codellama|code-\d/i;

// ── Cache I/O ─────────────────────────────────────────────────────────────────
function _loadCache() {
  if (_cacheLoaded) return;
  _cacheLoaded = true;
  try {
    if (fs.existsSync(CACHE_FILE)) {
      const raw = JSON.parse(fs.readFileSync(CACHE_FILE, "utf8"));
      if (raw && typeof raw.entries === "object") {
        const now = Date.now();
        for (const [key, val] of Object.entries(raw.entries)) {
          if (val && typeof val.checkedAt === "number" && now - val.checkedAt < CACHE_TTL_MS) {
            _cache.set(key, val);
          }
        }
        logger.debug(`[VisionDetector] Loaded ${_cache.size} cached entries`);
      }
    }
  } catch (e) {
    logger.debug("[VisionDetector] Cache load failed (non-fatal):", e.message);
  }
}

function _saveCache() {
  try {
    const entries = {};
    for (const [key, val] of _cache) {
      entries[key] = val;
    }
    fs.writeFileSync(CACHE_FILE, JSON.stringify({ entries, savedAt: Date.now() }, null, 2));
  } catch (e) {
    logger.debug("[VisionDetector] Cache save failed (non-fatal):", e.message);
  }
}

function _cacheKey(provider, model) {
  return `${String(provider || "unknown").toLowerCase()}::${String(model || "unknown").toLowerCase()}`;
}

// ── Layer 1: Cache lookup ─────────────────────────────────────────────────────
function _checkCache(provider, model) {
  _loadCache();
  const key = _cacheKey(provider, model);
  const entry = _cache.get(key);
  if (entry) {
    const age = Date.now() - entry.checkedAt;
    if (age < CACHE_TTL_MS) {
      return entry;
    }
    _cache.delete(key); // expired
  }
  return null;
}

function _setCache(provider, model, supports, source) {
  const key = _cacheKey(provider, model);
  const entry = { supports: !!supports, checkedAt: Date.now(), source: source || "unknown" };
  _cache.set(key, entry);
  _saveCache();
  return entry;
}

// ── Layer 0: Fast heuristic (pre-cache, for well-known patterns) ──────────────
function _heuristicCheck(provider, model) {
  const provLower = String(provider || "").toLowerCase();
  const modelStr = String(model || "").toLowerCase();

  // Coding-only endpoints are always text-only
  if (TEXT_ONLY_PROVIDERS.has(provLower)) {
    return { supports: false, source: "text-only-endpoint", confidence: "high" };
  }

  // Known vision model patterns
  if (KNOWN_VISION_PATTERNS.test(modelStr) && !KNOWN_TEXT_ONLY_PATTERNS.test(modelStr)) {
    return { supports: true, source: "pattern-match", confidence: "medium" };
  }

  // Known text-only model patterns
  if (KNOWN_TEXT_ONLY_PATTERNS.test(modelStr)) {
    return { supports: false, source: "pattern-match", confidence: "medium" };
  }

  return null; // unknown — fall through to other layers
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Registry verdict — the SINGLE SOURCE OF TRUTH for model capabilities.
 * Lazily requires registry-loader (which has no dependency back on this module,
 * so there is no cycle) and asks for a tri-state answer.
 *
 * @returns {boolean|null} true/false when the registry declares it, null if unknown
 */
function _registryVision(model) {
  try {
    const rl = require("./registry-loader");
    if (!rl || typeof rl.getVisionSupport !== "function") return null;
    return rl.getVisionSupport(model);
  } catch (_) {
    return null;
  }
}

/**
 * Synchronous detection — REGISTRY-FIRST.
 *
 * Order of authority:
 *   1. Empirical runtime-probe cache (the API actually accepted/rejected an
 *      image) — ground truth, wins over everything.
 *   2. REGISTRY (ai-model-registry.json) — the single source of truth. When the
 *      registry declares visionChat for this EXACT model it is authoritative,
 *      overriding provider-level heuristics.
 *   3. Non-empirical cache (heuristic-derived).
 *   4. Heuristic fallback (only for models the registry does not know).
 *   5. Optimistic default — let the API decide; runtime probe self-corrects.
 *
 * @param {string} provider - e.g. "openai", "zai-coding", "deepseek"
 * @param {string} model - e.g. "gpt-4o", "glm-5.2", "deepseek-v4.1-flash"
 * @returns {boolean} true if vision is supported
 */
function detect(provider, model) {
  const modelStr = model || "";

  // 1. Empirical runtime-probe result — ground truth.
  const cached = _checkCache(provider, model);
  if (cached && cached.source === "runtime-probe") return cached.supports;

  // 2. REGISTRY — single source of truth (model-level, not provider-level).
  const registryVerdict = _registryVision(modelStr);
  if (registryVerdict !== null) return registryVerdict;

  // 3. Non-empirical cache.
  if (cached) return cached.supports;

  // 4. Heuristic fallback — models unknown to the registry.
  const heuristic = _heuristicCheck(provider, model);
  if (heuristic) {
    if (heuristic.confidence === "high") {
      _setCache(provider, model, heuristic.supports, heuristic.source);
    }
    return heuristic.supports;
  }

  // 5. Optimistic (let the API decide).
  // Instead of maintaining a provider list, assume vision works and let the
  // runtime probe correct it if the endpoint rejects the image.
  return true;
}

/**
 * Async detection — may probe the endpoint for capabilities.
 * Use when you have API credentials and can afford an async call.
 *
 * @param {string} provider
 * @param {string} model
 * @param {{endpoint?: string, apiKey?: string}} [opts]
 * @returns {Promise<boolean>}
 */
async function detectAsync(provider, model, opts = {}) {
  const modelStr = model || "";

  // 0. REGISTRY — single source of truth (model-level).
  const registryVerdict = _registryVision(modelStr);
  if (registryVerdict !== null) return registryVerdict;

  // 1. Cache
  const cached = _checkCache(provider, model);
  if (cached) return cached.supports;

  // 2. High-confidence heuristic
  const heuristic = _heuristicCheck(provider, model);
  if (heuristic && heuristic.confidence === "high") {
    _setCache(provider, model, heuristic.supports, heuristic.source);
    return heuristic.supports;
  }

  // 3. Probe/oracle lookup via model-probe (models unknown to the registry)
  try {
    const modelProbe = require("./model-probe");
    const caps = await modelProbe.lookupRegistry(model);
    if (caps && typeof caps.visionSupport === "boolean") {
      _setCache(provider, model, caps.visionSupport, "registry");
      return caps.visionSupport;
    }
  } catch (e) {
    // model-probe not available — continue (bounded trail; fall through to heuristic)
    logger.debug("[VisionDetector] model-probe lookup failed (non-fatal):", e.message);
  }

  // Layer 0: Medium-confidence heuristic
  if (heuristic) {
    _setCache(provider, model, heuristic.supports, heuristic.source);
    return heuristic.supports;
  }

  // Default: optimistic
  return true;
}

/**
 * Called when an API call with image content is rejected.
 * This is the runtime probe feedback — cache the model as non-vision.
 *
 * @param {string} provider
 * @param {string} model
 */
function markNonVision(provider, model) {
  _setCache(provider, model, false, "runtime-probe");
  logger.debug(`[VisionDetector] ⚠️ Marked ${provider}/${model} as NON-VISION (runtime probe)`);
}

/**
 * Called when an API call with image content succeeds.
 * Caches the model as vision-capable for faster future calls.
 *
 * @param {string} provider
 * @param {string} model
 */
function markVisionCapable(provider, model) {
  const cached = _checkCache(provider, model);
  if (!cached?.supports) {
    _setCache(provider, model, true, "runtime-success");
    logger.debug(`[VisionDetector] ✅ Marked ${provider}/${model} as VISION-CAPABLE (runtime success)`);
  }
}

/**
 * Check if an API error indicates vision/multimodal is not supported.
 *
 * @param {Error} error
 * @returns {boolean} true if the error is a vision/modality rejection
 */
function isVisionRejectionError(error) {
  if (!error) return false;
  const msg = String(error.message || error).toLowerCase();
  return (
    msg.includes("messages.content.type is invalid") ||
    msg.includes("image") && msg.includes("not supported") ||
    msg.includes("multimodal") && msg.includes("not supported") ||
    msg.includes("content type") && msg.includes("invalid") ||
    msg.includes("does not support") && msg.includes("image") ||
    msg.includes("modality") && msg.includes("not") ||
    msg.includes("unexpected content type") ||
    msg.includes("image_url") && msg.includes("not") ||
    msg.includes("expected text") && msg.includes("got")
  );
}

/**
 * Get cache stats for debugging
 */
function getStats() {
  _loadCache();
  let visionCount = 0;
  let textOnlyCount = 0;
  for (const val of _cache.values()) {
    if (val.supports) visionCount++;
    else textOnlyCount++;
  }
  return {
    totalCached: _cache.size,
    visionCapable: visionCount,
    textOnly: textOnlyCount,
    cacheFile: CACHE_FILE,
  };
}

/**
 * Clear all cached entries (for testing/debugging)
 */
function clearCache() {
  _cache.clear();
  try {
    fs.unlinkSync(CACHE_FILE);
  } catch (e) {
    // No cache file (or not removable) is a benign state — bounded trail only.
    logger.debug("[VisionDetector] Cache file clear failed (non-fatal):", e.message);
  }
}

module.exports = {
  detect,
  detectAsync,
  markNonVision,
  isVisionRejectionError,
  getStats,
  clearCache,
 };
