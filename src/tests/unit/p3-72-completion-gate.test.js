"use strict";

/**
 * p3-72 completion gate — "an agent must never go quiet mid-task".
 *
 * Boss directive (2026-10-29, repeated over months): YOY agents stop while the
 * task is still unfinished, and only move again when a human types
 * "hi" / "continue" / "請繼續". OpenClaw agents on the same GLM model do not.
 * Root cause is in the harness, not the model: stopWhen ended the run on any
 * text-only reply, never asking "is the work actually done?".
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

const { planCompletionGate, COMPLETION_MARKERS, UNFINISHED_MARKERS } = require("../../runtime/sdk/completion-gate");

const toolStep = (name = "shell_exec", args = { command: "ls" }) => ({
  toolCalls: [{ toolName: name, input: args }],
  text: "",
  finishReason: "tool-calls",
});

const textStep = (text, finishReason = "stop") => ({
  toolCalls: [],
  text,
  finishReason,
});

describe("completion gate — never end a turn mid-task", () => {
  test("G1: short narration after tool work auto-continues", () => {
    const d = planCompletionGate({
      steps: [toolStep(), toolStep("read_file"), textStep("好的，我睇到問題喇。")],
      autoContinueCount: 0,
      maxAutoContinue: 5,
    });
    expect(d).not.toBeNull();
    expect(d.count).toBe(1);
    expect(d.nudge).toMatch(/TASK COMPLETE/);
  });

  test("G1b: a question back to the user is a legitimate end of turn", () => {
    const d = planCompletionGate({
      steps: [toolStep(), textStep("我見到兩個做法，你想用邊個？")],
      autoContinueCount: 0,
      maxAutoContinue: 5,
    });
    expect(d).toBeNull();
  });

  test("G2: explicit TASK COMPLETE is honoured — no continuation", () => {
    const d = planCompletionGate({
      steps: [toolStep(), textStep("TASK COMPLETE\n已修好三個檔，測試全綠。")],
      autoContinueCount: 0,
      maxAutoContinue: 5,
    });
    expect(d).toBeNull();
  });

  test("G3: Chinese completion marker is honoured", () => {
    const d = planCompletionGate({
      steps: [toolStep(), textStep("全部完成，測試 12/12 通過。")],
      autoContinueCount: 0,
      maxAutoContinue: 5,
    });
    expect(d).toBeNull();
  });

  test("G4: intent-to-continue language always continues", () => {
    const d = planCompletionGate({
      steps: [
        toolStep(),
        textStep("我檢查咗 docker 同 node_modules，兩個都正常，跟住我會去睇下 log 檔入面有冇線索，再決定下一步點做。"),
      ],
      autoContinueCount: 0,
      maxAutoContinue: 5,
    });
    expect(d).not.toBeNull();
    expect(d.log).toMatch(/unfinished intent/);
  });

  test("G5: plain Q&A with no tools is never extended", () => {
    const d = planCompletionGate({
      steps: [textStep("香港今日 24 度，有陣雨。")],
      autoContinueCount: 0,
      maxAutoContinue: 5,
    });
    expect(d).toBeNull();
  });

  test("G6: continuation budget is respected (no infinite loop)", () => {
    const d = planCompletionGate({
      steps: [toolStep(), textStep("繼續緊。")],
      autoContinueCount: 5,
      maxAutoContinue: 5,
    });
    expect(d).toBeNull();
  });

  test("G7: empty text is left to the other guards", () => {
    const d = planCompletionGate({
      steps: [toolStep(), textStep("")],
      autoContinueCount: 0,
      maxAutoContinue: 5,
    });
    expect(d).toBeNull();
  });

  test("G8: a long, substantive answer with no marker is not extended", () => {
    const long = "x".repeat(800);
    const d = planCompletionGate({
      steps: [toolStep(), textStep(long)],
      autoContinueCount: 0,
      maxAutoContinue: 5,
    });
    expect(d).toBeNull();
  });

  test("G8b: a short but complete answer (150+ chars) is not extended", () => {
    const answer = "檔案入面有三個 function：parseConfig 負責讀設定，runTask 負責執行，cleanup 負責收拾。".repeat(3);
    const d = planCompletionGate({
      steps: [toolStep(), textStep(answer)],
      autoContinueCount: 0,
      maxAutoContinue: 5,
    });
    expect(d).toBeNull();
  });

  test("G9: marker regexes cover EN + ZH/Cantonese", () => {
    expect(COMPLETION_MARKERS.test("TASK COMPLETE")).toBe(true);
    expect(COMPLETION_MARKERS.test("已經完成")).toBe(true);
    expect(COMPLETION_MARKERS.test("all done")).toBe(true);
    expect(UNFINISHED_MARKERS.test("Let me check the logs")).toBe(true);
    expect(UNFINISHED_MARKERS.test("我而家去改")).toBe(true);
    expect(UNFINISHED_MARKERS.test("下一步我會")).toBe(true);
  });

  test("G10: gate is wired into stopWhen in agent.js", () => {
    const fs = require("fs");
    const path = require("path");
    const src = sdkUnion();
    expect(src).toMatch(/planCompletionGate/);
    expect(src).toMatch(/AUTO-CONTINUE #3: completion gate/);
  });

  test("G11: stuck-loop now nudges before it stops", () => {
    const fs = require("fs");
    const path = require("path");
    const src = sdkUnion();
    expect(src).toMatch(/_stuckLoopNudgesSent/);
    expect(src).toMatch(/Nudging to change strategy/);
    // the old blunt "detect → return true" must be gone
    expect(src).not.toMatch(/if \(detectStuckLoop\(\{ steps, logger \}\)\) \{\s*return true;/);
  });
});

// [#919 fix 2026-11-06] The nudge must make "declare done" the FIRST branch —
// never force a tool call onto an agent whose deliverables are already out.
// Regression lineage: Fay Tokyo report storm (9 "final" .docx in 13 min).
test("G12: nudge forbids regeneration of already-delivered work", () => {
  const { planCompletionGate } = require("../../../src/runtime/sdk/completion-gate.js");
  const steps = [
    { toolCalls: [{ toolName: "create_document", input: { content: "# report" } }] },
    { text: "報告已經交付比 Boss。" },
  ];
  const d = planCompletionGate({ steps, autoContinueCount: 1, maxAutoContinue: 10 });
  expect(d).toBeTruthy();
  expect(d.nudge).toMatch(/already produced and delivered/i);
  expect(d.nudge).toMatch(/do NOT regenerate/i);
  // the old unconditional "continue working NOW with your next tool call" is gone
  expect(d.nudge).not.toMatch(/Continue working NOW with your next tool call/);
});

// [w1218 2026-12-17] NEXT-STEP OFFER — an agent that ends its turn with a
// question OFFERING its own next step ("要唔要我即刻去查…？" / "Shall I
// proceed?") used to be treated like a genuine question, so the run stopped
// after ~15 tool calls. Boss directive: on the same model the Windows agent
// ran 35–93 tool calls per turn. Offers auto-continue now; a genuine question
// still ends the turn, and "WAITING FOR USER: …" is the explicit stop hatch.
test("G13: an offer-question to continue the task auto-continues (ZH)", () => {
  const steps = [toolStep(), toolStep("read_file"), textStep("要唔要我即刻去 Certum 帳戶頁實查張 cert 出咗未？")];
  const d = planCompletionGate({ steps, autoContinueCount: 0, maxAutoContinue: 5 });
  expect(d).not.toBeNull();
  expect(d.count).toBe(1);
  expect(d.nudge).toMatch(/OFFERING the next step/);
  expect(d.nudge).toMatch(/WAITING FOR USER/);
});

test("G13b: an English offer-question auto-continues", () => {
  const steps = [toolStep(), textStep("The fix is small and the tests are ready. Shall I proceed?")];
  const d = planCompletionGate({ steps, autoContinueCount: 0, maxAutoContinue: 5 });
  expect(d).not.toBeNull();
});

test("G14: a genuine choice question still ends the turn", () => {
  const steps = [toolStep(), textStep("我見到兩個做法，你想用邊個？")];
  const d = planCompletionGate({ steps, autoContinueCount: 0, maxAutoContinue: 5 });
  expect(d).toBeNull();
});

test("G15: WAITING FOR USER declaration is honoured as a stop", () => {
  const steps = [toolStep(), textStep("WAITING FOR USER: 要唔要我先備份數據庫再改？")];
  const d = planCompletionGate({ steps, autoContinueCount: 0, maxAutoContinue: 5 });
  expect(d).toBeNull();
});
