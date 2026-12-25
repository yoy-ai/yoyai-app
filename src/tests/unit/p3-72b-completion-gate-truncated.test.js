"use strict";

/**
 * p3-72b completion gate — TRUNCATED-REPLY signature (w1221 2026-12-21).
 *
 * Boss-reported regression (21:10 + 21:25 turns): a tool-backed run ended with a
 * LONG report that stopped mid-thought ("## 📊 二、閘門命中率（真 log …"). The gate
 * returned null because `looksLikeNarration` is capped at <150 chars, so every
 * long non-completion reply counted as a final answer. Live evidence from
 * keep-alive.out: "Completion gate" fired 6 times in 861 provider-call lines.
 *
 * Fix: a reply that visibly stopped mid-thought (ellipsis tail, dangling
 * punctuation, unclosed code fence, heading with no body) is treated as
 * unfinished regardless of length. Long *complete-looking* replies still pass
 * through untouched so Q&A / report turns do not pay an extra model call.
 */

const { planCompletionGate, _endsMidThought } = require("../../runtime/sdk/completion-gate");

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

const FILLER = "x".repeat(200);

describe("completion gate — truncated long reply (w1221)", () => {
  test("T1: long reply stopping mid-thought (ellipsis tail) auto-continues", () => {
    const d = planCompletionGate({
      steps: [toolStep(), textStep("## 結論：根因已鎖定，" + FILLER + " ## 二、閘門命中率（真 log …")],
      autoContinueCount: 0,
      maxAutoContinue: 5,
    });
    expect(d).not.toBeNull();
    expect(d.count).toBe(1);
    expect(d.log).toMatch(/unfinished intent/);
  });

  test("T2: long reply with no truncation signature is honoured (no extra call)", () => {
    const d = planCompletionGate({
      steps: [toolStep(), textStep("## 結論\n全部測試通過，檔案已交付。" + FILLER)],
      autoContinueCount: 0,
      maxAutoContinue: 5,
    });
    expect(d).toBeNull();
  });

  test("T3: _endsMidThought signatures", () => {
    expect(_endsMidThought("abc …")).toBe(true);
    expect(_endsMidThought("abc...")).toBe(true);
    expect(_endsMidThought("呢個係結果：")).toBe(true);
    expect(_endsMidThought("```js\nconst x = 1;")).toBe(true);
    expect(_endsMidThought("內容\n## 二、標題")).toBe(true);
    expect(_endsMidThought("全部做完，測試 12/12 通過。")).toBe(false);
    expect(_endsMidThought("")).toBe(false);
  });

  test("T4: continuation budget exhausted — never fires", () => {
    const d = planCompletionGate({
      steps: [toolStep(), textStep("長文… " + FILLER + " …")],
      autoContinueCount: 5,
      maxAutoContinue: 5,
    });
    expect(d).toBeNull();
  });

  // [2026-12-24 re-anchor — Boss directive / Hugo stall] A zero-tool turn that
  // visibly stopped mid-thought ("短答 …") is the "one sentence then stopped"
  // stall: the model promised work and never called a tool. Extend it (with the
  // same continuation budget). Plain Q&A without unfinished intent stays null (G5).
  test("T5: zero-tool mid-thought reply IS extended", () => {
    const d = planCompletionGate({
      steps: [textStep("短答 …")],
      autoContinueCount: 0,
      maxAutoContinue: 5,
    });
    expect(d).not.toBeNull();
    expect(d.count).toBe(1);
  });
});
