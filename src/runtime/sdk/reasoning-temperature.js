"use strict";

/**
 * OpenAI reasoning-model temperature predicate.
 * [AME C364] Extracted VERBATIM from src/runtime/sdk/agent.js L987-988.
 *
 * o1/o3/o4 don't accept `temperature`; gpt-5 is also a reasoning model - same
 * restriction. gpt-6 family (astra) is ALSO a reasoning model - /v1/responses
 * rejects `temperature` with "Unsupported parameter: 'temperature'". The guard
 * widens to ALL o-series + gpt-5..9 so the provider default (1) applies.
 *
 * Behaviour byte-identical to the former inline expression.
 */
function isOSeriesModel(provider, modelName) {
  return provider === "openai" && (/^o\d+/i.test(modelName || "") || /^gpt-[5-9]/i.test(modelName || ""));
}

module.exports = { isOSeriesModel };
