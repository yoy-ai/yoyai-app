/**
 * quality-gate-runner.js - Quality Gate Verification System (AME C379)
 *
 * Extracted VERBATIM from agent.js run() L1572-1701 (130L / 6,715B).
 * Zero behaviour change: gate-eligibility logic, per-pass loop, stall/ceiling
 * abort timers, stream consumption and smart-acceptance are byte-identical.
 *
 * Caller keeps ownership of `fullText` (a `let` in run()) - the module returns
 * the final value so the seam can re-bind it.
 */
const { streamText, stepCountIs } = require("ai");

async function runQualityGate({
  thinkDepth,
  fullText,
  _fullTextIsError,
  _actionLedger,
  provider,
  logger,
  allMessages,
  text,
  finalSystemPrompt,
  tools,
  model,
  providerOptions,
  onStream,
}) {
  // Quality Gate Verification System
  // Inserted before the final return in agent.js run()
  // Runs enforced verification passes for thinkDepth >= 2

  const _QUALITY_GATE_PASSES = thinkDepth >= 2 ? 2 : 0; // Deep (2) now runs 2 passes — Ultra tier removed

  if (_QUALITY_GATE_PASSES > 0 && fullText && fullText.trim().length > 50 && !_fullTextIsError) {
    const _actionLedgerCheck = _actionLedger.getDeliveryCheck();
    const _hasToolCalls = _actionLedgerCheck?.items && _actionLedgerCheck.items.length > 0;

    const _wasCompatThinking =
      provider === "zai" ||
      provider === "zai-coding" ||
      provider === "deepseek" ||
      provider === "mistral" ||
      provider === "groq" ||
      provider === "minimax" ||
      provider === "x-ai" ||
      provider === "qwen-coding" ||
      provider === "qwen-coding-cn";
    // [AME C370] verification thinking downgrade extracted verbatim to ./verify-think-downgrade.js
    require("./verify-think-downgrade").downgradeVerifyDepth({
      provider,
      wasCompatThinking: _wasCompatThinking,
      thinkDepth,
      logger,
    });

    for (let _pass = 1; _pass <= _QUALITY_GATE_PASSES; _pass++) {
      const _isFinalPass = _pass === _QUALITY_GATE_PASSES;
      const _passLabel = _isFinalPass ? "ADVERSARIAL" : "VERIFICATION";

      // Build verification prompt
      // ── Quality Gate verification prompt ─────────────────────────────
      // [AME C342] extracted verbatim to ./quality-gate-prompt.js
      const { buildVerifyPrompt } = require("./quality-gate-prompt");
      const _verifyPrompt = buildVerifyPrompt({
        _passLabel,
        _pass,
        _QUALITY_GATE_PASSES,
        _hasToolCalls,
        _actionLedgerCheck,
        _isFinalPass,
      });
      // Run verification as a follow-up agent step
      // NOTE: declared here (function scope) so the finally{} cleanup can see them.
      let _ceilingTimer = null;
      let _stallTimer = null;
      try {
        logger.debug(
          "[SDK:Agent] 🔍 Quality Gate " + _passLabel + " pass " + _pass + "/" + _QUALITY_GATE_PASSES + " starting",
        );

        const _verifyMessages = [
          { role: "user", content: text },
          // Include the full conversation + tools history from the main run
          ...allMessages.slice(0, -1),
          { role: "assistant", content: fullText },
          { role: "user", content: _verifyPrompt },
        ];

        // Run verification with same model, tools, and system prompt
        // STALL-BASED CAP: verification can never hang, but is never killed mid-progress.
        // Two guards (both non-fatal — on abort we keep the original response):
        //   1) Stall timer — resets on EVERY text chunk. No output for STALL_MS → abort
        //      (genuinely stuck/looping). A pass that is actively producing is working.
        //   2) Hard ceiling — scales with think depth. Even with steady progress, never
        //      exceed. Ultra (depth 3) gets 3 min; Deep (depth 2) gets 2 min.
        // This fixes the flat-45s flaw: multi-step tool verification (maxSteps: 5, each
        // step a full generation on a reasoning model) legitimately exceeds 45s and was
        // being killed before completion — silently degrading the quality gate.
        const _verifyAbort = new AbortController();
        const _VERIFY_STALL_MS = 45000; // 45s of silence → abort (stuck, not slow)
        const _VERIFY_CEILING_MS = thinkDepth >= 2 ? 180000 : 120000; // Deep 3min (Ultra removed)
        _ceilingTimer = setTimeout(() => {
          try {
            _verifyAbort.abort(new Error("Quality gate ceiling (" + _VERIFY_CEILING_MS / 1000 + "s)"));
          } catch (_) {
            logger.debug("[SDK:QG] ceiling-abort failed (non-fatal): " + _.message);
          }
        }, _VERIFY_CEILING_MS);
        _stallTimer = setTimeout(() => {
          try {
            _verifyAbort.abort(new Error("Quality gate stall (" + _VERIFY_STALL_MS / 1000 + "s no output)"));
          } catch (_) {
            logger.debug("[SDK:QG] stall-abort failed (non-fatal): " + _.message);
          }
        }, _VERIFY_STALL_MS);
        const _resetStallTimer = () => {
          clearTimeout(_stallTimer);
          _stallTimer = setTimeout(() => {
            try {
              _verifyAbort.abort(new Error("Quality gate stall (" + _VERIFY_STALL_MS / 1000 + "s no output)"));
            } catch (_) {
              logger.debug("[SDK:QG] stall-reset-abort failed (non-fatal): " + _.message);
            }
          }, _VERIFY_STALL_MS);
        };
        // [2026-12-16 Charles] Same orphan-surrogate sweep as the main request — the
        // verify call replays the whole conversation, so it inherits any half-cut emoji
        // and would die on the same strict-parser 400. See ./model-text-sanitize.js.
        const _mts = require("./model-text-sanitize");
        const _verifyResult = await streamText({
          model: model,
          system: _mts.sanitizeModelText(finalSystemPrompt),
          messages: _mts.sanitizeModelMessages(_verifyMessages),
          tools: tools,
          stopWhen: stepCountIs(5), // verification can use up to 5 steps for tool checks
          maxSteps: 5,
          abortSignal: _verifyAbort.signal,
          providerOptions: providerOptions || {}, // Pass thinking budget through
          onChunk: ({ chunk }) => {
            if (chunk?.type === "text" && onStream) {
              onStream(chunk.text);
              _resetStallTimer(); // any output = alive; reset the stall watchdog
            }
          },
        });

        let _verifyText = "";
        const _verifyStream = _verifyResult.fullStream;
        for await (const _vChunk of _verifyStream) {
          if (_vChunk?.type === "text" && _vChunk.text) {
            _verifyText += _vChunk.text;
          }
        }

        // Stream already consumed via fullStream — no need to await result
        // (awaiting after consumption can cause stream already consumed errors)

        // [AME C343] extracted verbatim to ./verify-smart-acceptance.js
        const { decideVerifyAcceptance } = require("./verify-smart-acceptance");
        fullText = decideVerifyAcceptance({ _verifyText, fullText, _pass, logger });
      } catch (_vgErr) {
        logger.debug("[SDK:Agent] Quality Gate pass " + _pass + " failed (non-fatal): " + _vgErr.message);
        // Continue with original response — verification failure is never fatal
      } finally {
        clearTimeout(_ceilingTimer); // hard-ceiling cleanup — never leaks timers
        clearTimeout(_stallTimer); // stall-watchdog cleanup — never leaks timers
      }
    }

    // [AME C371] thinking-depth restore extracted verbatim to ./verify-think-downgrade.js
    require("./verify-think-downgrade").restoreVerifyDepth({
      provider,
      wasCompatThinking: _wasCompatThinking,
      thinkDepth,
      logger,
    });
  }

  return fullText;
}

module.exports = { runQualityGate };
