// registry-default-model.js — registry-driven model lookups for runtime defaults
// [2026-12-24] Replaces hardcoded model literals scattered in the runtime.
// ai-model-registry.json is the ONLY TRUTH. Design rule: **behaviour preserving** —
// a literal that still exists in the registry is kept as-is; only a literal the
// registry has REMOVED (a "dead model") is healed, by picking the newest live
// model of the same family (e.g. claude-sonnet-4-20250514 → claude-sonnet-5-5).
//
// Consumers:
//   • src/chatroom/relay-ai-methods.js  (anthropic default, zai-coding clamp, probe model)
//   • src/runtime/sdk/providers.js      (anthropic / openai factory defaults)

let _loader = null;
let _loaderTried = false;
let _loaderWarned = false;
let _lookupWarned = false;

function _registryLoader() {
  if (_loaderTried) return _loader;
  _loaderTried = true;
  try {
    _loader = require("./registry-loader");
  } catch (_err) {
    _loader = null;
    if (!_loaderWarned) {
      _loaderWarned = true;
      console.warn(
        "[registry-default-model] registry-loader unavailable — caller literals are kept: " +
          (_err && _err.message ? _err.message : String(_err)),
      );
    }
  }
  return _loader;
}

/** Normalise a provider alias to the registry provider key. */
function _providerKey(provider) {
  const p = String(provider || "").toLowerCase();
  if (p === "zai-coding" || p === "zai_coding" || p === "zai") return "zai";
  if (p === "anthropic-claude" || p === "anthropic") return "anthropic";
  if (p === "x-ai" || p === "xai") return "xai";
  if (p === "google" || p === "gemini") return "google";
  if (p === "openai") return "openai";
  return p;
}

function _chatModels(provider) {
  const loader = _registryLoader();
  if (!loader || typeof loader.getModelsByProvider !== "function") return [];
  let models = [];
  try {
    models = loader.getModelsByProvider(_providerKey(provider)) || [];
  } catch (_err) {
    if (!_lookupWarned) {
      _lookupWarned = true;
      console.warn(
        "[registry-default-model] provider lookup failed for " +
          _providerKey(provider) +
          " — keeping caller literal: " +
          (_err && _err.message ? _err.message : String(_err)),
      );
    }
    return [];
  }
  return models.filter((m) => m && m.modelId && Array.isArray(m.categories) && m.categories.includes("chat"));
}

/** True when the model id still exists in the registry (guards dead literals). */
function modelExists(modelId) {
  const loader = _registryLoader();
  if (!loader || typeof loader.findModel !== "function" || !modelId) return false;
  try {
    return !!loader.findModel(modelId);
  } catch (_err) {
    if (!_lookupWarned) {
      _lookupWarned = true;
      console.warn(
        "[registry-default-model] findModel failed for " +
          modelId +
          " — treating as unknown: " +
          (_err && _err.message ? _err.message : String(_err)),
      );
    }
    return false;
  }
}

/** Newest chat model of the same family as `literal` (e.g. claude-sonnet-*). */
function _familySuccessor(provider, literal) {
  const stem = String(literal || "")
    .toLowerCase()
    .split("-")
    .slice(0, 2)
    .join("-");
  if (!stem) return null;
  const matches = _chatModels(provider).filter(
    (m) =>
      String(m.modelId)
        .toLowerCase()
        .startsWith(stem + "-") || m.family === stem,
  );
  if (!matches.length) return null;
  // Newest = the last one the registry lists for that family (registry keeps the
  // family ordered oldest → newest), preferring a chat-usable role.
  const usable = matches.filter((m) => m.chatRole !== "specialized");
  const pool = usable.length ? usable : matches;
  return pool[pool.length - 1].modelId;
}

/**
 * Default chat model for a provider, used only when a caller supplied none.
 * Order: uiPlacement.defaultForCategory → chatRole "primary" → first chat model.
 * @returns {string|null}
 */
function defaultModelFor(provider) {
  const models = _chatModels(provider);
  if (!models.length) return null;
  const flagged = models.find((m) => m.uiPlacement?.defaultForCategory);
  if (flagged) return flagged.modelId;
  const primary = models.find((m) => m.chatRole === "primary");
  if (primary) return primary.modelId;
  return models[0].modelId;
}

/**
 * Cheapest usable chat model for a provider (the "economy" pick).
 * Order: chatRole "economy" → first flash-family chat model → lowest costIn+costOut.
 * @returns {string|null}
 */
function economyModelFor(provider) {
  const models = _chatModels(provider);
  if (!models.length) return null;
  const economy = models.find((m) => m.chatRole === "economy" || /flash/i.test(m.modelId));
  if (economy) return economy.modelId;
  const priced = models
    .filter((m) => typeof m.costIn === "number" || typeof m.costOut === "number")
    .sort((a, b) => (a.costIn || 0) + (a.costOut || 0) - ((b.costIn || 0) + (b.costOut || 0)));
  return priced.length ? priced[0].modelId : models[0].modelId;
}

/**
 * Resolve a legacy literal default WITHOUT changing today's behaviour:
 *   1. literal still alive in the registry  → keep it (no behaviour change)
 *   2. literal was removed                  → same-family successor
 *   3. no family successor                  → provider default model
 *   4. registry unavailable                 → the literal itself (offline safe)
 * @param {string} provider
 * @param {string|null} literal
 * @returns {string} resolved model id
 */
function resolveLegacyDefault(provider, literal) {
  if (literal && modelExists(literal)) return literal;
  const successor = _familySuccessor(provider, literal) || defaultModelFor(provider);
  return successor || literal || "";
}

module.exports = {
  defaultModelFor,
  economyModelFor,
  modelExists,
  resolveLegacyDefault,
};
