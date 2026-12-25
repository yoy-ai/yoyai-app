/**
 * [#960 2026-10-31] Runtime aborts must CASCADE, not dead-end.
 *
 * Fleet evidence: the no-progress watchdog (90s idle tier) and the 300s
 * stream-idle timer aborted turns on thinking-model TTFT stalls; the catch
 * block classified every AbortError as "user-initiated" and delivered
 * partial/nothing. Users had to type "continue" — Boss's top UX complaint.
 *
 * Contract under test:
 *   1. agent.js catch block routes runtime aborts (stream_idle_timeout /
 *      no_progress_watchdog) WITH NO WORK to performCascadeFailover BEFORE
 *      classifyUserAbort can dead-end them.
 *   2. Runtime aborts WITH meaningful work still fall through to the S3
 *      partial-delivery paths (completed tool work is never thrown away).
 *   3. The idle stall tier is 240s (raised from 90s) so legitimate
 *      thinking-model first-token waits are not killed.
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
const WATCHDOG_JS = path.join(SRC, "src/runtime/sdk/progress-watchdog.js");

function readSource(p) {
  return fs.readFileSync(p, "utf8");
}

describe("#960 runtime-abort cascade (agent-run-inner.js, u209 split)", () => {
  it("1. runtime-abort cascade guard exists BEFORE user-abort classification", () => {
    const src = sdkUnion();
    const cascadeGuardIdx = src.indexOf("_isRuntimeAbort");
    const userAbortIdx = src.indexOf("classifyUserAbort({");
    expect(cascadeGuardIdx).toBeGreaterThan(-1);
    expect(userAbortIdx).toBeGreaterThan(-1);
    expect(cascadeGuardIdx).toBeLessThan(userAbortIdx);
  });

  it("2. cascade fires only when NO meaningful work exists (S3 guard respected)", () => {
    const src = sdkUnion();
    const m = src.match(/_runtimeAbortNoWork[\s\S]{0,400}?performCascadeFailover\.call/);
    expect(m).toBeTruthy();
    const guard = src.match(
      /_isRuntimeAbort && !\(toolsUsed\.length > 0 \|\| \(fullText && fullText\.length > 200 && !_fullTextIsError\)\)/,
    );
    expect(guard).toBeTruthy();
  });

  it("3. both timer reasons are classified as runtime aborts", () => {
    const src = sdkUnion();
    expect(src).toMatch(/_abortReasonText === "stream_idle_timeout"/);
    expect(src).toMatch(/_abortReasonText === "no_progress_watchdog"/);
  });
});

describe("#960 idle stall tier (progress-watchdog.js)", () => {
  // [2026-12-24 re-anchor — Boss directive: never self-stop a working run]
  // idle (waiting on model) 10 min → 30 min; busy (tool running) 30 min → 2 h.
  it("4. idle tier raised to 30 min", () => {
    const src = readSource(WATCHDOG_JS);
    expect(src).toMatch(/DEFAULT_IDLE_NO_PROGRESS_MS = 1800000/);
    expect(src).not.toMatch(/DEFAULT_IDLE_NO_PROGRESS_MS = 90000/);
  });

  it("5. busy tier raised to 2 h", () => {
    const src = readSource(WATCHDOG_JS);
    expect(src).toMatch(/DEFAULT_NO_PROGRESS_MS = 7200000/);
    // the old 10-minute budget meter must not come back
    expect(src).not.toMatch(/DEFAULT_NO_PROGRESS_MS = 600000/);
  });
});
