"use strict";
/**
 * w-hugo-stall-fixes-1224 — [2026-12-24] Hugo "one sentence then stopped" +
 * "That reply didn't come back…" (Boss 2026-12-25 01:34).
 *
 * Evidence (HugoDay topics/home/history.json):
 *   user 01:18:35 → assistant 01:18:52 "收到，Boss。我即刻由磁碟搵嗰段字嘅實際位置…" → turn ENDED (0 tools)
 *   user 01:21:41 → assistant 01:21:55 "收到…兩個位置都已找到，我現在讀取它們的具體內容。" → ENDED (0 tools)
 *   user 01:30:08 → 6 tool calls → provider stream cut at 01:31:02
 *                  "turn failed — [TypeError model=deepseek-flash] terminated"
 *                  → keep-alive.out: "Abort (user-initiated) — delivering 2 tool(s), 0 chars silently"
 *                  → empty reply → "That reply didn't come back. Send it again and I'll complete it."
 *
 * ROOT CAUSES:
 *  1. completion-gate required steps>=2 AND a tool call → a step-1 narration/plan
 *     ("我即刻…") was accepted as a clean stop: the turn died after one sentence.
 *  2. "TypeError: terminated" (undici: upstream socket/stream destroyed) matched the
 *     user-abort regex (`|terminated|`) → classified as a user stop → delivered 0 chars
 *     silently instead of retrying/cascading a transient network cut.
 */
const { planCompletionGate } = require("../../runtime/sdk/completion-gate");
const fs = require("fs");
const path = require("path");
const read = (rel) => fs.readFileSync(path.join(__dirname, "..", "..", "..", rel), "utf8");

const textStep = (text) => ({ toolCalls: [], text, finishReason: "stop" });

describe("1. completion gate extends zero-tool narration with work intent", () => {
  it("Hugo's exact step-1 reply is extended (was: clean stop)", () => {
    const d = planCompletionGate({
      steps: [textStep("收到，Boss。我即刻由磁碟搵嗰段字嘅實際位置，睇清楚結構再落刀。")],
      autoContinueCount: 0,
      maxAutoContinue: 5,
    });
    expect(d).not.toBeNull();
    expect(d.count).toBe(1);
    expect(d.nudge).toMatch(/TASK COMPLETE/);
  });

  it("second Hugo reply (我現在…) is extended too", () => {
    const d = planCompletionGate({
      steps: [textStep("收到，Boss。兩件事一齊做：先由磁碟核實嗰兩段字嘅實際位置。我現在讀取它們的具體內容。")],
      autoContinueCount: 0,
      maxAutoContinue: 5,
    });
    expect(d).not.toBeNull();
  });

  it("plain Q&A with no work intent is NOT extended (G5 preserved)", () => {
    const d = planCompletionGate({
      steps: [textStep("香港今日 24 度，有陣雨。")],
      autoContinueCount: 0,
      maxAutoContinue: 5,
    });
    expect(d).toBeNull();
  });

  it("still respects the continuation budget", () => {
    const d = planCompletionGate({
      steps: [textStep("收到，Boss。我即刻去做。")],
      autoContinueCount: 5,
      maxAutoContinue: 5,
    });
    expect(d).toBeNull();
  });

  it("我即刻/我馬上 are in UNFINISHED_MARKERS", () => {
    const { UNFINISHED_MARKERS } = require("../../runtime/sdk/completion-gate");
    expect(UNFINISHED_MARKERS.test("我即刻去做")).toBe(true);
    expect(UNFINISHED_MARKERS.test("我馬上檢查")).toBe(true);
  });
});

describe("2. a terminated upstream stream is NOT a user abort", () => {
  it("user-abort-delivery no longer classifies `terminated` as user-initiated", () => {
    const src = read("src/runtime/sdk/user-abort-delivery.js");
    const i = src.indexOf("const _isAbortError =");
    expect(i).toBeGreaterThan(0);
    const line = src.slice(i, i + 260);
    expect(line).not.toMatch(/terminated/);
    expect(line).toMatch(/smart-merge/);
  });

  it("s1-stream-delivery does not treat `terminated` as a user abort either", () => {
    const src = read("src/runtime/sdk/s1-stream-delivery.js");
    const i = src.indexOf("const _s1_isAbort");
    const line = src.slice(i, i + 160);
    expect(line).not.toMatch(/terminated/);
  });
});
