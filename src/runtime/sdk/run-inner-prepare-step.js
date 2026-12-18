"use strict";
/**
 * run-inner-prepare-step.js — [AME u264 seam-9] dynamic context injection between steps.
 *
 * Lifted BYTE-VERBATIM from src/runtime/sdk/agent-run-inner.js L723-L829 (107L).
 * Verified by u264-capture.cjs (acorn scope analysis): 5 free vars, 0 `this`, 0 await, 0 throw.
 *
 * Contract — factory (plain function, NOT async):
 *   const _psf = require("./run-inner-prepare-step");
 *   prepareStep: _psf.makePrepareStep({ maxSteps, finalSystemPrompt, _actionLedger, ... })
 *
 * The 6 inline requires stay inline ON PURPOSE (they travel with the zone) — this part
 * deliberately introduces no new seam import, mirroring s1-stream-delivery / empty-response-guard.
 * The AI SDK keys on the function identity, not its source location: the arrow returned by
 * this factory is behaviourally identical to the inline one, with zero schedule change.
 */

function makePrepareStep(ctx) {
  const {
    maxSteps,
    finalSystemPrompt,
    _actionLedger,
    detectReadOnlyStagnationNudge,
    detectTrueRepeatNudge,
    detectBlindRetryNudge,
    contextWindow,
    contextProfile,
    logger,
  } = ctx;

  const _inner = ({ stepNumber, steps, messages: stepMsgs }) => {
    if (stepNumber === 0 || steps.length === 0) return undefined;

    // 2026-09-23 FIX (Charles): prepareStep's returned `messages` REPLACES the
    // ENTIRE conversation (AI SDK v6: `messages: result?.messages ?? stepInputMessages`).
    // bca6d4cb returned `messages: [nudge]` alone → on every nudge step the model
    // received ONE message with zero conversation context → confused text-only
    // reply → run ended MID-TASK → "continue" → next nudge wiped context again
    // = the HQ stop-and-loop regression. Nudges must APPEND to the incoming
    // step messages — tail position still preserves the head-prefix byte-cache.
    const _tailNudge = (content, extra = {}) => ({
      messages: [...(stepMsgs || []), { role: "system", content }],
      ...extra,
    });

    // ════════════════════════════════════════════════════════════════
    // 4-LAYER PROTECTION — balanced for long tasks + anti-rabbit-hole
    // ════════════════════════════════════════════════════════════════
    // Boss directive: must support long complex multi-step coding tasks
    // while preventing the "like a bull" rabbit-hole pattern.
    //
    // Layer 1: Progress check at step 20 (soft nudge)
    // Layer 2: Wrap-up signal at step 30
    // Layer 3: Hard stop at step 35
    // Layer 4: Rabbit hole + tunnel vision detection (any step)
    // ════════════════════════════════════════════════════════════════

    // ── Layers 1 / 2 / 3 / 3b: threshold nudges ────────────────────
    // [AME C363] bodies extracted verbatim to ./step-threshold-nudges.js
    // (was L1187-1231, 2,696B / 45L). Pure threshold arithmetic — no `this`,
    // no closure deps beyond { maxSteps, stepNumber, steps }. Source order
    // L1 -> L2 -> L3 -> 3b preserved; any hit still returns immediately.
    const { planStepThresholdNudge } = require("./step-threshold-nudges");
    const _thresholdNudge = planStepThresholdNudge({ maxSteps, stepNumber, steps });
    if (_thresholdNudge) {
      console.warn(_thresholdNudge.log);
      if (_thresholdNudge.strip) return { system: finalSystemPrompt, tools: {} };
      return _tailNudge(_thresholdNudge.nudge);
    }

    // ── Layer 5: SILENT-MARATHON CHECKPOINT (unlimited tier) — 2026-09-16 Charles ──
    // [AME C361] body extracted verbatim to ./silent-marathon-checkpoint.js
    // (was L1241-1265, 1,684B / 25L). MUST run BEFORE Layer 4 (both fire on %10/%40).
    const { planSilentMarathonCheckpoint } = require("./silent-marathon-checkpoint");
    const _marathonCkpt = planSilentMarathonCheckpoint({ maxSteps, stepNumber, steps });
    if (_marathonCkpt) {
      console.warn(_marathonCkpt.log);
      return _tailNudge(_marathonCkpt.nudge, { tools: {} });
    }

    // ── Layer 4: Rabbit hole (12+ tool-only steps, every 10 after 15) ──
    // [AME C362] zone extracted verbatim to ./rabbit-hole-detector.js
    // (guard + messages were L1251-1258; the pattern-detection block it
    //  owned was L1186-1193 — 16L / 1,059B total). Detector is PURE:
    // ({ steps, stepNumber }) -> { log, nudge } | null. Layer 5 still runs first.
    const { detectRabbitHoleNudge } = require("./rabbit-hole-detector");
    const _rabbit = detectRabbitHoleNudge({ steps, stepNumber });
    if (_rabbit) {
      console.warn(_rabbit.log);
      return _tailNudge(_rabbit.nudge);
    }

    // ── Tunnel vision + Intelligence stagnation — extracted VERBATIM to
    // ./prepare-step-loop-nudges.js [AME C347] (was L1331-1397, 4,044B / 67L).
    // Both detectors are PURE: (steps, stepNumber) → nudge text | null.
    // Message text/order and the _tailNudge wrapper all stay exactly as before.
    {
      const _trueRepeatNudge = detectTrueRepeatNudge(steps, stepNumber);
      if (_trueRepeatNudge) return _tailNudge(_trueRepeatNudge);
      const _stagnationNudge = detectReadOnlyStagnationNudge(steps, stepNumber);
      if (_stagnationNudge) return _tailNudge(_stagnationNudge);
      const _blindRetryNudge = detectBlindRetryNudge(steps, stepNumber);
      if (_blindRetryNudge) return _tailNudge(_blindRetryNudge);
    }

    const { detectSleepLoopNudge } = require("./sleep-loop-detector"); // [AME C360]
    // ── Sleep-loop detection — extracted VERBATIM to
    // ./sleep-loop-detector.js [AME C360] (was L1287-1308, 1,314B / 22L).
    // Detector is PURE: ({ steps, stepNumber }) -> { sleepCount, log, nudge } | null.
    // Guard, regex, log text and nudge text are untouched; the caller still
    // owns console.warn + _tailNudge + the early return.
    const _sleepNudge = detectSleepLoopNudge({ steps, stepNumber });
    if (_sleepNudge) {
      console.warn(_sleepNudge.log);
      return _tailNudge(_sleepNudge.nudge);
    }

    // ── Standard step progress note ──────────────────────────────
    // [AME C328] Extracted verbatim to ./step-progress-note.js
    // (per-call fingerprint map + no-tool nudge + repeat detection +
    // STEP note head). early => identical _tailNudge early-return.
    const _spn = require("./step-progress-note").buildStepProgressNote({
      steps,
      stepNumber,
    });
    if (_spn.early) {
      return _tailNudge(_spn.early);
    }
    let note = _spn.note;

    // ── Self-Verification: Delivery Check injection ─────────────────
    // [AME C327] Extracted verbatim to ./self-verification-note.js
    // (delivery check + error-specific self-correction hints).
    // Module returns "" when the ledger is empty → unconditional append.
    note += require("./self-verification-note").buildSelfVerificationNote({
      _dc: _actionLedger.getDeliveryCheck(),
      stepNumber,
    });

    return _tailNudge(note);
  };

  // ══════════════════════════════════════════════════════════════════
  // [CALL-LEVEL ACO 2026-12-03] ACO ran once before the tool loop; every
  // tool result since then has been appended with NO budget re-check, so a
  // tool-heavy turn dies at the provider with context_length_exceeded (shown
  // to the user as "unexpected internal error"). This wrapper re-asserts the
  // turn's ACO budget between EVERY step by stubbing the oldest bulky
  // payloads. Structure/roles/tool ids are untouched; fail-closed.
  // ══════════════════════════════════════════════════════════════════
  return (args) => {
    // [2026-12-16 Charles] Orphan-surrogate sweep on the FINAL step messages (after the
    // ACO guard). Tool output is the likeliest source of a half-cut emoji, and DeepSeek
    // rejects the whole request on one. Clean messages return the same reference —
    // see ./model-text-sanitize.js.
    const _mts = require("./model-text-sanitize");
    const out = _inner(args);
    // Step 0 has no nudge/guard output, so its INCOMING step messages are swept in place
    // (only handed back when something had to change) — otherwise the first provider call
    // of a turn would still carry a half-cut emoji from chat history.
    if (!out || !Array.isArray(out.messages)) {
      return _mts.sweepPrepareStepOutput(args, out);
    }
    const guarded = require("./run-inner-context-guard").guardStepMessages({
      messages: out.messages,
      contextWindow,
      contextProfile,
      stepNumber: args && args.stepNumber,
      logger,
    });
    if (!guarded || !guarded.changed) {
      return _mts.sweepPrepareStepOutput(args, out);
    }
    return _mts.sweepPrepareStepOutput(args, Object.assign({}, out, { messages: guarded.messages }));
  };
}

module.exports = { makePrepareStep };
