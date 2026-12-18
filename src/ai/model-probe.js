/**
 * YOY Model Probe — Auto-Capability Discovery
 * ─────────────────────────────────────────────────────────────────────────────
 * Automatically discovers context window, output limits, modalities, and tool
 * support from API endpoints — no hardcoded registry entries needed.
 *
 * PRIORITY CHAIN (highest wins):
 *   1. YOY Model Registry  — built-in capability data for known models
 *   2. Endpoint /v1/models — provider-specific metadata fields
 *   3. Ollama /api/show    — native API, exact llama.context_length
 *   4. Pattern matching    — family name heuristics (last resort)
 *
 * KEY INSIGHT:
 *   Most providers return sparse /v1/models data (id only).
 *   YOY's built-in registry provides rich metadata for known models.
 *   Unknown models fall back to endpoint probing and pattern matching.
 *
 * Usage:
 *   const probe = require('./model-probe');
 *
 *   // Probe a custom endpoint on key add:
 *   const result = await probe.probeEndpoint({ endpoint, apiKey, modelId });
 *   // → { contextWindow: 202752, outputLimit: 65535, visionSupport: false, ... }
 *
 *   // Cross-reference against model oracle:
 *   const caps = await probe.lookupRegistry('glm-5.1');
 *   // → { contextWindow: 202752, ... } or null
 *
 * Author: Charles Hill  Date: 2026-04-17
 */

// biome-ignore lint/suspicious/noRedundantUseStrict: CJS module loaded via require() — not auto-strict like ESM
"use strict";

const path = require("path");
const fs = require("fs");
const os = require("os");
const logger = require("../runtime/logger.js");
function _probeTrail(tag, err) {
  logger.debug(`[ModelProbe] ${tag}:`, String(err?.message || err).slice(0, 200));
}

// ── Oracle cache ──────────────────────────────────────────────────────────────
const ORACLE_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24h
let _oracleCachePromise = null; // in-flight fetch promise (dedup parallel calls)
let _oracleData = null; // { fetchedAt: number, models: Map<normalizedId, caps> }

// ── Field name synonyms across different server implementations ───────────────
// Each server uses different field names for the same concept. We check all.
const CONTEXT_FIELDS = [
  "context_length", // many custom
  "max_context_length", // some custom
  "max_model_len", // vLLM
  "contextWindow", // some wrappers
  "context_window", // some wrappers
  "num_ctx", // Ollama native (not in OpenAI-compat path)
  "max_tokens", // last resort — some servers put ctx here
  "n_ctx", // llama.cpp raw
];

const OUTPUT_FIELDS = [
  "max_completion_tokens", // some providers
  "max_output_tokens", // some custom
  "max_generated_tokens", // some wrappers
  "max_new_tokens", // HuggingFace TGI
  "max_tokens", // generic
];

// ── Normalize a model ID for fuzzy matching ───────────────────────────────────
function _normalizeId(id) {
  return String(id || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, ""); // strip dashes, slashes, dots, spaces
}

// ── Extract a numeric value from an object by trying multiple field names ─────
function _extractNum(obj, fields) {
  if (!obj || typeof obj !== "object") return null;
  for (const f of fields) {
    const v = obj[f];
    if (typeof v === "number" && v > 0) return v;
    if (typeof v === "string" && /^\d+$/.test(v) && Number(v) > 0) return Number(v);
  }
  return null;
}

// ── Map architecture modalities → YOY capabilities ────────────────
function _capabilitiesFromRegistry(orModel) {
  const arch = orModel.architecture || {};
  const inputMods = arch.input_modalities || [];
  const params = orModel.supported_parameters || [];
  const topProv = orModel.top_provider || {};

  const contextWindow = _extractNum(orModel, CONTEXT_FIELDS) || _extractNum(topProv, CONTEXT_FIELDS) || null;
  const outputLimit = _extractNum(topProv, OUTPUT_FIELDS) || _extractNum(orModel, OUTPUT_FIELDS) || null;

  // Infer pricing per million tokens (some providers store per-token)
  const pricingInput = orModel.pricing?.prompt ? Number(orModel.pricing.prompt) * 1e6 : null;
  const pricingOutput = orModel.pricing?.completion ? Number(orModel.pricing.completion) * 1e6 : null;

  return {
    contextWindow,
    outputLimit,
    visionSupport: inputMods.includes("image"),
    audioSupport: inputMods.includes("audio"),
    videoSupport: inputMods.includes("video"),
    pdfSupport: inputMods.includes("file") || inputMods.includes("pdf"),
    toolCalling: params.includes("tools") || params.includes("tool_choice"),
    reasoning: params.includes("reasoning") || params.includes("include_reasoning"),
    structuredOutput: params.includes("structured_outputs") || params.includes("response_format"),
    pricingInputPerM: pricingInput,
    pricingOutputPerM: pricingOutput,
    source: "model-registry",
  };
}

// ── Parse capabilities from a raw /v1/models model object ────────────────────
// Handles: vLLM, LM Studio, text-generation-webui, and most custom servers
function _capabilitiesFromModelEntry(m) {
  if (!m || typeof m !== "object") return null;

  const contextWindow = _extractNum(m, CONTEXT_FIELDS);
  const outputLimit = _extractNum(m, OUTPUT_FIELDS);

  // Some servers nest data under .details, .meta, .config, .spec
  const nested = m.details || m.meta || m.config || m.spec || m.model_info || {};
  const nestedCtx = _extractNum(nested, CONTEXT_FIELDS);
  const nestedOut = _extractNum(nested, OUTPUT_FIELDS);

  const finalCtx = contextWindow || nestedCtx || null;
  const finalOut = outputLimit || nestedOut || null;

  if (!finalCtx) return null; // nothing useful in this entry

  // Detect vision from model name hints when no explicit modality field
  const id = String(m.id || m.name || "").toLowerCase();
  const visionHint =
    /vision|visual|vl\b|vlm|llava|bakllava|minicpm-v|qwen.*vl|cogvlm|internvl|deepseek.*vl|phi.*v|gemini|gpt-4.*v|claude.*v|pixtral/i.test(
      id,
    );

  return {
    contextWindow: finalCtx,
    outputLimit: finalOut,
    visionSupport: visionHint,
    audioSupport: /audio|whisper|speech|voice/i.test(id),
    videoSupport: /video|sora|veo/i.test(id),
    pdfSupport: false, // can't infer from name reliably
    toolCalling: null, // unknown — don't assert
    reasoning: /think|reason|r1|qwq|deepseek.*r|o1|o3|o4/i.test(id),
    source: "endpoint-metadata",
  };
}

// ── Fetch model oracle (cached 24h, no API key required) ─────────────────
async function fetchModelRegistry() {
  const now = Date.now();

  // Memory cache still valid
  if (_oracleData && now - _oracleData.fetchedAt < ORACLE_CACHE_TTL_MS) {
    return _oracleData.models;
  }

  // Deduplicate concurrent fetches
  if (_oracleCachePromise) return _oracleCachePromise;

  _oracleCachePromise = (async () => {
    try {
      // Check disk cache first (survives restarts)
      const cacheFile = path.join(os.homedir(), ".yoy-model-oracle.json");
      if (fs.existsSync(cacheFile)) {
        try {
          const cached = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
          if (cached.fetchedAt && now - cached.fetchedAt < ORACLE_CACHE_TTL_MS) {
            const models = new Map(cached.entries);
            _oracleData = { fetchedAt: cached.fetchedAt, models };
            _oracleCachePromise = null;
            return models;
          }
        } catch (e) {
          if (global.YOY_DEBUG) _probeTrail("oracle cache read failed", e);
        }
      }

      // Oracle fetch removed — YOY uses its own model registry as source of truth.
      // model registry data archived separately for reference only.
      _oracleData = { fetchedAt: now, models: new Map() };
      return new Map();
    } catch (e) {
      console.warn("[ModelProbe] Oracle fetch failed (non-fatal):", e.message);
      return new Map();
    } finally {
      _oracleCachePromise = null;
    }
  })();

  return _oracleCachePromise;
}

// ── Look up a model against the model oracle ────────────────────────────
// Tries exact match, then suffix match, then normalized fuzzy match
async function lookupRegistry(modelId) {
  if (!modelId) return null;
  const oracle = await fetchModelRegistry();
  if (!oracle.size) return null;

  const lower = modelId.toLowerCase();
  const norm = _normalizeId(lower);

  // 1. Exact
  if (oracle.has(lower)) return oracle.get(lower);

  // 2. Strip provider prefix ("openai/gpt-4o" → "gpt-4o")
  const short = lower.includes("/") ? lower.split("/").pop() : lower;
  if (oracle.has(short)) return oracle.get(short);

  // 3. Normalized exact
  if (oracle.has(norm)) return oracle.get(norm);

  // 4. Fuzzy: find shortest oracle entry whose normalized form is a substring
  let best = null;
  let bestLen = Infinity;
  for (const [key, val] of oracle.entries()) {
    const keyNorm = _normalizeId(key);
    if (
      (keyNorm.includes(norm) || norm.includes(keyNorm)) &&
      keyNorm.length < bestLen &&
      keyNorm.length >= 5 // avoid matching "gpt" → "gpt-4" type false positives
    ) {
      best = val;
      bestLen = keyNorm.length;
    }
  }
  return best;
}

// ── Probe helpers (single owners, one job each) ───────────────────────────────

// Strip /chat/completions and /v1 suffixes to get the base URL for probing.
function _normaliseBaseUrl(endpoint) {
  return endpoint
    .replace(/\/chat\/completions\/?$/, "")
    .replace(/\/v1\/?$/, "")
    .replace(/\/$/, "");
}

// Pick our model from a /v1/models list: exact id/name or "provider/model" suffix, else first.
function _findModelEntry(models, modelId) {
  if (!modelId) return models[0];
  return (
    models.find((m) => m.id === modelId || m.name === modelId || String(m.id || "").endsWith("/" + modelId)) ||
    models[0] // fallback to first model
  );
}

// Strategy A owner: GET /v1/models, plus the vLLM single-model detail sub-probe.
async function _probeModelsList({ baseUrl, headers, modelId }) {
  let caps = null;
  try {
    const res = await fetch(`${baseUrl}/v1/models`, {
      headers,
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      const data = await res.json();
      // 200 + {error:...} is not a model list — surface it instead of probing nothing.
      if (data && data.error) throw new Error("ModelProbe: " + String(data.error));
      const models = data.data || data.models || (Array.isArray(data) ? data : []);

      // Find our model in the list
      const target = _findModelEntry(models, modelId);
      if (target) {
        caps = _capabilitiesFromModelEntry(target);
      }

      // Also check if the list endpoint returns a single-model detail endpoint
      // vLLM: GET /v1/models/{model_id}
      if (!caps?.contextWindow && modelId) {
        try {
          const res2 = await fetch(`${baseUrl}/v1/models/${encodeURIComponent(modelId)}`, {
            headers,
            signal: AbortSignal.timeout(5000),
          });
          if (res2.ok) {
            const detail = await res2.json();
            // 200 + {error:...} is not a model-detail payload.
            if (!(detail && detail.error)) {
              caps = _capabilitiesFromModelEntry(detail) || caps;
            }
          }
        } catch (e) {
          if (global.YOY_DEBUG) _probeTrail("model detail probe failed", e);
        }
      }
    }
  } catch (e) {
    _probeTrail("/v1/models probe", e);
  }
  return caps;
}

// Strategy B owner: Ollama /api/show — exact llama.context_length + vision families.
// Ollama's OpenAI-compat /v1/models doesn't include context_length,
// but its native /api/show exposes model_info with exact llama.context_length.
async function _probeOllamaShow({ baseUrl, modelId, currentCaps }) {
  const isOllama =
    baseUrl.includes("localhost:11434") || baseUrl.includes("127.0.0.1:11434") || baseUrl.includes("ollama");
  if (!isOllama || !modelId) return currentCaps;

  try {
    const res = await fetch(`${baseUrl.replace(/\/v1$/, "")}/api/show`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: modelId }),
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      const data = await res.json();
      // 200 + {error:...} is not a model-info payload.
      if (data && data.error) throw new Error("ModelProbe: " + String(data.error));
      const info = data.model_info || {};

      // Extract context length from model architecture fields
      // Ollama uses "{arch}.context_length" e.g. "llama.context_length"
      let ollamaCtx = null;
      for (const [k, v] of Object.entries(info)) {
        if (k.endsWith(".context_length") && typeof v === "number" && v > 0) {
          ollamaCtx = v;
          break;
        }
      }

      // Also check details for parameter_size → vision hint
      const paramSize = data.details?.parameter_size || "";
      const families = data.details?.families || [];
      const hasVision = families.some((f) => /vl|vision|visual|llava/i.test(f));

      if (ollamaCtx) {
        return {
          ...(currentCaps || {}),
          contextWindow: ollamaCtx,
          visionSupport: hasVision || currentCaps?.visionSupport || false,
          source: "ollama-api-show",
        };
      }
    }
  } catch (e) {
    _probeTrail("Ollama /api/show probe", e);
  }
  return currentCaps;
}

// Outcome logging owner: single place for the ✅/⚠️ probe summary trail.
function _logProbeOutcome(modelId, caps) {
  if (caps) {
    logger.debug(
      `[ModelProbe] ✅ ${modelId || "model"} → ctx:${caps.contextWindow?.toLocaleString() || "?"}` +
        ` out:${caps.outputLimit || "?"}` +
        ` vision:${caps.visionSupport}` +
        ` tools:${caps.toolCalling}` +
        ` source:${caps.source}`,
    );
  } else {
    logger.debug(`[ModelProbe] ⚠️  ${modelId || "model"} — no capability data found, using defaults`);
  }
}

// ── Probe a single custom endpoint ───────────────────────────────────────────
// Called when user adds a custom API key. Tries multiple discovery strategies.
async function probeEndpoint({ endpoint, apiKey, modelId, authHeader = "Authorization", authPrefix = "Bearer " }) {
  if (!endpoint) return null;

  const baseUrl = _normaliseBaseUrl(endpoint);
  const headers = {
    "Content-Type": "application/json",
    [authHeader]: authPrefix + (apiKey || ""),
  };

  // ── Strategy A: GET /v1/models ─────────────────────────────────────────────
  let endpointCaps = await _probeModelsList({ baseUrl, headers, modelId });

  // ── Strategy B: Ollama /api/show (if looks like Ollama) ────────────────────
  endpointCaps = await _probeOllamaShow({ baseUrl, modelId, currentCaps: endpointCaps });

  // ── Strategy C: model oracle cross-reference ──────────────────────────
  // If endpoint probe didn't yield context data, try Oracle lookup by model ID
  if (!endpointCaps?.contextWindow && modelId) {
    const oracleCaps = await lookupRegistry(modelId);
    if (oracleCaps?.contextWindow) {
      endpointCaps = { ...(endpointCaps || {}), ...oracleCaps };
    }
  }

  _logProbeOutcome(modelId, endpointCaps);
  return endpointCaps;
}

// ── Probe all standard provider endpoints and enrich existing model data ──────
// Called in fetch-models IPC to extract metadata beyond just model IDs.
// Returns enriched model list with contextWindow + capabilities where available.
function extractProviderMetadata(rawModels, provider) {
  if (!Array.isArray(rawModels)) return [];

  return rawModels.map((m) => {
    const caps = _capabilitiesFromModelEntry(m);
    if (!caps) return m; // pass through unchanged

    return {
      ...m,
      _probed: {
        contextWindow: caps.contextWindow,
        outputLimit: caps.outputLimit,
        visionSupport: caps.visionSupport,
        audioSupport: caps.audioSupport,
        toolCalling: caps.toolCalling,
        reasoning: caps.reasoning,
        source: caps.source,
      },
    };
  });
}

// ── Warm up the oracle cache at startup (non-blocking) ────────────────────────
function warmupOracle() {
  // Fire and forget — don't block startup
  fetchModelRegistry().catch((e) => _probeTrail("registry warmup failed", e));
}

// ── In-process probed limits cache ───────────────────────────────────────────
// Populated by probeEndpoint() and fetch-models IPC handler.
// Read by ContextManager.getContextWindow() as the highest-priority source.
const _probedLimitsCache = new Map();

function setProbedLimits(modelId, limits) {
  if (!modelId || !limits) return;
  const lower = modelId.toLowerCase();
  _probedLimitsCache.set(lower, limits);
  const short = lower.includes("/") ? lower.split("/").pop() : null;
  if (short) _probedLimitsCache.set(short, limits);
}

function getProbedContextWindow(modelId) {
  if (!modelId) return null;
  const lower = modelId.toLowerCase();
  const short = lower.includes("/") ? lower.split("/").pop() : lower;
  const hit = _probedLimitsCache.get(lower) || _probedLimitsCache.get(short);
  return hit?.contextWindow || null;
}

function getProbedLimits(modelId) {
  if (!modelId) return null;
  const lower = modelId.toLowerCase();
  const short = lower.includes("/") ? lower.split("/").pop() : lower;
  return _probedLimitsCache.get(lower) || _probedLimitsCache.get(short) || null;
}

module.exports = {
  probeEndpoint,
  lookupRegistry,
  warmupOracle,
  setProbedLimits,
};
