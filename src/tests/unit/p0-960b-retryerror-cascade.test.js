/**
 * [#960-b 2026-10-31] RetryError with NO work must CASCADE, not dead-end.
 *
 * Fleet evidence (one day): Hugo 49× / David 134× AI_RetryError — a z.ai
 * 429/1113 storm exhausts the SDK's 4 attempts; AI_RetryError's name never
 * matches isRetryableProviderError, so the turn fell straight to the graceful
 * network partial with ZERO cascade attempts — Boss-visible "agent stops,
 * user must type continue".
 *
 * Contract under test (agent.js):
 *   1. A no-work RetryExhausted routes to performCascadeFailover BEFORE the
 *      graceful partial branch.
 *   2. The with-work branch still delivers partial FIRST (S3 guard: completed
 *      tool work is never thrown away).
 *
 * vitest-format on purpose (vitest.config excludes node:test files).
 */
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
const _sdkRead = require("node:fs").readFileSync;
const sdkUnion = () =>
  _sdkNames
    .map((f) => {
      try {
        return _sdkRead(require("node:path").join(__dirname, "../../runtime/sdk", f), "utf8");
      } catch {
        return "";
      }
    })
    .join("\n");

const fs = require("node:fs");
const path = require("node:path");

const SRC = process.env.YOY_TEST_SRC || path.resolve(__dirname, "../../..");
const AGENT_JS = path.join(SRC, "src/runtime/sdk/agent-run-inner.js");

describe("#960-b RetryError cascade (agent-run-inner.js, u209 split)", () => {
  const src = sdkUnion();

  it("1. no-work RetryExhausted cascades BEFORE graceful partial", () => {
    const cascadeIdx = src.indexOf("Retry exhausted with no work — cascading");
    const partialIdx = src.indexOf("Network retry exhausted — delivering partial work gracefully");
    expect(cascadeIdx).toBeGreaterThan(-1);
    expect(partialIdx).toBeGreaterThan(-1);
    expect(cascadeIdx).toBeLessThan(partialIdx);
  });

  it("2. cascade guard requires NO work (S3 respected)", () => {
    expect(src).toMatch(/_isRetryExhausted &&\s*!_s3_hasWork/);
  });

  it("3. with-work branch condition unchanged (partial kept for real work)", () => {
    expect(src).toMatch(/_isRetryExhausted && _s3_hasWork && !_isAbortError/);
  });
});
