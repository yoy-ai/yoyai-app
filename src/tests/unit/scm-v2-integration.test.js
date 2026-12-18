/**
 * scm-v2-integration.test.js — SCM v2 cross-component integration tests
 *
 * Split out of scm-v2.test.js by u287 (byte-verbatim zone lift, R99 pattern).
 * The "// 8. INTEGRATION — Cross-Component" section was moved UNMODIFIED;
 * only this import header is new (minimum symbols the zone actually uses).
 */

const { MissionTracker, missionTracker } = require("../../runtime/sdk/mission-tracker.js");
const { ImportanceScorer, importanceScorer } = require("../../runtime/sdk/importance-scorer.js");
const { graduatedSummarizer } = require("../../runtime/sdk/graduated-summarizer.js");
const { QualityGuardian, qualityGuardian } = require("../../runtime/sdk/quality-guardian.js");
const { SessionBridge, sessionBridge } = require("../../runtime/sdk/session-bridge.js");

// ═══════════════════════════════════════════════════════════════════════════════
// 8. INTEGRATION — Cross-Component
// ═══════════════════════════════════════════════════════════════════════════════

describe("SCM Integration — Cross-Component", () => {
  it("5 core singletons load together without conflicts", () => {
    expect(missionTracker).toBeDefined();
    expect(importanceScorer).toBeDefined();
    expect(graduatedSummarizer).toBeDefined();
    expect(qualityGuardian).toBeDefined();
    expect(sessionBridge).toBeDefined();
  });


  it("MissionTracker → SessionBridge pipeline", async () => {
    const tracker = new MissionTracker();
    await tracker.createMission("Integration test mission");
    tracker.addDecision("Use test framework", 0.9);

    const serialized = tracker.serialize();
    expect(serialized.length).toBeGreaterThan(0);

    // Bridge should be able to use mission tracker instance
    const bridge = new SessionBridge();
    const snapshot = await bridge.createSnapshot({
      history: [
        { role: "user", content: "Build integration test" },
        { role: "assistant", content: "Starting now" },
      ],
      missionTracker: tracker,
    });
    expect(snapshot).toBeDefined();
    expect(snapshot.missions.length).toBeGreaterThan(0);
  });



  it("Full SCM pipeline: Tracker → Scorer → Guardian", async () => {
    const tracker = new MissionTracker();
    const scorer = new ImportanceScorer();
    const guardian = new QualityGuardian();

    // Step 1: Create a mission
    await tracker.createMission("Full pipeline test");

    // Step 2: Score messages
    const messages = [
      { content: "Build the login page with React", turnIndex: 0, totalTurns: 5 },
      { content: "ok", turnIndex: 1, totalTurns: 5 },
      { content: "Decision: use JWT for authentication", turnIndex: 2, totalTurns: 5 },
    ];
    const ranked = await scorer.rankByImportance(messages);
    expect(ranked.length).toBe(3);

    // Step 3: Quality check
    const report = guardian.quickCheck(ranked);
    expect(report).toBeDefined();
  });
});
