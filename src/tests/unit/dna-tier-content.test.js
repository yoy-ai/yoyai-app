/**
 * dna-tier-content.test.js — tier must be a CONTENT signal, not a shape signal
 *
 * WHY (2026-12-05, PR #4935 review): the first tier implementation only
 * checked for the lesson SHELL (`# [cat]` H1 + `## Task` + `## Solution`).
 * Measured on the real pack:
 *   - tier A entries with ZERO actionable structure ... 178 / 281
 *   - tier A `2026-09-*` entries with zero structure ... 97 / 97
 * The September session narratives already carried the shell (added in
 * bulk), so they rated A; meanwhile well-written lessons whose H1 is a
 * sentence rated B. The loader would then rank a one-session chat log
 * ABOVE a real curated lesson.
 *
 * Validated predicate (502-lesson pack): pinned must-read 6/6 A, curated
 * prod-* 111/111 A, 2026-09 narratives 184/185 B.
 *
 * CONTRACT:
 *   1. `_tierOf` is exported for direct testing (pure function, body -> "A"|"B").
 *   2. Chatter-contaminated bodies are tier B no matter how structured:
 *      ack opener ("收到…"), fragment opener ("修復未完全斷根）。…"), and
 *      raw "Evidence[tool]: …" dumps — in BOTH the "## Solution" heading form
 *      and the inline "Solution:" legacy form.
 *   3. Shell + followable content => tier A (bullets, code, or the
 *      "bold-label + paragraph" family with >=2 sub-sections).
 *   4. Shell + NO followable content (session narrative) => tier B.
 *   5. A sentence-H1 lesson with real sections is not demoted for its H1.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { _tierOf } = require("../../../tools/release/dna-distill.js");

const GOOD_LESSON = `# [shell-command] DNA Lesson

## Task
需要跑一個好長嘅 shell 指令，但個 tool 會 timeout。

## Solution
長指令要用 nohup 放去背景跑，唔好 block 個 tool call。

- 用 nohup + & 起 job，output 寫去檔
- 之後用 tail 讀進度
- 完成先至讀結果
`;

const PLAYBOOK_LESSON = `# [desktop-automation] DNA Lesson

## Method
1. 先讀 state，唔好盲點擊
2. 每一步之後重新感知

## Trigger
控制桌面 app 之前。
`;

const SEP_NARRATIVE = `# [general] DNA Lesson

## Solution
解決）。即刻睇下下載實際落咗咩：新 .appx 落咗（/tmp/new-appx/YOY AI AGENT 1.6.0.appx，500MB，02:38）。即刻解壓驗證裡面 tile 係 outline 版（尤其 scale-100 — 上次就係佢哋還原咗白方塊）：24 個 tile 檔齊晒。即刻用 Python 逐個驗證 — 尤其係 scale-100：Pillow 個 C 擴充壞咗（mach-o incompatible — Python 3.9 site-packages 版本唔匹配）。改用純 Node PNG 解碼器（今個 project 之前用過，唔靠 Pillow）：兩個 ❌ 交代：① 嗰個 block_run 係 rm -f pattern 被安全閘擋。
`;

const SENTENCE_H1_LESSON = `# A gate that matches the wrong key never fires

**Date:** 2026-11-09
**Area:** perception / enforcement / testing

## The shape of the bug

\`preflight()\` read cached state with the exact key it guessed:

\`\`\`js
const entry = read("desktop", { key: args.app || "*" });
\`\`\`

But the writing lane filed its entry under the app it actually read:

\`\`\`js
record({ surface: "desktop", key: "Safari", source: "a11y", payload: tree });
\`\`\`

\`take_screenshot({})\` has no \`app\` argument, so it looked up \`desktop:*\`, missed,
and returned \`blocked: false\`. The enforcement never fired in production.

## Why the tests did not catch it

A test that mirrors the production call site's mistake cannot detect that
mistake. The fix is to assert the behaviour the user cares about — not the
internals both sides happened to agree on.

## The fix

\`preflight()\` now falls back to the freshest still-valid entry for that surface.
Pinned by \`perception-governor-keymatch.test.js\`.
`;

const BOLD_LABEL_LESSON = `# [desktop-automation] DNA Lesson

## Task
控制桌面應用程式時，click 或打字好像沒反應，或者畫面顯示的其實是桌面／另一個 app。

## Solution
**每次操作前確認前景視窗**
見到桌面（Trash / Home 圖示）或另一個 app，你之後所有 click 都落在錯的地方。

**每次多步操作前重新感知**
上一步改變了畫面（開了 dialog、彈出面板、切換了 tab），就要重新感知。
不要沿用舊座標 — 座標會因為一個彈窗全部偏移。

**優先序**
無障礙樹（a11y）優先於盲點座標；鍵盤快捷鍵優先於滑鼠拖曳。座標是最後手段。
`;

const FRAG_OPENER_STRUCTURED = `# 🔁 重複 fire — Root cause 已鎖死

Task: 我諗都係你全力自己去做啦 係呀 唔好搵其他 agent
Solution: 修復未完全斷根）。即刻攞實證查。HEAD 有重大發現 — 最新 commit 正正就係修呢個問題。

**死因鏈（9/15 02:43–03:38）：**

1. **Wi-Fi 斷線**殺死 LLM run mid-stream
2. \`stream-done\` 帶住**空回覆**觸發「空回覆自動重發 guard」
3. 嗰個 re-send 嘅 run **又死喺斷網度** → 又觸發 guard → **loop**
4. 舊 guard 淨係 10 秒窗口，擋唔到 22 分鐘週期嘅循環

Evidence[shell_exec]: {"success":true,"stdout":"=== NOW ==="}
`;

const EVIDENCE_DUMP_STRUCTURED = `# [general] DNA Lesson

## Task
[Phone session — working file: qa-probe.png]

## Solution
真兇 — 唔係「送唔到」，係「連線不停斷」。

## 實證

- \`attachment.png\` ✅ 7,853 bytes 真圖到咗
- \`qa-probe.png\` ⚠️ 68 bytes = 1×1 空白像素

\`\`\`
19:11:29 connected  Phones: 2→3
19:12:15 disconnected Phones: 2→1
\`\`\`

Evidence[shell_exec]: [object Object]
`;

const INLINE_ACK_STRUCTURED = `# [general] DNA Lesson

Task: 請繼續整埋啱啱嗰啲問題
Solution: 收到，the user — 啱啱嗰啲問題就係 E2E 報告尾嗰段。即刻開工整。

- 第一個問題：ratchet 超標
- 第二個問題：i18n coverage pins
- 第三個問題：silent catch
`;

describe("[YOY-DNA] tier is a content signal", () => {
  it("exports _tierOf as a pure function", () => {
    expect(typeof _tierOf).toBe("function");
  });

  it("shell + real followable content => tier A", () => {
    expect(_tierOf(GOOD_LESSON)).toBe("A");
  });

  it("shell + NO followable content (session narrative) => tier B", () => {
    expect(_tierOf(SEP_NARRATIVE)).toBe("B");
  });

  it("playbook shape (## Method + ## Trigger) => tier A", () => {
    expect(_tierOf(PLAYBOOK_LESSON)).toBe("A");
  });

  it("bold-label + paragraph lesson with no bullets is still tier A", () => {
    expect(_tierOf(BOLD_LABEL_LESSON)).toBe("A");
  });

  it("empty / whitespace body => tier B", () => {
    expect(_tierOf("")).toBe("B");
    expect(_tierOf("   \n\n")).toBe("B");
  });

  it("a sentence-H1 lesson with real sections is NOT tier B merely for its H1", () => {
    expect(_tierOf(SENTENCE_H1_LESSON)).toBe("A");
  });

  it("chatter veto: ack opener in '## Solution' form => tier B", () => {
    const body = `# [general] DNA Lesson\n\n## Task\n請繼續\n\n## Solution\n收到，the user — 啱啱嗰啲問題就係 E2E 報告尾嗰段。\n\n- 第一個問題：ratchet 超標\n- 第二個問題：i18n coverage pins\n- 第三個問題：silent catch\n`;
    expect(_tierOf(body)).toBe("B");
  });

  it("chatter veto: fragment opener + numbered list => tier B", () => {
    expect(_tierOf(FRAG_OPENER_STRUCTURED)).toBe("B");
  });

  it("chatter veto: Evidence[...] dump + code block => tier B (bodies with raw tool output are always B)", () => {
    expect(_tierOf(EVIDENCE_DUMP_STRUCTURED)).toBe("B");
  });
});
