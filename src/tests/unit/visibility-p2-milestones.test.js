"use strict";
/**
 * P2 milestone tests (過程可見度 2026-10-23)
 * Spec: shared-knowledge/product/agent-visibility-spec-v1.md
 * Contract: buildMilestone shapes (acting/investigating/thinking phases,
 * zh-HK time label, tools localization); agent.js wiring lock (milestone
 * collection in onStepFinish + enrich onStep payload backward-compat +
 * taskCard.milestones attach); relay.js checkpoint lock (throttle + step gate).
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

const { buildMilestone } = require("../../runtime/sdk/task-summary-card");
const fs = require("fs");
const path = require("path");

function ledgerWith(rows) {
  const entries = new Map();
  rows.forEach(([tool, brief], i) =>
    entries.set(`m${i}`, { tool, argsBrief: brief, status: "✅", startTime: Date.now() }),
  );
  return { entries };
}

describe("P2 buildMilestone (step 邊界 = 里程碑段)", () => {
  test("write-ish tools → acting phase + zh labels", () => {
    const m = buildMilestone(
      { stepNumber: 3, toolsUsed: ["read_file", "save_file"], finishReason: "tool-calls", tokens: 900 },
      65000,
    );
    expect(m.stepNumber).toBe(3);
    expect(m.phase).toBe("acting");
    expect(m.text).toBe("讀取、寫入");
    expect(m.elapsedSecs).toBe(65);
    expect(m.time).toMatch(/^\d{1,2}:\d{2}$/);
  });

  test("read-only tools → investigating phase", () => {
    const m = buildMilestone(
      { stepNumber: 1, toolsUsed: ["search_code", "web_search"], finishReason: "tool-calls", tokens: 400 },
      8000,
    );
    expect(m.phase).toBe("investigating");
  });

  test("no tools → thinking phase (思路整理)", () => {
    const m = buildMilestone({ stepNumber: 2, toolsUsed: [], finishReason: "stop", tokens: 700 }, 12000);
    expect(m.phase).toBe("thinking");
    expect(m.text).toContain("思路整理");
  });

  test("card carries milestones array when meaningful work happened", () => {
    const { buildCard } = require("../../runtime/sdk/task-summary-card");
    const ms = [
      buildMilestone({ stepNumber: 1, toolsUsed: ["read_file"], tokens: 100 }, 5000),
      buildMilestone({ stepNumber: 2, toolsUsed: ["save_file"], tokens: 100 }, 9000),
    ];
    const r = buildCard({
      ledger: ledgerWith([
        ["read_file", "/a"],
        ["save_file", "b.js"],
        ["shell_exec", "ls"],
        ["search_code", "x"],
        ["run_tests", "t"],
        ["edit_file", "c.js"],
      ]),
      toolsUsed: ["read_file", "save_file", "shell_exec", "run_tests", "edit_file"],
      elapsedMs: 30000,
    });
    // buildCard itself is card-only; milestones attach at agent.js layer — lock the wiring separately
    expect(r.card.totalCalls).toBe(6);
    expect(ms).toHaveLength(2);
  });
});

// [A4 re-anchor be1c5e474] src/chatroom/relay.js 36810B/697L -> 37334B/703L (+524B/+6L): YAR lanes now read the attachment pre-processor's text via relay-lane-text.js (require + const->let + re-derive; 3 non-comment lines). Sanctioned contract change, stacked on PR #5079. This guard measured 0 failures on be1c5e474; no assertion changed.
describe("P2 wiring locks (agent.js + relay.js)", () => {
  const agentSrc = sdkUnion(); // [u209 split] union read
  const gateSrc = fs.readFileSync(path.join(__dirname, "../../runtime/sdk/task-card-gate.js"), "utf8");
  const relaySrc =
    fs.readFileSync(path.join(__dirname, "../../chatroom/relay.js"), "utf8") +
    fs.readFileSync(path.join(__dirname, "../../chatroom/relay-pm-stream.js"), "utf8"); // C502: stream family moved to mixin
  // [AME C374] taskCard attach body was extracted VERBATIM to task-summary-card-runner.js.
  // The wiring lock now spans two files: agent.js keeps the guard+seam, the runner
  // owns the actual `card.milestones = milestones` assignment.
  const runnerSrc = fs.readFileSync(path.join(__dirname, "../../runtime/sdk/task-summary-card-runner.js"), "utf8");
  // [AME C384] milestone build + onStep emit body was extracted VERBATIM to
  // step-milestone-emit.js. The wiring lock now spans two files: agent.js keeps
  // `const _milestones = []` + the seam, the module owns buildMilestone() and the
  // backward-compat onStep payload shape.
  const milestoneSrc = fs.readFileSync(path.join(__dirname, "../../runtime/sdk/step-milestone-emit.js"), "utf8");

  test("agent.js: milestone collection in onStepFinish + backward-compat onStep payload", () => {
    expect(agentSrc).toContain("const _milestones = []");
    expect(agentSrc).toContain('require("./step-milestone-emit")');
    // body moved verbatim [AME C384] — shape locked at its new home
    expect(milestoneSrc).toContain("buildMilestone(");
    // old fields untouched (backward compat for loop-controller / live-activity consumers)
    expect(milestoneSrc).toContain("stepNumber: step.stepNumber,");
    expect(milestoneSrc).toContain("toolsUsed: stepTools,");
    expect(milestoneSrc).toContain("milestone: _ms,");
  });

  test("agent.js: taskCard.milestones attach in P1 hook", () => {
    // [AME C374] Lock spans three files since [AME C417] (see runnerSrc note above):
    //  - agent.js keeps the guard + seam, delegates to task-card-gate.js
    //  - task-card-gate.js passes milestones into the runner (agent.js no longer requires the runner directly)
    //  - the runner owns the actual `card.milestones = milestones` assignment
    expect(agentSrc).toContain('require("./task-card-gate")');
    expect(agentSrc).toContain("milestones: _milestones,");
    expect(gateSrc).toContain('require("./task-summary-card-runner")');
    expect(gateSrc).toContain("milestones,");
    expect(runnerSrc).toContain("if (milestones.length) card.milestones = milestones;");
    expect(runnerSrc).toContain(
      "function buildTaskSummaryCard({ ledger, toolsUsed, elapsedMs, milestones, visibility })",
    );
  });

  test("relay.js: checkpoint throttle (10min) + step gate (n>=5, %5) + fail-safe catch", () => {
    expect(relaySrc).toContain("let _ckptStep = 0;");
    expect(relaySrc).toContain("n >= 5 && n % 5 === 0");
    expect(relaySrc).toContain(">= 10 * 60 * 1000"); // P3-87: noise trim 4min -> 10min
    expect(relaySrc).toContain("?.send?.("); // formatter 可拆行 — 淨針對調用本身
    expect(relaySrc).toContain("絕唔可以炸主流程");
  });

  test("relay.js: stream-step IPC unchanged (renderer timeline pipe intact)", () => {
    expect(relaySrc).toContain('webContents.send("stream-step", stepData)');
  });
});
