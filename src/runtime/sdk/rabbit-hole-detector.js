/**
 * AME C362 — Rabbit-hole detector (Layer 4 of the prepareStep guidance ladder).
 *
 * Extracted VERBATIM from src/runtime/sdk/agent.js:
 *   zone A = shared pattern-detection block (was L1186-1193)
 *   zone B = Layer 4 guard + messages    (was L1251-1258)
 * Both zones were moved together because zone A had exactly one consumer: Layer 4
 * (code-form census: consecutiveToolOnly = 2 refs = declaration + Layer 4 use).
 *
 * The Layer-4 predicate, the emoji/log text and the nudge text are untouched.
 * The caller keeps ownership of console.warn, the _tailNudge wrapper and the
 * early return — so behaviour is identical, including the `_tailNudge` arity
 * (one argument here, unlike the Layer 5 checkpoint which passes { tools: {} }).
 *
 * Detector: ({ steps, stepNumber }) -> { log, nudge } | null
 *
 * Ordering note: Layer 5 (silent-marathon checkpoint) MUST still run BEFORE this
 * detector — both can fire on the same step (%10 / %40).
 */

/**
 * Layer 4: rabbit hole (12+ tool-only steps, every 10 steps after step 15).
 *
 * @param {{ steps: Array<object>, stepNumber: number }} args
 * @returns {{ log: string, nudge: string } | null}
 */
function detectRabbitHoleNudge({ steps, stepNumber }) {
  const recentToolSteps = steps.slice(-12);
  const consecutiveToolOnly = recentToolSteps.every(
    (s) => (s.toolCalls?.length || 0) > 0 && (s.text?.trim().length || 0) < 20,
  );

  if (consecutiveToolOnly && stepNumber > 15 && stepNumber % 10 === 0) {
    return {
      log: `[SDK:Agent] 🐇 Rabbit hole at step ${stepNumber}`,
      nudge:
        `\n\n[🐇 ${stepNumber} steps of tool calls, no response to user.\n` +
        `Is your approach working? If NO → pivot or ask the user.]`,
    };
  }
  return null;
}

module.exports = { detectRabbitHoleNudge };
