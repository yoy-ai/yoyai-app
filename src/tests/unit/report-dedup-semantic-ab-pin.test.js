/**
 * Pin tests — Fix A + Fix B (report dedup semantic upgrade, 2026-11-11)
 *
 * Boss report 2026-11-11: "做完嘢出 report → 一陣又出 final v2 → update 版,
 * user 唔知睇邊個". Root cause two-layer:
 *   Fix A: whole-CJK-run tokens made near-identical titles zero-overlap
 *          (收尾計劃 vs 收尾實況 = two opaque single tokens) → gate never fired.
 *   Fix B: restart sessions reflexively emit completion reports without checking
 *          the manifest → REPORT DISCIPLINE block now injected into every
 *          WARRIOR_WAKEUP snapshot.
 *
 * These pins lock the REAL failure cases (from the 2026-11-10 storm) and
 * negative controls (genuinely different topics must stay ALLOW).
 */
const fs = require("fs");
const path = require("path");
const os = require("os");

const MANIFEST_MOD = path.join(__dirname, "..", "..", "runtime", "deliverable-manifest.js");
const BRIDGE_MOD = path.join(__dirname, "..", "..", "runtime", "sdk", "session-bridge.js");

// C747 isolation: throwaway manifest dir per suite
const MANIFEST_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "report-dedup-ab-"));
process.env.YOY_DELIVERABLE_MANIFEST_DIR = MANIFEST_DIR;

const { check, record, _tokens, _overlap } = require(MANIFEST_MOD);
const { SessionBridge } = require(BRIDGE_MOD);

describe("Fix A — angle-word stripping kills cosmetic dodge (report dedup)", () => {
  // The three real 2026-11-10 storm titles
  const STORM = {
    m1: "AME Outstanding 收尾計劃 — 2026-11-10",
    m2: "AME Outstanding 收尾實況 — 整合驗證 2026-11-10 2350",
    m3: "AME Outstanding 收尾報告",
  };

  test("A1: 計劃 vs 實況 tokens now overlap ≥ threshold (was 0.000)", () => {
    const ov = _overlap(_tokens(STORM.m1), _tokens(STORM.m2));
    expect(ov).toBeGreaterThanOrEqual(0.6);
  });

  test("A2: 計劃 vs 報告 overlap ≥ threshold", () => {
    const ov = _overlap(_tokens(STORM.m1), _tokens(STORM.m3));
    expect(ov).toBeGreaterThanOrEqual(0.6);
  });

  test("A3: record(m1) then check(m2) → reuse (end-to-end gate)", () => {
    const p1 = path.join(MANIFEST_DIR, "fake-m1.docx");
    fs.writeFileSync(p1, "x");
    record({ title: STORM.m1, filePath: p1, source: "test" });
    const gate = check({ title: STORM.m2 });
    expect(gate.action).toBe("reuse");
    expect(gate.existingPath).toBe(p1);
  });

  test("A4: negative control — 東京 trip stays ALLOW (≠ storm topic)", () => {
    const gate = check({ title: "東京 14 景點行程研究報告" });
    expect(gate.action).toBe("allow");
  });

  test("A5: negative control — LoCoMo benchmark stays ALLOW", () => {
    const gate = check({ title: "LoCoMo 記憶基準測試結果 v12" });
    expect(gate.action).toBe("allow");
  });
});

describe("Fix B — REPORT DISCIPLINE in every WARRIOR_WAKEUP", () => {
  test("B1: formatAsWakeupMd injects REPORT DISCIPLINE header", () => {
    const sb = new SessionBridge({});
    const md = sb.formatAsWakeupMd(
      {
        sessionTitle: "t",
        topicCards: [],
        messageCount: 5,
        userMood: "neutral",
        openQuestions: [],
        missions: [{ title: "M", priority: "high", status: "active" }],
      },
      [],
    );
    expect(md).toContain("REPORT DISCIPLINE");
    expect(md).toContain("CHECK FIRST");
    expect(md).toContain("NO REFLEX");
  });
});
