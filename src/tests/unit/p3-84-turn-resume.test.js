"use strict";

/**
 * P3-84 â€” turn-level auto-resume: the turn must not die while the outage is
 * transient (Boss directive 2026-10-29: "eliminate ALL root causes of agents
 * stopping mid-task").
 *
 * Fleet evidence (David 2026-10-29): Tailscale-DNS stalls killed z.ai +
 * Telegram + DeepSeek SIMULTANEOUSLY for 1â€“3 min windows. The SDK cascade
 * exhausted, the PM-pipeline key walk died, and the user saw "âš ï¸ I had trouble
 * processing that" â€” a turn killed by an outage shorter than the task.
 *
 * Root-cause fix (this is NOT a passive hint):
 *   - src/runtime/sdk/turn-resume.js â€” pure classifier + bounded backoff
 *   - agent.js final-fatal site: transient whole-cascade death â‡’ wait
 *     45/90/180s (max 3 rounds) and re-run the turn from original inputs
 *   - relay-pm-pipeline.js legacy key walk: same bounded rounds around the
 *     whole key walk
 * Fatal classes (auth / moderation / context overflow / our own 400) and
 * user aborts NEVER resume â€” retrying those hides bugs.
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

const fs = require("fs");
const path = require("path");
// vitest globals (describe/expect/test) â€” injected, matching p3-76 family style
const tr = require("../../runtime/sdk/turn-resume");

const AGENT_F = path.join(__dirname, "..", "..", "..", "src", "runtime", "sdk", "agent-run-inner.js");
const PM_F = path.join(__dirname, "..", "..", "..", "src", "chatroom", "relay-pm-pipeline.js");
const agentSrc = sdkUnion();
const pmSrc = fs.readFileSync(PM_F, "utf8");
// [row 8.0 2026-11-17] the bounded key walk now lives in its own single owner
// (AME C654 split) — the guard follows the code instead of pinning a corpse.
const pmLegacyOwnerSrc = fs.readFileSync(
  path.join(__dirname, "..", "..", "..", "src", "chatroom", "relay-pm-steps", "legacy-fallback.js"),
  "utf8",
);

describe("P3-84 â€” turn-level auto-resume (classifier)", () => {
  test("G1: transient outage classes ARE resume-eligible", () => {
    expect(tr.isTurnResumeEligible(new Error("Cannot connect to API:"))).toBe(true);
    expect(tr.isTurnResumeEligible(new Error("fetch failed"))).toBe(true);
    expect(tr.isTurnResumeEligible(new Error("Error: ETIMEDOUT"))).toBe(true);
    expect(tr.isTurnResumeEligible(new Error("HTTP 429: Rate limit reached for requests"))).toBe(true);
    expect(tr.isTurnResumeEligible(new Error("503 Service Unavailable"))).toBe(true);
    expect(tr.isTurnResumeEligible(new Error("empty_completion_cold_start"))).toBe(true);
    expect(tr.isTurnResumeEligible(new Error("socket hang up"))).toBe(true);
  });

  test("G2: fatal classes NEVER resume (retrying hides bugs)", () => {
    expect(tr.isTurnResumeEligible(new Error("HTTP 401 Unauthorized: invalid_api_key"))).toBe(false);
    expect(tr.isTurnResumeEligible(new Error("HTTP 403 Forbidden"))).toBe(false);
    expect(tr.isTurnResumeEligible(new Error("moderation blocked the request"))).toBe(false);
    expect(tr.isTurnResumeEligible(new Error("context length exceeded: prompt is too long (maximum context)"))).toBe(
      false,
    );
    // the P3-76 class: OUR OWN bad request â€” a 400 from a param we sent
    expect(
      tr.isTurnResumeEligible(new Error("Function tools with reasoning_effort are not supported for gpt-5.6-luna")),
    ).toBe(false);
  });

  test("G3: user aborts never resume", () => {
    const ab = new Error("The operation was aborted");
    ab.name = "AbortError";
    expect(tr.isTurnResumeEligible(ab)).toBe(false);
    const aiAb = new Error("aborted");
    aiAb.name = "AI_AbortError";
    expect(tr.isTurnResumeEligible(aiAb)).toBe(false);
    expect(tr.isTurnResumeEligible(null)).toBe(false);
    expect(tr.isTurnResumeEligible(new Error(""))).toBe(false);
  });

  test("G4: backoff is bounded and monotonic (45s/90s/180s)", () => {
    expect(tr.MAX_TURN_RESUME_ROUNDS).toBe(3);
    expect(tr.resumeDelayMs(1)).toBe(45_000);
    expect(tr.resumeDelayMs(2)).toBe(90_000);
    expect(tr.resumeDelayMs(3)).toBe(180_000);
    expect(tr.resumeDelayMs(99)).toBe(180_000); // never unbounded
    expect(tr.resumeDelayMs(0)).toBe(45_000);
  });
});

describe("P3-84 â€” wiring (both death sites covered)", () => {
  test("G5: SDK agent final-fatal site resumes the turn, not the error", () => {
    expect(agentSrc).toContain('require("./turn-resume")');
    expect(agentSrc).toContain("__turnResumeRound = 0");
    expect(agentSrc).toContain("__turnResumeRound < _tr.MAX_TURN_RESUME_ROUNDS");
    expect(agentSrc).toContain("resuming the turn instead of dying");
    // resume must re-run from ORIGINAL inputs (fresh cascade), not inherit
    // the exhausted skip-list / cascade attempt counter
    const m = agentSrc.match(/__turnResumeRound: _round,/);
    expect(m).toBeTruthy();
    const callBlock = agentSrc.slice(
      agentSrc.indexOf("__turnResumeRound: _round,") - 900,
      agentSrc.indexOf("__turnResumeRound: _round,") + 40,
    );
    expect(callBlock).not.toContain("_skipEntries");
    expect(callBlock).not.toContain("_cascadeAttempt:");
  });

  test("G6: PM-pipeline legacy key walk has the same bounded rounds", () => {
    // [row 8.0 2026-11-17] the band moved to relay-pm-steps/legacy-fallback.js.
    // Guard STRENGTHENED, not relocated: the host must still DELEGATE to it
    // (so the wiring stays reachable from _pmAiPipeline) AND the owner must
    // still carry the bounded rounds. Either half alone would let the
    // guarantee orphan silently.
    expect(pmSrc).toContain("runLegacyFallback(this, {");
    expect(pmLegacyOwnerSrc).toContain('require("../../runtime/sdk/turn-resume")');
    expect(pmLegacyOwnerSrc).toContain("_resumeRound");
    expect(pmLegacyOwnerSrc).toContain("_tr.MAX_TURN_RESUME_ROUNDS");
    expect(pmLegacyOwnerSrc).toContain("_tr.isTurnResumeEligible(new Error(String(lastError");
  });

  test("G7: fail-first â€” the commit BEFORE P3-84 had none of this wiring", () => {
    const { execSync } = require("node:child_process");
    const REPO = path.join(__dirname, "..", "..", "..");
    // HEAD advances forever; the pre-P3-84 tree is pinned to its parent
    // (c860b526, teammate P3-83) so this negative control stays deterministic.
    const old = execSync("git show c860b526:src/runtime/sdk/agent.js", {
      cwd: REPO,
      maxBuffer: 20 * 1024 * 1024,
    }).toString();
    expect(old).not.toContain("__turnResumeRound");
    const oldPm = execSync("git show c860b526:src/chatroom/relay-pm-pipeline.js", {
      cwd: REPO,
      maxBuffer: 20 * 1024 * 1024,
    }).toString();
    expect(oldPm).not.toContain("_resumeRound");
  });
});
