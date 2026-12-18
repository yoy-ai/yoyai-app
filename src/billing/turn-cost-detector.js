"use strict";
/**
 * turn-cost-detector.js — PER-TURN COST DETECTION
 * [GapClose OMB-sentinel 2026-12-01] OpenMausBot server/sentinel/detectors/cost.ts
 * pattern: a single turn whose USD cost exceeds a threshold is reported.
 *
 * PHILOSOPHY (aligned with C770 budget threshold alerts):
 *  - Observability ONLY — never gates, never blocks, never retries.
 *  - A turn that burns $X in one shot is a symptom (rabbit-hole, runaway
 *    tool loop, giant context) worth surfacing while the calls continue.
 *
 * COST SOURCE: same registry pricing as token-budget-manager estCostUsd
 * (costIn/costOut per 1M tokens). Registry unavailable => null => no alert.
 *
 * THRESHOLD: env YOY_TURN_COST_THRESHOLD_USD (default 1.0 USD per turn).
 */

const logger = require("../runtime/logger.js");

const DEFAULT_TURN_COST_THRESHOLD_USD = 1.0;

function _thresholdUsd() {
  const env = parseFloat(process.env.YOY_TURN_COST_THRESHOLD_USD);
  return Number.isFinite(env) && env > 0 ? env : DEFAULT_TURN_COST_THRESHOLD_USD;
}

/** USD estimate for one turn via registry pricing; null when unpriced (never throws). */
function estimateTurnCostUsd(_arg) {
  try {
    const { model, inputTokens, outputTokens } = _arg || {};
    const { findModel } = require("../ai/registry-loader");
    const m = findModel(model);
    if (!m || !(m.costIn || m.costOut)) return null;
    const cost = ((inputTokens || 0) / 1e6) * (m.costIn || 0) + ((outputTokens || 0) / 1e6) * (m.costOut || 0);
    return Math.round(cost * 1e6) / 1e6;
  } catch (_) {
    return null; // registry unavailable — same best-effort rule as TBM cost estimate
  }
}

/**
 * Detect a turn whose estimated cost exceeds the threshold.
 * Returns an observation object, or null (cheap turn / unpriced model / error).
 * Never throws — detection failure must not break the pipeline (W50 ratchet).
 */
function detectTurnCost(_arg) {
  try {
    const { model, inputTokens, outputTokens, turnKey, thresholdUsd } = _arg || {};
    const threshold = Number.isFinite(thresholdUsd) && thresholdUsd > 0 ? thresholdUsd : _thresholdUsd();
    const cost = estimateTurnCostUsd({ model, inputTokens, outputTokens });
    if (cost === null || cost <= threshold) return null;
    const observation = {
      kind: "turn-cost",
      model: model || "unknown",
      turnKey: turnKey || null,
      estCostUsd: cost,
      thresholdUsd: threshold,
      inputTokens: inputTokens || 0,
      outputTokens: outputTokens || 0,
      at: new Date().toISOString(),
    };
    logger.warn(
      `[Budget] ⚠️ turn cost $${cost.toFixed(2)} exceeded $${threshold.toFixed(2)} threshold` +
        ` (${model || "unknown"}, in=${inputTokens || 0} out=${outputTokens || 0}) — observability alert, calls continue`,
    );
    return observation;
  } catch (err) {
    logger.warn(`[Budget] turn-cost detection failed (non-fatal): ${err && err.message ? err.message : String(err)}`);
    return null;
  }
}

module.exports = {
  DEFAULT_TURN_COST_THRESHOLD_USD,
  estimateTurnCostUsd,
  detectTurnCost,
};
