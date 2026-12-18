/**
 * Wire-level image sanitizer [AME C295 — extracted from agent.js _runInner]
 * ROOT CAUSE FIX 2026-08-14 (original history preserved in git).
 * allMessages = [...history, ...dciMemory, current]. The relay sanitizer
 * only wraps the current 2-message turn, so an image_url baked into a PAST
 * history message survives to the provider. A text-only model (deepseek)
 * rejects it with "unknown variant image_url, expected text" (messages[N]).
 * Strip image_url parts from EVERY message when the active model is non-vision.
 */
"use strict";

function sanitizeWireImages({ allMessages, visionSupported, logger, provider, modelName, model }) {
  if (visionSupported) return;
  for (const _m of allMessages) {
    if (_m && Array.isArray(_m.content)) {
      const _hasImage = _m.content.some((_p) => _p && _p.type === "image_url");
      if (_hasImage) {
        _m.content = _m.content
          .filter((_p) => _p && _p.type !== "image_url")
          .map((_p) => (_p && _p.type === "text" ? _p : null))
          .filter(Boolean);
        if (_m.content.length === 0) _m.content = "[Attached image omitted for text-only model]";
        logger.debug(
          "[SDK:Agent] Wire-sanitized image_url from history for text-only " +
            provider +
            "/" +
            (modelName || model),
        );
      }
    }
  }
}

module.exports = { sanitizeWireImages };
