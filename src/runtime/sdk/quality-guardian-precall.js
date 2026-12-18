// [AME C290] Extracted from agent.js _runInner (was L1002-1030).
// QualityGuardian pre-call check: validate system prompt health BEFORE the LLM call.
// Catches empty/degraded system prompts early. Non-blocking: logs warnings only,
// never prevents the call. Pattern: C285/C288/C289 — best-effort, never fatal.

function runQualityGuardianPreCall(agent, ctx) {
  const { systemPrompt, messages, tier, estimateRequestTokens } = ctx;
  try {
    if (agent._scm?.qualityGuardian && systemPrompt) {
      // [D04-F002 2026-11-12] Use the SAME R09-calibrated CJK-aware estimator
      // (5.0 Latin / 1.1 CJK) for guardian display tokens — was flat /4 which
      // under-counted CJK by ~3.6x, making guardian warnings misleading.
      const _sysTok = estimateRequestTokens(systemPrompt, []);
      const _histTok = estimateRequestTokens("", messages);
      const _qInput = agent._scm.qualityGuardian.quickCheck({
        layers: [
          { name: "systemPrompt", included: true, tokens: _sysTok },
          { name: "history", included: messages.length > 0, tokens: _histTok },
        ],
        budget: tier === 1 ? 1000000 : tier === 2 ? 200000 : 65536,
        totalTokens: _sysTok + _histTok,
      });
      // B2 (2026-09-25): persist the estimated request size so the overflow
      // handler can learn the model's TRUE ceiling when the provider rejects.
      // [D04-F001 2026-10-12] CJK-calibrated estimator passed via ctx (agent.js import).
      agent._lastEstimatedTokens = estimateRequestTokens(systemPrompt, messages);
      if (!_qInput.passed) {
        console.warn(
          `[SCM:Guardian:Input] ⚠️ Pre-call quality check: ${_qInput.issues.map((i) => i.message).join("; ")}`,
        );
      }
    }
  } catch (_) {
    /* non-fatal — quality check must never block the LLM call */
  }
}

module.exports = { runQualityGuardianPreCall };
