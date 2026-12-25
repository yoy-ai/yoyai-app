import { readFileSync as _sdkRead } from "node:fs";
/**
 * [F-03 PROMOTION] Error-spiral nudge-before-abort — regression test
 * Promoted from OSWorld benchmark failure mining 2026-10-24.
 *
 * Benchmark root cause: agent repeated a failing action until the step
 * budget burned out (same coordinates 50×, same dialog 3×). Production
 * had error-loop ABORT but never TOLD the model it was spiralling.
 * The fix: inject a strategy-change nudge at half-threshold, before abort.
 *
 * [AME C348] The nudge text, thresholds and abort log now live in
 * error-spiral-guard.js — pins 2,3,4,5,6,7 re-pointed to that single owner.
 * agent.js pins 1 and 8 still guard the caller wiring (counter + try/catch push).
 *
 * This test verifies the STATIC wiring of agent.js (unit-testing the full
 * stream loop would need a live LLM — covered by e2e instead):
 *   1. _errorNudgesSent declaration exists (max-2 counter)
 *   2. nudge block fires at >= threshold/2 and < threshold
 *   3. nudge pushes a user-role STRATEGY NUDGE message into allMessages
 *   4. nudge sits BEFORE the abort block (abort is fallback, not first resort)
 *   5. abort block still intact (nudge must not weaken the hard stop)
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// [P3-197+u264 2026-11-04] Pin union: the u264 seam split lifted the run body out
// of agent.js / agent-run-inner.js into run-inner-*.js, stream-*.js and friends.
// Pins must read the whole pipeline or they fail on code that merely moved.
const _sdkNames = [
  "agent.js",
  "agent-run-inner.js",
  "run-inner-catch-cascade.js",
  "run-inner-catch-tail.js",
  "run-inner-exhausted-error.js",
  "run-inner-post-response.js",
  "run-inner-prepare-step.js",
  "run-inner-provider-reset-task-card.js",
  "run-inner-request-preamble.js",
  "run-inner-stop-when.js",
  "run-inner-stream-success.js",
  "stream-delta-consume.js",
  "stream-timers-consume.js",
  "stream-leak-guard.js",
  "recall-orchestrator.js",
  "token-accounting.js",
  "lesson-search.js",
  "memory-recall.js",
  "completion-gate.js",
  "abort-gate.js",
  "turn-resume.js",
  "task-card-gate.js",
  "progress-watchdog.js",
  "dci-mem-block.js",
  "system-prompt-assembly.js",
  "secret-masking.js",
  "stream-error-normalizer.js",
  "output-limit-truncation.js",
];
// _sdkRead comes from the explicit node:fs import at the top of this file
const sdkUnion = () =>
  _sdkNames
    .map((f) => {
      try {
        return _sdkRead(new URL("../../runtime/sdk/" + f, import.meta.url), "utf8");
      } catch {
        return "";
      }
    })
    .join("\n");

const __dirname = dirname(fileURLToPath(import.meta.url));
const AGENT_SRC = sdkUnion();
const AGENT_INNER_SRC = sdkUnion(); // [u209] _runInner moved here; [u264] union covers the seams
const STUCK_SRC = readFileSync(
  join(__dirname, "..", "..", "..", "src", "runtime", "sdk", "stuck-loop-detector.js"),
  "utf8",
); // [AME C332] single owner after extraction
const ELOOP_SRC = readFileSync(
  join(__dirname, "..", "..", "..", "src", "runtime", "sdk", "error-loop-counter.js"),
  "utf8",
); // [AME C346] single owner after extraction
const ESG_SRC = readFileSync(
  join(__dirname, "..", "..", "..", "src", "runtime", "sdk", "error-spiral-guard.js"),
  "utf8",
); // [AME C348] single owner after extraction
const TRUNC_SRC = readFileSync(
  join(__dirname, "..", "..", "..", "src", "runtime", "sdk", "output-limit-truncation.js"),
  "utf8",
); // [AME C359] single owner after extraction

describe("[F-03] error-spiral nudge-before-abort (benchmark→production promotion)", () => {
  it("declares the nudge counter with a max of 2 per turn", () => {
    expect(AGENT_INNER_SRC).toMatch(/let _errorNudgesSent = 0;.*max 2/s); // [u209] moved with _runInner
  });

  it("fires the nudge at half-threshold, strictly below the abort threshold", () => {
    // The condition must use floor(threshold/2) minimum 2, and stop nudging at threshold
    // RE-PIN (2026-10-24): tolerate line wrap after && (source wrapped since 6b3461ba;
    // semantics unchanged — same tokens, same order, strictly-below abort bound).
    expect(ESG_SRC).toMatch(
      /_consecutiveErrorSteps >= Math\.max\(2, Math\.floor\(ERROR_LOOP_THRESHOLD \/ 2\)\) &&\s*_consecutiveErrorSteps < ERROR_LOOP_THRESHOLD/,
    );
  });

  it("injects a user-role strategy-change instruction into allMessages", () => {
    expect(ESG_SRC).toMatch(/message = \{\s*role: "user",\s*content:\s*"\[SYSTEM STRATEGY NUDGE/s);
    expect(AGENT_INNER_SRC).toMatch(/allMessages\.push\(_espiral\.message\)/); // [u209] moved with _runInner
  });

  it("nudge text demands a strategy change, not a retry", () => {
    const m = ESG_SRC.match(/\[SYSTEM STRATEGY NUDGE[^\n]+/);
    expect(m).toBeTruthy();
    const nudgeLine = ESG_SRC.slice(
      ESG_SRC.indexOf("SYSTEM STRATEGY NUDGE"),
      ESG_SRC.indexOf("SYSTEM STRATEGY NUDGE") + 1200,
    );
    expect(nudgeLine).toMatch(/different tool or approach/i);
    expect(nudgeLine).toMatch(/Change strategy NOW/i);
  });

  // [2026-12-24 re-anchor — Boss directive] never self-abort the run. At the
  // threshold the guard now sends ONE escalation nudge (3/3) and keeps stepping;
  // decision.abort is never set. Identical failing calls are blocked by repeat-guard.
  it("escalates with a nudge at the threshold instead of aborting", () => {
    const nudgeIdx = ESG_SRC.indexOf("F-03 NUDGE-BEFORE-ABORT");
    const escIdx = ESG_SRC.indexOf("if (_consecutiveErrorSteps >= ERROR_LOOP_THRESHOLD");
    expect(nudgeIdx).toBeGreaterThan(-1);
    expect(escIdx).toBeGreaterThan(nudgeIdx);
    expect(ESG_SRC).toMatch(/_consecutiveErrorSteps >= ERROR_LOOP_THRESHOLD[\s\S]{0,300}SYSTEM STRATEGY ESCALATION/);
    expect(ESG_SRC).not.toMatch(/decision\.abort = true/);
    expect(ESG_SRC).not.toMatch(/abortLog\s*=\s*`/);
  });

  it("no hard abort exists any more (abort is never set true)", () => {
    const G = require("../../runtime/sdk/error-spiral-guard");
    const d = G.checkErrorSpiral({ _consecutiveErrorSteps: 20, _errorNudgesSent: 2, ERROR_LOOP_THRESHOLD: 8 });
    expect(d.abort).toBe(false);
    expect(d.message).toBeTruthy();
    expect(d.message.content).toMatch(/ESCALATION/);
  });

  it("caps nudges at 2 so the loop cannot ping-pong forever", () => {
    expect(ESG_SRC).toMatch(/_errorNudgesSent < 2/);
  });

  it("nudge push is wrapped in try/catch — must never break the turn", () => {
    const nudgeBlock = AGENT_INNER_SRC.slice(
      // [u209] moved with _runInner
      AGENT_INNER_SRC.indexOf("if (_espiral.message) {"),
      AGENT_INNER_SRC.indexOf("if (_espiral.message) {") + 600,
    );
    expect(nudgeBlock).toMatch(/try \{[\s\S]*allMessages\.push[\s\S]*\} catch \(_\) \{/);
  });
});

/**
 * Related pre-existing guards (verified present — these were FALSE gaps in the
 * original registry, caused by grep'ing python-style snake_case against
 * camelCase JS):
 *   F-02 truncation recovery → AUTO-CONTINUE #1 (finishReason === "length"|"max_tokens")
 *   F-04 action dedupe       → stuck-loop 3× fingerprint + errorSignature normalization
 */
describe("[registry correction] pre-existing guards F-02 / F-04 are present", () => {
  it("F-02: auto-continues on output-limit truncation instead of dropping the step", () => {
    expect(TRUNC_SRC).toMatch(/finishReason === "length" \|\| finishReason === "max_tokens"/);
    expect(AGENT_INNER_SRC).toMatch(/_autoContinueCount < MAX_AUTO_CONTINUE/); // [u209] moved with _runInner
  });

  it("F-04: detects identical tool+args fingerprints across 3 consecutive steps", () => {
    expect(STUCK_SRC).toMatch(/lastThree\.every\(\(x\) => x !== null && x === lastThree\[0\]\)/);
  });

  it("F-04: normalizes error signatures so cosmetic differences collapse", () => {
    expect(ELOOP_SRC).toMatch(/errorSignature\(toolResults, step\.toolCalls\)/);
  });
});
