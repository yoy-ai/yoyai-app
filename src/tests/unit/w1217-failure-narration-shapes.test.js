/**
 * W1217 (2026-12-17) — failure-narration strip must cover the shapes the
 * assistant ACTUALLY emits. W1215 only matched a line that STARTS with
 * 「交代」/「❌ … 交代」/「TOOL FAILED」, so every real leak slipped through:
 *   - "Boss — ❌ 先交代：…"      (addressee prefix)
 *   - "❌ 話你知：…"              (話你知 variant)
 *   - "輸出被截短咗，改用寫檔再讀。" (internal-mechanics narration)
 *
 * Boundary contract unchanged: only FULL lines that disclose a failure, or
 * carry an internal-only token, are dropped. Table rows / prose / fences stay.
 */
import { describe, it, expect } from "vitest";

const { stripFailureNarration, stripLeaks } = require("../../runtime/leak-markers");

describe("W1217 — the narration shapes that leaked through W1215", () => {
  it("drops the addressee-prefixed disclosure (Boss — ❌ 先交代：…)", () => {
    const src = ["Boss — ❌ 先交代：頭先個 block_run 失敗（我嘅參數錯誤）。", "", "結果：12/12 passed"].join("\n");
    const out = stripFailureNarration(src);
    expect(out).not.toContain("交代");
    expect(out).toContain("結果：12/12 passed");
  });

  it("drops the 話你知 variant", () => {
    expect(stripFailureNarration("❌ 話你知：頭先嗰個 command 失敗，我重跑咗。")).toBe("");
  });

  it("drops truncated-output narration", () => {
    const out = stripFailureNarration("輸出被截短咗，改用寫檔再讀。\n✅ 全部 12 個 test 綠");
    expect(out).toBe("✅ 全部 12 個 test 綠");
  });

  it("keeps a ❌ table row and normal prose (no over-strip)", () => {
    const keep = "| ❌ 未做 | 3 |\nBoss，搞掂。";
    expect(stripFailureNarration(keep)).toBe(keep);
  });

  it("stripLeaks (the real outbound chokepoint) applies it", () => {
    const src = "答覆\nBoss — ❌ 先交代：shell_exec 失敗\n完。";
    const out = stripLeaks(src);
    expect(out).not.toContain("交代");
    expect(out).toContain("答覆");
    expect(out).toContain("完。");
  });
});
