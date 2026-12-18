// model-supports-vision.js — extracted from agent.js _modelSupportsVision (AME C257 knife-AA).
// Vision is a MODEL-level property (registry-first). Pure function, direct requires (C252 idiom).
const visionDetector = require("../../ai/vision-detector");
const registryLoader = require("../../ai/registry-loader");
const { hasCapability } = registryLoader; // Phase 1: vision capability check
const logger = require("../logger");

function modelSupportsVision(model, provider, modelName) {
  const lookupId = modelName || model || "";
  // vision-detector is REGISTRY-FIRST: it asks registry-loader for the
  // authoritative per-model verdict before applying any provider heuristic.
  // Vision is a MODEL-level property (deepseek-v4.1-flash has vision;
  // deepseek-v4 / deepseek-v4-pro do not), so a provider name must never
  // decide this on its own. ai-model-registry.json is the ONLY TRUTH.
  const detected = visionDetector.detect(provider, lookupId);
  // Belt-and-braces: registry confirmation upgrades an uncertain detection.
  if (detected !== false) {
    try {
      if (lookupId && hasCapability(lookupId, "visionChat")) return true;
    } catch (e) {
      console.debug("[model-vision] swallowed:", e && e.message);
      /* fall through */
    }
  }
  logger.debug(`[SDK:Agent] Vision auto-detect: ${provider}/${lookupId} → ${detected}`);
  return detected;
}

module.exports = { modelSupportsVision };
