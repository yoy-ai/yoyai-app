// relay-pm-errorhumanize-family.js — AME C652
// Error-humanization ladder (v1.5.86 "Human-friendly error messages"),
// extracted BYTE-VERBATIM (zero-dedent, indent-preserved) from
// relay-pm-pipeline.js pre-cut L460-L474.
// Reverse byte-proof sha256(band, 15L/1624B): 00f6b19e5aa1b5ff4b9f7709e0d7821159d1bb49f6dd5937a705a0be94e9b3b9
// Deps contract: zero module-scope requires; inputs (lastError, engineResult) explicit;
// band assigns a local aiResponse in every branch — wrapper declares it and returns it.
// [merge-fix 2026-11-05] P0 2026-11-04 reasoning_effort case (from main P3-96 lineage) re-grafted — band grew past the pinned 15L/1624B, byte-proof superseded by behavior parity with main.

function applyPmErrorhumanizeFamilyMethods(proto) {
  proto._pmHumanizeError = function (lastError, engineResult) {
    let aiResponse = null;
    // v1.5.86: Human-friendly error messages
    const err = lastError || engineResult?.error || "Unknown";
    if (err.includes("429") || err.includes("rate_limit") || err.includes("quota")) {
      aiResponse = `⏳ I'm being rate limited by the AI provider - too many requests. I'll be able to respond again shortly. Try again in a minute!`;
    } else if (err.includes("401") || err.includes("invalid_api_key") || err.includes("Incorrect API key")) {
      aiResponse = `🔑 Your API key seems invalid or expired. Please check it in Settings → API tab. The key might need to be regenerated from your AI provider's website.`;
    } else if (err.includes("insufficient_quota") || err.includes("billing")) {
      aiResponse = `💳 Your AI provider account has run out of credits. You'll need to add payment or switch to a free provider (MiniMax or Groq are great free options - add them in Settings → API).`;
    } else if (err.includes("timeout") || err.includes("ETIMEDOUT") || err.includes("ECONNREFUSED")) {
      aiResponse = `🌐 Can't reach the AI provider - might be a network issue. Check your internet connection, or the provider might be down temporarily.`;
    } else if (err.includes("model_not_found") || err.includes("does not exist")) {
      aiResponse = `🤖 The selected AI model isn't available. Try switching to a different model in Settings → API tab.`;
    } else if (
      /Function tools with reasoning_effort are not supported|reasoning_effort[^\n]{0,40}not supported/i.test(err)
    ) {
      // [P0 2026-11-04] This 400 is ours, not the user's: the model cannot accept
      // tools together with a reasoning_effort payload. The tail key is now parked
      // by buildCascadeSkipSet(), so this surface only appears once every other key
      // is spent — either way the old generic tip blamed a healthy key instead of us.
      aiResponse = `🔀 The AI model that answered can't take tool calls with our reasoning settings, so I skipped it and kept trying the other keys. Your API keys are fine — please send that again.`;
    } else {
      aiResponse = `⚠️ I had trouble processing that. Error: ${err}\n\nTip: Try again, or check Settings → API to make sure your AI key is working.`;
    }
    return aiResponse;
  };
}

// ── Single owner: did this text come from the humanisation ladder above? ─────
// Two consumers, one definition (the #4392/#4651 doctrine):
//   relay-pm-pipeline.js §8 — the logFailure trigger. It used to match only the
//   ⚠️ / "Error:" surfaces, so the ⏳429 · 🔑401 · 💳billing · 🌐network ·
//   🤖model-not-found · 🔀tool-incompat branches were never logged at all.
//   relay-pm-pipeline.js §9 — the success verdict. Any non-empty text used to be
//   a real turn, so a total key-walk failure reached the caller as success:true.
// Markers are the ladder's own leading sentences, not bare emoji: a genuine
// answer that happens to open with an emoji must not be mistaken for a failure
// surface. pm-total-failure-degraded-envelope.test.js pins every marker back to
// the branch that produces it, so the two cannot drift apart.
const PM_HUMANIZED_MARKERS = [
  "⏳ I'm being rate limited by the AI provider",
  "🔑 Your API key seems invalid or expired",
  "💳 Your AI provider account has run out of credits",
  "🌐 Can't reach the AI provider",
  "🤖 The selected AI model isn't available",
  "🔀 The AI model that answered can't take tool calls",
  "⚠️ I had trouble processing that. Error:",
];

function isPmHumanizedError(text) {
  if (typeof text !== "string") return false;
  const t = text.trimStart();
  return PM_HUMANIZED_MARKERS.some((m) => t.startsWith(m));
}

module.exports = { applyPmErrorhumanizeFamilyMethods, isPmHumanizedError, PM_HUMANIZED_MARKERS };
