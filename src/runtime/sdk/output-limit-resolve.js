"use strict";
/**
 * Registry-driven OUTPUT LIMIT resolution.
 *
 * [AME C336] Extracted VERBATIM from agent.js L1595-1629 (zero behaviour change).
 * Resolves `maxOutputTokens` from the model registry and delegates the
 * context-window clamp to ./output-cap-clamp.js (AME C335).
 *
 * Contract is byte-for-byte identical to the previous inline block:
 *   registry value present  -> use it exactly
 *   registry value missing  -> fall back to 65536
 *   anything throws         -> return 65536
 * Callers own `streamArgs`; this function only returns the number.
 */

function resolveOutputLimit({
  registryLoader,
  modelName,
  model,
  contextWindow,
  effectiveSystemPrompt,
  allMessages,
  tools,
  logger,
}) {
  // ── Output limit: registry-driven, passed as `maxOutputTokens` ─────
  // 2026-09-13 FIX: AI SDK v6 (installed 6.0.141) REMOVED `maxTokens` — only
  // `maxOutputTokens` is honoured. We had been setting `maxTokens`, which the SDK
  // silently ignored, so every provider fell back to its own default output cap
  // → mid-sentence cut-offs after large tool results.
  //
  // Limit policy (revised 2026-09-13): use the model's TRUE registry limit.
  // The old "floor everything to 65536" rule becomes unsafe the moment the param
  // is actually honoured: 46 of 85 chat-visible models have a real cap BELOW 65536
  // (gpt-5.4 = 16K, claude-haiku-4.5 = 8K, command-a = 4K, MiniMax = 4K …) and
  // providers reject over-limit values with HTTP 400.
  //   registry value present → use it exactly
  //   registry value missing → fall back to 65536
  //   Image/audio/embedding models never reach this branch.
  try {
    const regEntry = registryLoader.findModel(modelName || model);
    const regMax = regEntry?.maxOutput || 0;
    const FALLBACK_OUTPUT = 65536; // used ONLY when registry has no value
    let _outCap = regMax > 0 ? regMax : FALLBACK_OUTPUT;

    // ── OUTPUT CAP CLAMP vs CONTEXT WINDOW (ROOT CAUSE FIX 2026-09-19) ──
    // [AME C335] Extracted VERBATIM to ./output-cap-clamp.js (zero behaviour change).
    _outCap = require("./output-cap-clamp").clampOutputCap({
      _outCap,
      contextWindow,
      effectiveSystemPrompt,
      allMessages,
      tools,
      logger,
    });

    logger.debug(`[SDK:Agent] maxOutputTokens=${_outCap} (registry: ${regMax || "missing"})`);
    return _outCap;
  } catch (_e) {
    return 65536; // fallback if registry lookup fails
  }
}

module.exports = { resolveOutputLimit };
