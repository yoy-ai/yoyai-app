/**
 * [CTX-V3 W3-1] Two-tier safety net.
 *
 * BEFORE: one hard cliff at 95% (needsReset → structuredEmergencyCompaction
 * folds EVERYTHING except the last 10 messages). Nothing acted in 90–95%.
 *
 * Contract locked here:
 *   1. ≥90% and <95%  → safetyNetTier "s1", needsZone3Trim true, needsReset false
 *   2. ≥95%           → safetyNetTier "s2", needsReset true (the existing fold)
 *   3. S1 sheds Zone-3 (summary/topic) messages ONLY — Zone 1 never removed
 *   4. S1 never folds: resolveHistory() leaves history untouched at S1
 *   5. ordering: S1 fires before S2; S2 only at the 95% hard threshold
 */
const { describe, test, expect } = globalThis;
const ACO = require("../../runtime/sdk/aco.js");
const { resolveHistory } = require("../../runtime/sdk/compact-contract.js");
const { runGsCompression } = require("../../runtime/sdk/gs-history-compression.js");

describe("CTX-V3 W3-1 — two-tier safety net (S1 90% / S2 95%)", () => {
  test("S1 (soft) tier is selected at 90%..<95% — never needsReset", () => {
    const r = ACO.acoProcess({
      contextUtilization: 0.9,
      contextWindow: 200000,
      contextProfile: "balanced",
      history: [],
      newMessage: "x",
    });
    expect(r.safetyNetTier).toBe("s1");
    expect(r.needsZone3Trim).toBe(true);
    expect(r.needsReset).toBe(false);
    expect(r.action).toBe("compress");
  });

  test("S2 (hard) tier at ≥95% — needsReset unchanged (the existing fold)", () => {
    const r = ACO.acoProcess({
      contextUtilization: 0.95,
      contextWindow: 200000,
      contextProfile: "balanced",
      history: [],
      newMessage: "x",
    });
    expect(r.safetyNetTier).toBe("s2");
    expect(r.needsReset).toBe(true);
    expect(r.needsZone3Trim).toBe(false);
    expect(r.action).toBe("reset");
  });

  test("below 90% no safety net fires", () => {
    const r = ACO.acoProcess({
      contextUtilization: 0.899,
      contextWindow: 200000,
      contextProfile: "balanced",
      history: [],
      newMessage: "x",
    });
    expect(r.safetyNetTier).toBe(null);
    expect(r.needsZone3Trim).toBe(false);
    expect(r.needsReset).toBe(false);
  });

  test("S1 never folds — resolveHistory() leaves history untouched", async () => {
    const history = [
      { role: "user", content: "hi" },
      { role: "assistant", content: "yo" },
    ];
    const out = await resolveHistory({ needsReset: false, safetyNetTier: "s1", needsZone3Trim: true }, history, null);
    expect(out).toBe(history); // identical reference — no fold, no mutation
  });

  test("S1 dry-run in runGsCompression sheds Zone-3 only (short history, no GSM)", async () => {
    // 3 summary (zone 3) + 9 full (zone 1); 12 msgs = under the GS >30 gate, so
    // the GS pipeline is skipped and the S1 fallback is the only trimmer.
    const msgs = [];
    for (let i = 0; i < 3; i++) msgs.push({ content: "s".repeat(100), _tier: "summary", seq: i + 1 });
    for (let i = 0; i < 9; i++) msgs.push({ content: "f".repeat(100), _tier: "full", seq: 4 + i });

    const agent = { _scm: {} }; // no graduatedSummarizer → GS gate false
    const out = await runGsCompression(agent, {
      cleanHistory: msgs,
      acoResult: { needsReset: false, safetyNetTier: "s1", maxHistoryChars: 1000 },
      freshSession: false,
      topicContext: null,
      _stageT: {},
    });

    expect(Array.isArray(out)).toBe(true);
    // floor = min(ZONE1_FLOOR=10, 12) = 10 survivors → only 2 oldest Zone-3 removed.
    // The floor protects message count (not zone): 1 Zone-3 message survives at the
    // boundary, all 9 Zone-1 (full) messages are untouched — never a hole.
    expect(out.length).toBe(10);
    expect(out[0]._tier).toBe("summary"); // 1 Zone-3 kept only because of the floor
    expect(out.slice(1).every((m) => m._tier === "full")).toBe(true);
    expect(out.filter((m) => m._tier === "full").length).toBe(9);
  });

  test("no S1 tier → runGsCompression returns null (no trimming, no side effect)", async () => {
    const msgs = [{ content: "s".repeat(100), _tier: "summary", seq: 1 }];
    const out = await runGsCompression(
      { _scm: {} },
      {
        cleanHistory: msgs,
        acoResult: { needsReset: false, safetyNetTier: null, maxHistoryChars: 10 },
        freshSession: false,
        topicContext: null,
        _stageT: {},
      },
    );
    expect(out).toBe(null);
  });
});
