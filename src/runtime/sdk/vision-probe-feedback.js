"use strict";
/**
 * vision-probe-feedback.js - Vision runtime probe feedback
 *
 * Extracted verbatim from src/runtime/sdk/agent.js L2574-2590 (AME C333).
 * No behaviour change: same guard, same markNonVision side effect, same
 * hasImages predicate, same user-facing text, same response shape.
 *
 * WHY THIS EXISTS (original comment preserved inline below):
 * If the API rejected because the model can't handle image content, mark it
 * as non-vision in the cache and give a helpful error message.
 *
 * CONTRACT: returns a response object when the failure is a vision-capability
 * rejection on an image-bearing request; returns null otherwise so the caller
 * falls through to its normal error path. markNonVision() fires only on the
 * rejection path, exactly as before.
 */

function buildVisionRejectionResponse({ visionDetector, e, attachments, provider, modelName, toolsUsed, thinkText }) {
  // ── Vision runtime probe feedback ─────────────────────────────────
  // If the API rejected because the model can't handle image content,
  // mark it as non-vision in the cache and give a helpful error message.
  if (visionDetector.isVisionRejectionError(e) && attachments.length > 0) {
    visionDetector.markNonVision(provider, modelName);
    const hasImages = attachments.some((a) => a.type === "image" || (a.mimeType || "").startsWith("image/"));
    if (hasImages) {
      return {
        content: `📷 I received your image attachment but my current AI model (${provider}/${modelName}) doesn't support image viewing. I've noted this and will use text-only mode next time.\\n\\nCould you describe what's in the image, or switch to a vision-capable model (like GPT-4o or Claude) in Settings?`,
        provider,
        model: modelName,
        toolsUsed,
        thinking: thinkText,
        attachments: [],
      };
    }
  }
  return null;
}

module.exports = { buildVisionRejectionResponse };
