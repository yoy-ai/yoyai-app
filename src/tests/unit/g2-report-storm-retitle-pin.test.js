/**
 * [2026-11-11 A3+B] Report-storm regression pins.
 *
 * Context: G2 (deliverable-manifest) shipped 2026-11-05 but the storm came back.
 * Measured on the real titles from the 2026-11-10 23:57–00:26 run:
 *
 *   "AME Outstanding 收尾計劃"        vs "AME Outstanding 收尾實況"   0.50 → allow
 *   "AME Outstanding 收尾實況"        vs "AME 停機解釋與交付報告"      0.00 → allow
 *   "ACO × DCI 記憶系統 — 最終完整計劃 V5.1"
 *                                    vs "... 最終實作計劃 V5.1（深夜終驗證版）" 0.50 → allow
 *
 * All below the 0.60 gate, so every re-titled duplicate was created. Four
 * independent defects caused it:
 *   1. CJK runs were ONE token, so 收尾計劃 / 收尾實況 / 停機解釋 shared nothing.
 *   2. Status vocabulary (計劃/實況/最終/完成/FINAL/更新) was never stripped, yet
 *      that is the ONLY thing distinguishing the duplicates.
 *   3. 3-letter acronyms (AME, ACO, DCI, YOY) were dropped by the >=4-char latin
 *      floor — product names were invisible to the gate.
 *   4. check() documented "retry with force: true" but never accepted `force`,
 *      and the dispatcher never passed it: no escape hatch existed at all.
 *
 * Fix B covers what titles cannot: a restart loop that re-titles the same work
 * with NO shared vocabulary ("清理 + PR 整合完成報告" is a real example —
 * score 0.00 against every sibling). recentForContext() makes already-delivered
 * topics visible on every turn so a fresh session does not decide to re-report.
 */
const fs = require("fs");
const path = require("path");
const os = require("os");

const SRC = path.join(__dirname, "..", "..");
const MOD_PATH = path.join(SRC, "runtime", "deliverable-manifest.js");

const MANIFEST_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "g2-storm-pin-"));
process.env.YOY_DELIVERABLE_MANIFEST_DIR = MANIFEST_DIR;

const { check, record, recentForContext, _tokens, _tokensStripped, _overlap } = require(MOD_PATH);

const score = (a, b) => Math.max(_overlap(_tokens(a), _tokens(b)), _overlap(_tokensStripped(a), _tokensStripped(b)));

// NOTE: the shared temp dir is torn down in the FINAL afterAll only — a per-describe
// teardown deletes it for every later describe (ENOENT on writeFileSync).

// [2026-11-13 debt beat] Bounded cleanup log: unlink/rm failures were swallowed
// whole — if teardown broke, nothing ever said so. Cap 8 entries, ONE warn line
// in afterAll. Visibility only: no retry, no guard.
const cleanupFails = [];
const logCleanupFail = (where, err) => {
  if (cleanupFails.length < 8) {
    cleanupFails.push(`${where}${err && err.code ? ` ${err.code}` : ""}`);
  }
};

describe("[2026-11-11 A3] report-storm title similarity", () => {
  test.each([
    ["AME Outstanding 收尾計劃", "AME Outstanding 收尾實況"],
    ["AME Outstanding 收尾實況", "AME 停機解釋與交付報告"],
    ["ACO × DCI 記憶系統 — 最終完整計劃 V5.1", "ACO × DCI 記憶系統 — 最終實作計劃 V5.1（深夜終驗證版）"],
    [
      "ACO × Graduated Summary — 第三輪深度 Review ＋ V4 升級提案",
      "ACO / Graduated Summary 第三輪深度驗證 — 主題卡回呼架構與最佳比率",
    ],
    ["Tokyo 14 Spots Report", "Tokyo 14 Spots Report FINAL"],
    ["Studio Ghibli 主題曲研究", "Studio Ghibli 主題曲研究 最終版"],
    ["香港樓市分析報告", "香港樓市走勢分析"],
  ])("re-titled duplicate is near-identical: %s ~ %s", (a, b) => {
    expect(score(a, b)).toBeGreaterThanOrEqual(0.6);
  });

  test.each([
    ["Kitchen Renovation Quote Breakdown", "Sydney Property Settlement Checklist"],
    ["ACO 壓縮鏈 模型穩定性 診斷", "ACO 記憶系統 架構 審計"],
    ["iPhone 電池維修報價", "日本東京 14 個景點行程"],
    ["Email 客戶跟進模板", "Excel 公式除錯指南"],
    ["AME 記憶系統 審計", "AME 電郵系統 修復"],
  ])("genuinely different topics still allowed: %s ~ %s", (a, b) => {
    expect(score(a, b)).toBeLessThan(0.6);
  });

  test("acronyms survive the >=4-char latin floor (AME/ACO/DCI were invisible)", () => {
    expect(_tokens("AME Outstanding Report").has("ame")).toBe(true);
    expect(_tokens("ACO × DCI 記憶系統").has("aco")).toBe(true);
    expect(_tokens("ACO × DCI 記憶系統").has("dci")).toBe(true);
  });

  test("status vocabulary is stripped, topic vocabulary is not", () => {
    const stripped = [..._tokensStripped("ACO 記憶系統 最終完整計劃 V5.1")];
    expect(stripped).not.toContain("最終");
    expect(stripped).not.toContain("v5");
    expect(stripped.join(" ")).toContain("記憶"); // topic vocabulary preserved
  });

  test("CJK bigrams give partial credit (single-token runs shared nothing)", () => {
    const a = _tokens("香港樓市走勢分析");
    const b = _tokens("香港樓市未來分析");
    expect(_overlap(a, b)).toBeGreaterThan(0);
  });
});

describe("[2026-11-11 A3] gate behaviour", () => {
  const created = [];
  afterEach(() => {
    for (const f of created) {
      try {
        fs.unlinkSync(f);
      } catch (e) {
        logCleanupFail("afterEach unlink", e);
      }
    }
    created.length = 0;
  });

  test("re-titled duplicate is refused at create time", () => {
    const fp = path.join(MANIFEST_DIR, "storm-a.docx");
    fs.writeFileSync(fp, "probe");
    created.push(fp);
    record({ title: "AME Outstanding 收尾實況", filePath: fp, source: "test" });

    const gate = check({ title: "AME 停機解釋與交付報告" });
    expect(gate.action).toBe("reuse");
    expect(gate.existingPath).toBe(fp);
    expect(gate.score).toBeGreaterThanOrEqual(0.6);
  });

  test("force:true is a working escape hatch (was documented but not implemented)", () => {
    const fp = path.join(MANIFEST_DIR, "storm-b.docx");
    fs.writeFileSync(fp, "probe");
    created.push(fp);
    record({ title: "AME Outstanding 收尾實況 v2", filePath: fp, source: "test" });

    expect(check({ title: "AME Outstanding 收尾實況" }).action).toBe("reuse");
    const forced = check({ title: "AME Outstanding 收尾實況", force: true });
    expect(forced.action).toBe("allow");
    expect(forced.forced).toBe(true);
  });

  test("threshold is env-tunable without a code change", () => {
    const fp = path.join(MANIFEST_DIR, "storm-c.docx");
    fs.writeFileSync(fp, "probe");
    created.push(fp);
    // this pair measures 0.80: blocked at the default 0.60, allowed once the
    // operator raises the bar via env (no code change needed to un-tune).
    record({ title: "香港樓市分析報告", filePath: fp, source: "test" });

    expect(check({ title: "香港樓市走勢分析" }).action).toBe("reuse");
    process.env.YOY_DELIVERABLE_DEDUP_THRESHOLD = "0.99";
    expect(check({ title: "香港樓市走勢分析" }).action).toBe("allow");
    delete process.env.YOY_DELIVERABLE_DEDUP_THRESHOLD;
    expect(check({ title: "香港樓市走勢分析" }).action).toBe("reuse");
  });

  test("unrelated topic still creates (no over-blocking)", () => {
    const gate = check({ title: "Commercial Kitchen Deep Clean Quote" });
    expect(gate.action).toBe("allow");
  });
});

describe("[2026-11-11 B] standing dedup ledger for the system prompt", () => {
  test("empty manifest dir → empty block (never noise)", () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "g2-empty-"));
    const prev = process.env.YOY_DELIVERABLE_MANIFEST_DIR;
    process.env.YOY_DELIVERABLE_MANIFEST_DIR = empty;
    expect(recentForContext()).toBe("");
    process.env.YOY_DELIVERABLE_MANIFEST_DIR = prev;
    fs.rmSync(empty, { recursive: true, force: true });
  });

  test("recent deliverable is surfaced with topic + path + age", () => {
    const fp = path.join(MANIFEST_DIR, "ledger-probe.docx");
    fs.writeFileSync(fp, "probe");
    record({ title: "Ledger Probe Topic", filePath: fp, source: "test" });
    const block = recentForContext();
    expect(block).toContain("DEDUP LEDGER");
    expect(block).toContain("Ledger Probe Topic");
    expect(block).toContain(fp);
    expect(block).toContain("h 前");
    // the instruction must be explicit — this is the restart-loop half of the fix
    expect(block).toContain("只准更新該檔");
    expect(block).toContain("禁止");
    expect(block).toContain("force: true");
    try {
      fs.unlinkSync(fp);
    } catch (e) {
      logCleanupFail("ledger-probe unlink", e);
    }
    try {
      fs.unlinkSync(path.join(MANIFEST_DIR, "ledger-probe-topic.json"));
    } catch (e) {
      logCleanupFail("ledger-probe json unlink", e);
    }
  });

  test("stale deliverables fall outside the window", () => {
    const slug = "g2-stale-ledger-probe";
    fs.writeFileSync(
      path.join(MANIFEST_DIR, slug + ".json"),
      JSON.stringify({
        slug,
        topic: "Ancient Ledger Probe",
        files: [
          {
            path: "/tmp/gone.docx",
            title: "Ancient Ledger Probe",
            source: "test",
            at: new Date(Date.now() - 72 * 36e5).toISOString(),
          },
        ],
        updatedAt: new Date(Date.now() - 72 * 36e5).toISOString(),
      }),
    );
    const block = recentForContext({ hours: 24 });
    expect(block).not.toContain("Ancient Ledger Probe");
    try {
      fs.unlinkSync(path.join(MANIFEST_DIR, slug + ".json"));
    } catch (e) {
      logCleanupFail("stale-probe unlink", e);
    }
  });

  test("never throws — the prompt must build even with a corrupt manifest dir", () => {
    const prev = process.env.YOY_DELIVERABLE_MANIFEST_DIR;
    process.env.YOY_DELIVERABLE_MANIFEST_DIR = "/dev/null/not-a-dir";
    expect(() => recentForContext()).not.toThrow();
    expect(recentForContext()).toBe("");
    process.env.YOY_DELIVERABLE_MANIFEST_DIR = prev;
  });
});

afterAll(() => {
  delete process.env.YOY_DELIVERABLE_MANIFEST_DIR;
  try {
    fs.rmSync(MANIFEST_DIR, { recursive: true, force: true });
  } catch (e) {
    logCleanupFail("afterAll rmSync", e);
  }
  if (cleanupFails.length > 0) {
    console.warn(`[g2-report-storm-pin] cleanup failures (${cleanupFails.length}): ${cleanupFails.join(", ")}`);
  }
});

describe("[2026-11-11 B] prompt wiring (P1-B parity: both assembly paths)", () => {
  const cold = fs.readFileSync(path.join(SRC, "runtime", "sdk", "data-dir-context-block.js"), "utf8");
  const fast = fs.readFileSync(path.join(SRC, "runtime", "sdk", "system-prompt-builder.js"), "utf8");
  const disp = fs.readFileSync(path.join(SRC, "tool-handlers", "executor-deliverable-dedup.js"), "utf8");

  test("cold path injects the ledger", () => {
    expect(cold).toMatch(/recentForContext/);
    expect(cold).toMatch(/DEDUP LEDGER|dedup ledger/);
  });

  test("cache-hit fast path injects the SAME ledger (cached turns must not lose it)", () => {
    expect(fast).toMatch(/recentForContext/);
  });

  test("dispatcher plumbs force into the gate", () => {
    expect(disp).toMatch(/force:\s*args\?\.force/);
  });
});
