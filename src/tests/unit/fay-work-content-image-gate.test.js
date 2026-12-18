import { describe, it, expect } from "vitest";
import { gateIntent, resetState } from "../../ai/image-enrichment.js";

// 2026-11-06 Boss directive 「就冇圖」: work-content replies must NEVER get a
// decorative stock photo. 寧缺勿濫 — relevance-unproven images are defects.
describe("image-enrichment work-content gate (2026-11-06)", () => {
  it("blocks stock photo on git/work replies", () => {
    resetState();
    const g = gateIntent(
      "搞掂晒，Boss。git log 顯示 3 個 commit，全部已 push，lint pass，vitest 7/7 全綠。",
      "fix 好佢啦",
      // eslint-disable-next-line
      { optedOut: false, cooldownUntil: 0, replyCount: 99, consecutive: 0 },
    );
    expect(g.ok).toBe(false);
    expect(g.why).toBe("work-content");
  });

  it("blocks stock photo even when user hint overlaps work content", () => {
    resetState();
    const g = gateIntent(
      "Heartbeat dashboard 顯示 orchestrator 活緊，2 條 lane 跑緊，milestone 未到。",
      "俾張圖我睇下",
      { optedOut: false, cooldownUntil: 0, replyCount: 99, consecutive: 0 },
    );
    expect(g.ok).toBe(false);
    expect(g.why).toBe("work-content");
  });

  it("blocks on report/deliverable filename patterns", () => {
    resetState();
    const g = gateIntent("報告已生成：YOY-Image-System-Root-Cause-and-Fix.docx，含 3 張圖。", "好", {
      optedOut: false,
      cooldownUntil: 0,
      replyCount: 99,
      consecutive: 0,
    });
    expect(g.ok).toBe(false);
    expect(g.why).toBe("work-content");
  });

  it("still allows casual travel talk (frequency permitting)", () => {
    resetState();
    const g = gateIntent("富士山嘅紅葉季係 11 月中，河口湖一圈好靚，推薦住一晚溫泉旅館。", "日本幾時去好？", {
      optedOut: false,
      cooldownUntil: 0,
      replyCount: 99,
      consecutive: 0,
    });
    expect(g.ok).toBe(true);
  });

  it("frequency is now 1 per 5 replies (Boss 2026-11-06)", () => {
    resetState();
    const st = { optedOut: false, cooldownUntil: 0, replyCount: 3, consecutive: 0 };
    const g = gateIntent("富士山好靚，紅葉季啱啱開始。", "日本旅行推介", st);
    expect(g.ok).toBe(false);
    expect(g.why).toBe("frequency");
    st.replyCount = 4;
    const g2 = gateIntent("富士山好靚，紅葉季啱啱開始。", "日本旅行推介", st);
    expect(g2.ok).toBe(true);
  });
});
