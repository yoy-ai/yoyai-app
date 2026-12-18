// [AME C641] selectInternalModel family - extracted byte-verbatim from providers.js L621-696
// Deps (selectModel, createProviderInstance) injected via _wire() by providers.js - no circular require.
// logger required directly (same dir-depth as providers.js, stateless).
const logger = require("../logger.js");

let selectModel = null;
let createProviderInstance = null;

function _wire(deps) {
  selectModel = deps.selectModel;
  createProviderInstance = deps.createProviderInstance;
}

// [beat0847] single owner: resolve the provider id from a selectModel result.
function _resolveProvider(selected) {
  var provider = "";
  if (selected.selectedEntry) provider = selected.selectedEntry.provider || "";
  if (!provider) provider = selected.provider || "";
  return provider;
}

// [beat0847] single owner: economy-model search over the registry (verbatim
// relocation from selectInternalModel; returns null when the registry is
// unusable OR no cheaper chat model exists — caller keeps the primary pick).
function _pickEconomyModelId(provider) {
  try {
    var registryLoader = require("../../ai/registry-loader");
    // [econfix 2026-11-29] registry-loader never exported getRegistryClient — the
    // old call threw TypeError, the catch below swallowed it, and the economy
    // override silently never applied (live evidence: Mini1 keep-alive log
    // "economy-model lookup failed: registryLoader.getRegistryClient is not a
    // function"). Call the real API directly; the optional-fn guard keeps the
    // same [] fallback shape.
    var models = registryLoader.getModelsByProvider ? registryLoader.getModelsByProvider(provider) : [];
    var economy = null;
    for (var i = 0; i < models.length; i++) {
      if (models[i].chatRole === "economy") {
        economy = models[i];
        break;
      }
    }
    if (economy) {
      return economy.modelId || economy.model;
    }
    if (models.length > 0) {
      var chatModels = [];
      for (var j = 0; j < models.length; j++) {
        if (models[j].chatRole !== "not-chat" && models[j].chatRole !== "specialized") {
          chatModels.push(models[j]);
        }
      }
      if (chatModels.length > 1) {
        var cheapest = chatModels[0];
        for (var k = 1; k < chatModels.length; k++) {
          var curCost = (chatModels[k].costIn || 0) + (chatModels[k].costOut || 0);
          var minCost = (cheapest.costIn || 0) + (cheapest.costOut || 0);
          if (curCost < minCost) cheapest = chatModels[k];
        }
        return cheapest.modelId || cheapest.model;
      }
    }
  } catch (e) {
    // verbatim semantics: registry failure => no economy override — but leave one bounded trail line,
    // so a registry error is diagnosable instead of invisible.
    logger.debug("[SDK:Providers] economy-model lookup failed: " + (e && e.message ? e.message : e));
  }
  return null;
}

// [beat0847] single owner: instantiate + wrap the economy selection (verbatim
// relocation; returns null on any failure — caller keeps the primary pick).
function _buildEconomySelection(selected, provider, economyModelId) {
  try {
    var apiKey = selected.selectedEntry ? selected.selectedEntry.key : "";
    var model = createProviderInstance(provider, apiKey)(economyModelId);
    if (model) {
      logger.debug("[SDK:Providers] Internal task -> " + provider + "/" + economyModelId + " (economy)");
      return Object.assign({}, selected, {
        model: model,
        modelName: economyModelId,
        label: provider + "/" + economyModelId + " (economy)",
        isEconomyModel: true,
      });
    }
  } catch (e) {
    // WHY: an economy-pick failure must leave one bounded trail line, not be
    // silent — the primary selection is still returned unchanged below.
    logger.warn("[SDK:Providers] economy-pick failed for " + provider + ": " + (e && e.message ? e.message : e));
  }
  return null;
}

/**
 * selectInternalModel - same provider + key as primary chat, but picks the
 * ECONOMY model from that provider for internal tasks (memory, summaries,
 * lessons, titles, quality-gate, etc).
 *
 * Boss Directive (Aug 2026): Internal generative services should use the
 * user's main API key but an economical model from the SAME provider.
 */
function selectInternalModel(config) {
  if (!config) config = {};
  var selected = selectModel(config);
  if (!selected) return null;

  var provider = _resolveProvider(selected);
  if (!provider) return selected;

  var economyModelId = _pickEconomyModelId(provider);
  if (!economyModelId || economyModelId === selected.modelName) {
    return selected;
  }

  var result = _buildEconomySelection(selected, provider, economyModelId);
  return result || selected;
}

module.exports = { selectInternalModel, _wire };
