/**
 * capabilities-skills-vision.js — vision-badge repaint owned by the runtime resolver.
 *
 * Seam 3 of the capabilities-skills split (2026-11-28): row 837 added the
 * runtime-owned vision badge, and the host was already at its pinned ceiling
 * (798L). The block lives here as its own owner file; index.html loads it
 * BETWEEN capabilities-skills-health.js and the host, so all four scripts share
 * one lexical scope and the host consumes these helpers like the data tables.
 *
 * DISPLAY ONLY — this seam never blocks a render and never throws out.
 */
// [LAUNCH-READINESS row 837] Runtime-provider label map. The runtime owner
// (detectVisionProvider) answers with provider ids like "zhipu"/"google"/"openai";
// the renderer must render the answer, not its own key-scan guess.
const SK_VISION_RUNTIME_LABELS = {
  zhipu: "Z.AI",
  zai: "Z.AI",
  google: "Google",
  openai: "OpenAI",
  anthropic: "Anthropic",
};

// Log-once guard: a display aid must never spam the console for every badge paint.
let skVisionWarned = false;

// [LAUNCH-READINESS row 837] Vision badge repaint from the RUNTIME owner.
// The badge must claim exactly what the real vision path would resolve, or an
// honest non-green when the runtime answers "nothing can serve vision".
// DISPLAY ONLY — never blocks, never throws into badge rendering.
async function skPaintVisionRuntimeBadge(badge) {
  try {
    if (typeof window.YOY?.visionResolveRuntime !== "function") return;
    const r = await window.YOY.visionResolveRuntime({});
    if (r && r.provider) {
      const name = SK_VISION_RUNTIME_LABELS[r.provider] || r.provider;
      badge.textContent = "\u25cf " + name + " (auto)";
      badge.className = "sk-active-badge";
      return;
    }
    badge.textContent = "\u25cf No vision-capable key";
    badge.className = "sk-inactive-badge";
  } catch (e) {
    /* optional: runtime vision resolution is a display aid only — keep the key-scan badge on failure */
    if (!skVisionWarned) {
      skVisionWarned = true;
      console.warn("[vision-badge] runtime resolve failed:", e?.message || e);
    }
  }
}
