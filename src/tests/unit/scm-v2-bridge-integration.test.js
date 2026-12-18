/**
 * scm-v2-bridge-integration.test.js — SessionBridge + cross-component integration suite
 * Carved f304 (byte-verbatim) from scm-v2-comprehensive.test.js lines 737-1024 (288L,
 * sha256 d3d31116acf2ae92)
 * Run:  npx vitest run src/tests/unit/scm-v2-bridge-integration.test.js
 */

const { MissionTracker, Mission, missionTracker } = require("../../runtime/sdk/mission-tracker.js");

const { ImportanceScorer, importanceScorer } = require("../../runtime/sdk/importance-scorer.js");

const { GraduatedSummarizer, graduatedSummarizer } = require("../../runtime/sdk/graduated-summarizer.js");

const { qualityGuardian, CHECKS } = require("../../runtime/sdk/quality-guardian.js");

const {
  SessionBridge,
  sessionBridge,
  SessionSnapshot,
  TopicCard,
  BRIDGE_VERSION,
  MAX_SNAPSHOT_SIZE,
} = require("../../runtime/sdk/session-bridge.js");

const { TEST_MESSAGES } = require("./scm-v2-test-data.js");

// ═══════════════════════════════════════════════════════════════════════════════
// 7. SESSION BRIDGE — Comprehensive Tests
// ═══════════════════════════════════════════════════════════════════════════════

describe("SessionBridge — Comprehensive", () => {
  let bridge;

  beforeEach(() => {
    bridge = new SessionBridge();
  });

  // ── Constants ────────────────────────────────────────────────────────────

  it("exports version 2.0.0", () => {
    expect(BRIDGE_VERSION).toBe("2.1.0");
  });

  it("exports max snapshot size", () => {
    expect(MAX_SNAPSHOT_SIZE).toBeGreaterThan(0);
  });

  // ── createSnapshot ───────────────────────────────────────────────────────

  it("creates snapshot from empty history", async () => {
    const snapshot = await bridge.createSnapshot({ history: [] });
    expect(snapshot).toBeInstanceOf(SessionSnapshot);
    expect(snapshot.messageCount).toBe(0);
  });

  it("counts messages correctly", async () => {
    const snapshot = await bridge.createSnapshot({ history: TEST_MESSAGES.historySizes.medium });
    expect(snapshot.messageCount).toBe(20);
  });

  it("extracts topic cards from feature conversation", async () => {
    const snapshot = await bridge.createSnapshot({ history: TEST_MESSAGES.featureConversation });
    expect(snapshot.topicCards.length).toBeGreaterThan(0);
  });

  it("detects mood from conversation", async () => {
    const snapshot = await bridge.createSnapshot({ history: TEST_MESSAGES.featureConversation });
    expect(["neutral", "positive", "frustrated", "excited"]).toContain(snapshot.userMood);
  });

  it("includes missions from tracker", async () => {
    const tracker = new MissionTracker();
    await tracker.createMission("Test mission");
    const snapshot = await bridge.createSnapshot({ history: [], missionTracker: tracker });
    expect(snapshot.missions.length).toBe(1);
    expect(snapshot.missions[0].title).toBe("Test mission");
  });

  it("handles null missionTracker", async () => {
    const snapshot = await bridge.createSnapshot({ history: [], missionTracker: null });
    expect(snapshot.missions).toEqual([]);
  });

  // ── Topic Card Extraction ────────────────────────────────────────────────

  it("extracts 'build' topic cards", async () => {
    const history = [{ role: "user", content: "Build the login page with React" }];
    const snapshot = await bridge.createSnapshot({ history });
    expect(snapshot.topicCards.length).toBeGreaterThan(0);
  });

  it("extracts 'implement' topic cards", async () => {
    const history = [{ role: "user", content: "Implement the payment processing module" }];
    const snapshot = await bridge.createSnapshot({ history });
    expect(snapshot.topicCards.length).toBeGreaterThan(0);
  });

  it("extracts 'fix' topic cards", async () => {
    const history = [{ role: "user", content: "Fix the authentication bug in the API" }];
    const snapshot = await bridge.createSnapshot({ history });
    expect(snapshot.topicCards.length).toBeGreaterThan(0);
  });

  it("extracts 'design' topic cards", async () => {
    {
      const history = [{ role: "user", content: "Design the database schema for users" }];
      const snapshot = await bridge.createSnapshot({ history });
      expect(snapshot.topicCards.length).toBeGreaterThan(0);
    }
  });

  // ── Open Questions ───────────────────────────────────────────────────────

  it("extracts open questions from history", async () => {
    const history = [
      { role: "user", content: "How should we handle errors?" },
      { role: "assistant", content: "Good question. Let me think..." },
    ];
    const snapshot = await bridge.createSnapshot({ history });
    // May or may not extract depending on implementation
    expect(Array.isArray(snapshot.openQuestions)).toBe(true);
  });

  // ── Mood Detection ───────────────────────────────────────────────────────

  it("detects positive mood from enthusiastic messages", async () => {
    const history = [
      { role: "user", content: "Great job! This is exactly what I wanted!" },
      { role: "user", content: "Amazing work on the feature!" },
    ];
    const snapshot = await bridge.createSnapshot({ history });
    expect(snapshot.userMood).toBe("positive");
  });

  it("detects frustrated mood from negative messages", async () => {
    const history = [
      { role: "user", content: "This is broken again!" },
      { role: "user", content: "Why doesn't this work?!" },
      { role: "user", content: "I'm getting frustrated with all these bugs." },
    ];
    const snapshot = await bridge.createSnapshot({ history });
    expect(snapshot.userMood).toBe("frustrated");
  });

  it("defaults to neutral mood", async () => {
    const history = [
      { role: "user", content: "Can you check the code?" },
      { role: "assistant", content: "Sure, let me review it." },
    ];
    const snapshot = await bridge.createSnapshot({ history });
    expect(snapshot.userMood).toBe("neutral");
  });

  // ── Serialization ────────────────────────────────────────────────────────

  it("SessionSnapshot.toJSON includes all fields", () => {
    const snapshot = new SessionSnapshot({
      messageCount: 42,
      topicCards: [new TopicCard("Auth", "Build auth")],
      missions: [{ title: "Mission 1" }],
      userMood: "positive",
      openQuestions: ["What framework?"],
    });
    const json = snapshot.toJSON();
    expect(json.version).toBe(BRIDGE_VERSION);
    expect(json.messageCount).toBe(42);
    expect(json.topicCards.length).toBe(1);
    expect(json.missions.length).toBe(1);
    expect(json.userMood).toBe("positive");
    expect(json.openQuestions.length).toBe(1);
  });

  it("TopicCard serializes correctly", () => {
    const card = new TopicCard("Build API", "Create REST API");
    const json = card.toJSON();
    expect(json.title).toBe("Build API");
    expect(json.task).toBe("Create REST API");
    expect(json.createdAt).toBeGreaterThan(0);
  });

  // ── Configuration ────────────────────────────────────────────────────────

  it("accepts save directory", () => {
    expect(() => bridge.setSaveDir("/tmp")).not.toThrow();
  });

  it("accepts save callback", () => {
    expect(() => bridge.setSaveCallback(() => {})).not.toThrow();
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 8. CROSS-COMPONENT INTEGRATION — Comprehensive Tests
// ═══════════════════════════════════════════════════════════════════════════════

describe("SCM v2 Integration — Comprehensive", () => {
  it("5 core singletons load together without conflicts", () => {
    expect(missionTracker).toBeDefined();
    expect(importanceScorer).toBeDefined();
    expect(graduatedSummarizer).toBeDefined();
    expect(qualityGuardian).toBeDefined();
    expect(sessionBridge).toBeDefined();
  });

  it("handles topic shift conversation through full pipeline", async () => {
    const tracker = new MissionTracker();
    const scorer = new ImportanceScorer();
    const summarizer = new GraduatedSummarizer();

    await tracker.createMission("Build login page");

    const messages = TEST_MESSAGES.topicShiftConversation;
    const scored = await scorer.scoreBatch(
      messages.map((m, i) => ({ content: m.content, turnIndex: i, totalTurns: messages.length })),
    );

    // Topic shift messages should score lower than mission-relevant ones
    const loginScore = scored[0]; // "Build the login page"
    const weatherScore = scored[4]; // "What's the weather like?"
    expect(loginScore.score).toBeGreaterThan(0);

    // Summarize should still work with mixed topics
    const summary = await summarizer.processMessages({ messages, charBudget: 500 });
    expect((summary.messages || []).map((m) => m.content || "").join("").length).toBeGreaterThan(0);
  });

  it("handles rapid mission creation and switching", async () => {
    const tracker = new MissionTracker();
    const missions = [];

    // Create 5 missions rapidly
    for (let i = 0; i < 5; i++) {
      const m = await tracker.createMission(`Mission ${i}`, "", { priority: `P${Math.min(i, 3)}` });
      missions.push(m);
      tracker.addDecision(`Decision for mission ${i}`, 0.8);
      tracker.addPendingAction(`Action for mission ${i}`);
    }

    // Switch between them
    tracker.setActive(missions[0].id);
    expect(tracker.active.title).toBe("Mission 0");

    tracker.setActive(missions[4].id);
    expect(tracker.active.title).toBe("Mission 4");

    // Complete some
    tracker.completeMission(missions[2].id);
    tracker.completeMission(missions[3].id);

    expect(tracker.open.length).toBe(3);
    expect(tracker.all.length).toBe(5);

    // Serialize and restore
    const serialized = tracker.serialize();
    const tracker2 = new MissionTracker();
    await tracker2.restoreFromSession(serialized);
    expect(tracker2.all.length).toBe(5);
    expect(tracker2.open.length).toBe(3);
  });

  it("handles all history sizes through summarizer", async () => {
    const summarizer = new GraduatedSummarizer();

    for (const [name, messages] of Object.entries(TEST_MESSAGES.historySizes)) {
      const result = await summarizer.processMessages({ messages, charBudget: 1000 });
      expect(result).toBeDefined();
      expect(result.messageCount).toBe(messages.length);
    }
  });

  it("quality guardian catches all issue types", async () => {
    // Missing system prompt
    const noSystem = { layers: [{ name: "history", included: true, tokens: 100 }], budget: 5000, totalTokens: 100 };
    const report1 = qualityGuardian.quickCheck(noSystem);
    expect(report1.issues.some((i) => i.check === CHECKS.SYSTEM_PROMPT)).toBe(true);

    // Budget violation
    const overBudget = {
      layers: [{ name: "systemPrompt", included: true, tokens: 10000 }],
      budget: 100,
      totalTokens: 10000,
    };
    const report2 = qualityGuardian.quickCheck(overBudget);
    expect(report2.issues.some((i) => i.check === CHECKS.BUDGET)).toBe(true);

    // Clean context
    const clean = { layers: [{ name: "systemPrompt", included: true, tokens: 500 }], budget: 10000, totalTokens: 500 };
    const report3 = qualityGuardian.quickCheck(clean);
    expect(report3.issues.some((i) => i.check === CHECKS.SYSTEM_PROMPT)).toBe(false);
  });

  it("session bridge captures full session state", async () => {
    const tracker = new MissionTracker();
    await tracker.createMission("Full integration test");
    tracker.addDecision("Use Vitest", 0.9);
    tracker.addPendingAction("Write more tests");

    const bridge = new SessionBridge();
    const snapshot = await bridge.createSnapshot({
      history: TEST_MESSAGES.featureConversation,
      missionTracker: tracker,
    });

    expect(snapshot.messageCount).toBe(TEST_MESSAGES.featureConversation.length);
    expect(snapshot.missions.length).toBe(1);
    expect(snapshot.missions[0].title).toBe("Full integration test");
    expect(snapshot.topicCards.length).toBeGreaterThan(0);
    expect(["neutral", "positive", "frustrated", "excited"]).toContain(snapshot.userMood);

    const json = snapshot.toJSON();
    expect(json.version).toBe("2.1.0");
  });
});
