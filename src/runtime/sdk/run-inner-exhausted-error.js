// [AME u264 seam-6] Extracted VERBATIM from agent-run-inner.js L1405-L1492 (zero behaviour change).
// Error-surface tail: provider-setup + all-keys-exhausted gates, turn-level auto-resume,
// honest error response. `this` receiver preserved via .call(this) from the caller,
// so this.config / this.dataDir / this._runInner refs stay byte-identical.

const logger = require("../logger"); // MUST be early — used throughout module scope
const { buildAllKeysExhaustedResponse } = require("./all-keys-exhausted-response");
const { buildProviderSetupResponse } = require("./provider-setup-response"); // [MS-CERT 10.1.2.10] keyless first-run setup card (zero deps)
const {
  _friendlyError,
  isRetryableProviderError,
  buildCascadeSkipSet,
  isProviderTerminalDead,
  applyCircuitBreaker,
} = require("./agent-helpers"); // [AME u209 seam-1] multi-line destructure (was agent.js L73-81)

async function surfaceExhaustedError(ctx) {
  const { e, provider, modelName, toolsUsed, thinkText, __turnResumeRound, text, maxSteps, attachments, history, threadId, source, onStream, onStep, thinkDepth, contextUtilization, compressionTier, contextProfile, systemPromptOverride, deepThinking, topicContext, _taskAbort } = ctx;
    console.error(`[SDK:Agent] Error:`, e.message, e.stack || "");
    // [FIX 2026-09-12] Mid-task stall root cause: when the cascade exhausts
    // every key, selectModel throws "No AI provider configured" — but the
    // user HAS keys (they all just failed this turn: quota/rejected). The old
    // message told users to "Add an API key" when they already have 3 —
    // confusing and looked like a silent stall. Return an honest summary.
    // [MS-CERT 10.1.2.10 2026-10-27] Keyless install: same error string, but ZERO
    // usable keys -> used to render raw with no instruction (6 Store rejections).
    // Ordered first: provider-setup-response returns null the moment any usable key
    // exists, so the all-keys-exhausted summary below still owns the keys-exist case.
    const _setupResp = buildProviderSetupResponse({
      e,
      apiKeys: this.config?.apiKeys,
      provider,
      modelName,
      toolsUsed,
      thinkText,
    });
    if (_setupResp) return _setupResp;
    // [AME C351] all-keys-exhausted honest summary moved verbatim to
    // ./all-keys-exhausted-response.js (buildAllKeysExhaustedResponse);
    // apiKeys injected so config ownership stays in agent.js.
    const _allKeysResp = buildAllKeysExhaustedResponse({
      e,
      provider,
      modelName,
      toolsUsed,
      thinkText,
      apiKeys: this.config?.apiKeys,
    });
    if (_allKeysResp) return _allKeysResp;
    // ── [P3-84] Turn-level auto-resume ────────────────────────────────────
    // The cascade is exhausted AND every provider died. If the failure class
    // is transient (network blip / DNS stall / 429 storm — see David
    // 2026-10-29 Tailscale-DNS incident), WAIT and re-run the turn from the
    // original inputs instead of killing it. Bounded: 3 rounds, 45/90/180s.
    // Fatal classes (auth / moderation / context overflow / our own 400)
    // fall straight through to the honest error below.
    const _tr = require("./turn-resume");
    if (__turnResumeRound < _tr.MAX_TURN_RESUME_ROUNDS && _tr.isTurnResumeEligible(e)) {
      const _round = __turnResumeRound + 1;
      const _delay = _tr.resumeDelayMs(_round);
      logger.warn(
        `[SDK:Agent] 🔄 [TurnResume] round ${_round}/${_tr.MAX_TURN_RESUME_ROUNDS} in ${Math.round(_delay / 1000)}s — transient outage killed the whole cascade (${String(e.message || e).slice(0, 140)}); resuming the turn instead of dying`,
      );
      require("./turn-heartbeat").touch(this.dataDir); // [P3-85] resumed turn stays LIVE through the wait
      const _waitedOk = await _tr.waitResumeDelay(_delay, {
        shouldAbort: () => {
          try {
            // [P3-139] Same reason as the stopWhen guard: the shared slot is
            // nulled by abortRun() and by the next run, so a resume wait could
            // keep sleeping after the user already pressed stop.
            return !!(_taskAbort && _taskAbort.signal && _taskAbort.signal.aborted);
          } catch (_) {
            return false;
          }
        },
      });
      if (_waitedOk) {
        return this._runInner({
          text,
          maxSteps,
          attachments,
          history,
          threadId,
          source,
          onStream,
          onStep,
          thinkDepth,
          contextUtilization,
          compressionTier,
          contextProfile,
          systemPromptOverride,
          deepThinking,
          topicContext,
          __turnResumeRound: _round,
        });
      }
      logger.warn(`[SDK:Agent] [TurnResume] aborted during round-${_round} wait — surfacing the honest error`);
    }
    // [2026-11-22 13:50 row 81] A FAILED TURN MUST NEVER PRODUCE AN EMPTY MESSAGE. Measured: the provider returned
    // 502 Bad Gateway 11 times on one agent and 4 on another (`Failed after 4 attempts` / AI_RetryError
    // maxRetriesExceeded), and the chat showed nothing — indistinguishable from "the app ignored me". _friendlyError is
    // the mapped text for these cases, but if it ever returns empty (unmapped error, empty message, a future refactor)
    // the user is left staring at a blank bubble. This fallback names the provider, the failure and the way forward, so
    // the worst case is still honest.
    const _mapped = String(_friendlyError(e.message) || "").trim();
    const _text = _mapped
      ? _friendlyError(e.message)
      : `Error: ⚠️ **The AI provider failed to answer** (${provider || "unknown provider"}${
          modelName ? " / " + modelName : ""
        }).\n\n` +
        `The request was retried and did not succeed${e && e.message ? ": " + String(e.message).slice(0, 200) : "."}\n\n` +
        `💡 **What to do:** resend the message in a moment — nothing was lost.\n` +
        `→ If it repeats, switch keys with \`/nextkey\` or check Settings → API Keys.`;
    return {
      content: _text,
      provider,
      model: modelName,
      toolsUsed,
      thinking: thinkText,
      attachments: [],
    };
}

module.exports = { surfaceExhaustedError };
