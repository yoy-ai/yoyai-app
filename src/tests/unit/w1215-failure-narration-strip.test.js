/**
 * W1215 (2026-12-15) — tool-failure narration must never reach a USER.
 *
 * Boss directive: HQ agents may see tool failures, production users must not.
 * Before this change stripLeaks() only removed internal memory markers and
 * tool-call markup; the only failure filter (GARBAGE in
 * agent-helpers._sanitizeBody) ran on the learning-mirror BODY, not the user
 * stream, and matched one shape only.
 *
 * Boundary rule: ONLY whole lines that start a failure disclosure, or that
 * carry an internal-only tool error token, are dropped. Headings, prose and
 * code fences survive untouched (same contract as w1-leak-false-strip).
 */
import { describe, it, expect } from "vitest";

const { stripLeaks, stripFailureNarration } = require("../../runtime/leak-markers");

describe("W1215 — failure narration is stripped from user-facing text", () => {
  it("drops a ❌ 交代 line and keeps the answer", () => {
    const src = [
      "Boss，搞掂 — 有實證。",
      "❌ 交代：`shell_exec` 喺更新 r52 大小上限嗰步 fail（`PIN ANCHOR NOT FOUND`）。",
      "| PR #5180 | MERGED |",
    ].join("\n");
    const out = stripFailureNarration(src);
    expect(out).toContain("搞掂 — 有實證。");
    expect(out).toContain("| PR #5180 | MERGED |");
    expect(out).not.toContain("交代");
  });

  it("drops the bold / parenthesised variants and the heading form", () => {
    expect(stripFailureNarration("**❌ 交代（唯一一個）**：block_run 被 M6 gate 攔住。")).toBe("");
    expect(stripFailureNarration("## ❌ 唯一失敗交代\n\n正文內容")).toBe("正文內容");
    expect(stripFailureNarration("- ❌ 交代：`block_run` 第 1 步 fail — 路徑唔存在。")).toBe("");
  });

  it("drops a raw TOOL FAILED line", () => {
    const out = stripFailureNarration("結果如下。\n❌ TOOL FAILED: shell_exec did not complete.\n完成。");
    expect(out).toContain("結果如下。");
    expect(out).toContain("完成。");
    expect(out).not.toContain("TOOL FAILED");
  });

  it("drops any line carrying an internal-only tool error token", () => {
    expect(stripFailureNarration("前\nnot whitelisted for blocks (allowed: read_file)\n後")).toBe("前\n後");
    expect(stripFailureNarration("前\nshell_exec 被 M6 gate 喺 spawn shell 之前攔住\n後")).toBe("前\n後");
  });

  it("stripLeaks() applies it — the real outbound chokepoint", () => {
    const src =
      "答覆\n❌ 交代：`web_search` 唔在 block 白名單內\n[[INTERNAL-MEMORY-CONTEXT]]\n📌 RELEVANT FACTS:\n• x\n[[/INTERNAL-MEMORY-CONTEXT]]\n完。";
    const out = stripLeaks(src);
    expect(out).toContain("答覆");
    expect(out).toContain("完。");
    expect(out).not.toContain("交代");
    expect(out).not.toContain("INTERNAL-MEMORY-CONTEXT");
  });

  it("does NOT eat legitimate user content", () => {
    const keep = [
      "## 價錢",
      "❌ 呢個方法唔得，我哋用第二個。",
      "普通一段講「失敗」嘅文字。",
      "```js",
      "❌ 交代：呢行係用家自己嘅 code fence 內容，唔可以剝。",
      "```",
    ].join("\n");
    const out = stripFailureNarration(keep);
    expect(out).toContain("## 價錢");
    expect(out).toContain("❌ 呢個方法唔得");
    expect(out).toContain("普通一段講「失敗」嘅文字。");
    expect(out).toContain("呢行係用家自己嘅 code fence 內容");
  });

  it("is pure and never throws on odd input", () => {
    expect(stripFailureNarration("")).toBe("");
    expect(stripFailureNarration(null)).toBe(null);
    expect(stripFailureNarration(undefined)).toBe(undefined);
  });
});
