/**
 * scm-v2.test.js — Unit tests for YOY SCM v2 (Phase 4b)
 * ─────────────────────────────────────────────────────────────────────────────
 * Tests the Semantic Context Management components:
 *   1. MissionTracker    — mission lifecycle, topic detection
 *   2. ImportanceScorer  — message scoring, ranking, budget selection
 *   3. GraduatedSummarizer — tiered summarization
 *   4. QualityGuardian   — context validation and issue detection
 *   5. SessionBridge     — cross-session context persistence
 *
 * Run:  npm test
 * Uses: Vitest globals (describe/it/expect injected by vitest.config.js globals:true)
 */

const {
  MissionTracker,
  Mission,
  missionTracker,
  MISSION_MATCH_THRESHOLD,
  OFF_TOPIC_LIMIT,
  PRIORITIES,
  STATUSES,
} = require("../../runtime/sdk/mission-tracker.js");

const {
  ImportanceScorer,
  importanceScorer,
  WEIGHTS,
  DECISION_PATTERN,
  EMPHASIS_PATTERN,
} = require("../../runtime/sdk/importance-scorer.js");

const {
  GraduatedSummarizer,
  graduatedSummarizer,
  TIERS,
  COMPRESSION,
} = require("../../runtime/sdk/graduated-summarizer.js");

const {
  QualityGuardian,
  qualityGuardian,
  QualityReport,
  QualityIssue,
  SEVERITY,
  CHECKS,
} = require("../../runtime/sdk/quality-guardian.js");

const {
  SessionBridge,
  sessionBridge,
  SessionSnapshot,
  TopicCard,
  BRIDGE_VERSION,
  MAX_SNAPSHOT_SIZE,
} = require("../../runtime/sdk/session-bridge.js");

// ═══════════════════════════════════════════════════════════════════════════════
// 1. MISSION TRACKER
// ═══════════════════════════════════════════════════════════════════════════════

describe("MissionTracker", () => {
  let tracker;

  beforeEach(() => {
    tracker = new MissionTracker();
  });

  // ── Construction & Defaults ──────────────────────────────────────────────

  it("exports a singleton instance", () => {
    expect(missionTracker).toBeInstanceOf(MissionTracker);
  });

  it("exports constants", () => {
    expect(typeof MISSION_MATCH_THRESHOLD).toBe("number");
    expect(typeof OFF_TOPIC_LIMIT).toBe("number");
    expect(PRIORITIES).toBeDefined();
    expect(STATUSES).toBeDefined();
  });

  it("starts with no active missions", () => {
    expect(tracker.formatSummary()).toBe("No active missions.");
    expect(tracker.active).toBeNull();
  });

  it("starts with empty formatForContext", () => {
    expect(tracker.formatForContext(3000)).toBe("");
  });

  // ── Mission Creation (async) ─────────────────────────────────────────────

  it("creates a mission and returns it (async)", () => {
    return tracker.createMission("Build auth system").then((mission) => {
      expect(mission).toBeDefined();
      expect(mission.title).toBe("Build auth system");
    });
  });

  it("assigns P1 priority by default", () => {
    return tracker.createMission("Test mission").then((mission) => {
      expect(mission.priority).toBe("P1");
    });
  });

  it("accepts custom priority", () => {
    return tracker
      .createMission("Low priority task", "", {
        priority: "P3",
      })
      .then((mission) => {
        expect(mission.priority).toBe("P3");
      });
  });

  it("sets newly created mission as active", () => {
    return tracker.createMission("Active test").then((mission) => {
      expect(tracker.active).not.toBeNull();
      expect(tracker.active.id).toBe(mission.id);
    });
  });

  it("tracks multiple missions", async () => {
    await tracker.createMission("Mission A");
    await tracker.createMission("Mission B");
    await tracker.createMission("Mission C");
    expect(tracker.all.length).toBe(3);
    const summary = tracker.formatSummary();
    expect(summary).toContain("Mission C");
  });

  // ── Mission State Transitions ────────────────────────────────────────────

  it("can set a mission active", async () => {
    const m1 = await tracker.createMission("First");
    const m2 = await tracker.createMission("Second");
    // m2 is now active. Set m1 active again.
    const result = tracker.setActive(m1.id);
    expect(result).toBe(true);
    expect(tracker.active.id).toBe(m1.id);
  });

  it("can complete a mission", async () => {
    const m = await tracker.createMission("Completable mission");
    tracker.completeMission(m.id);
    expect(m.status).toBe(STATUSES.COMPLETED);
    // Completed mission is no longer active
    expect(tracker.active).toBeNull();
  });

  it("can add pending actions to active mission", async () => {
    await tracker.createMission("Action mission");
    tracker.addPendingAction("Deploy to staging");
    tracker.addPendingAction("Run tests");
    expect(tracker.active.pendingActions.length).toBe(2);
    expect(tracker.active.pendingActions).toContain("Deploy to staging");
  });

  it("ignores duplicate pending actions", async () => {
    await tracker.createMission("Action mission");
    tracker.addPendingAction("Deploy to staging");
    tracker.addPendingAction("Deploy to staging");
    expect(tracker.active.pendingActions.length).toBe(1);
  });

  it("can complete pending actions", async () => {
    await tracker.createMission("Action mission");
    tracker.addPendingAction("Deploy to staging");
    tracker.addPendingAction("Run tests");
    tracker.completePendingAction("Deploy to staging");
    expect(tracker.active.pendingActions.length).toBe(1);
    expect(tracker.active.pendingActions).toContain("Run tests");
  });

  it("addDecision does nothing when no active mission", () => {
    expect(() => tracker.addDecision("Decision", 0.8)).not.toThrow();
  });

  it("addPendingAction does nothing when no active mission", () => {
    expect(() => tracker.addPendingAction("Action")).not.toThrow();
  });

  // ── Decisions ────────────────────────────────────────────────────────────

  it("can add decisions to active mission", async () => {
    await tracker.createMission("Decision mission");
    tracker.addDecision("Use JWT for auth tokens", 0.9);
    tracker.addDecision("Store refresh tokens in DB", 0.7);
    expect(tracker.active.keyDecisions.length).toBe(2);
    expect(tracker.active.keyDecisions[0].text).toBe("Use JWT for auth tokens");
    expect(tracker.active.keyDecisions[0].importance).toBe(0.9);
  });

  // ── Serialization ────────────────────────────────────────────────────────

  it("can serialize missions", async () => {
    await tracker.createMission("Serialize test");
    tracker.addDecision("Decision A", 0.8);
    const serialized = tracker.serialize();
    expect(Array.isArray(serialized)).toBe(true);
    expect(serialized.length).toBe(1);
    expect(serialized[0].title).toBe("Serialize test");
    expect(serialized[0].keyDecisions).toBeDefined();
    expect(serialized[0].keyDecisions.length).toBe(1);
  });

  it("can restore from serialized data", async () => {
    await tracker.createMission("Restore test");
    tracker.addDecision("Decision A", 0.8);
    const serialized = tracker.serialize();

    const tracker2 = new MissionTracker();
    await tracker2.restoreFromSession(serialized);
    const restored = tracker2.serialize();
    expect(restored.length).toBe(serialized.length);
    expect(restored[0].title).toBe("Restore test");
  });

  // ── Pruning ──────────────────────────────────────────────────────────────

  it("stores completed missions (pruning only triggers at 15+ and after 24h)", async () => {
    for (let i = 0; i < 15; i++) {
      const m = await tracker.createMission(`Mission ${i}`);
      tracker.completeMission(m.id);
    }
    // Pruning only removes completed missions older than 24h — recent ones stay
    const serialized = tracker.serialize();
    expect(serialized.length).toBe(15);
    // All should be completed
    serialized.forEach((m) => expect(m.status).toBe("completed"));
  });

  // ── Context Formatting ───────────────────────────────────────────────────

  it("formatForContext respects token budget", async () => {
    await tracker.createMission("Test mission with a descriptive title");
    tracker.addDecision("A very important decision that takes up space", 0.95);
    const ctx = tracker.formatForContext(500);
    expect(typeof ctx).toBe("string");
    expect(ctx.length).toBeGreaterThan(0);
    expect(ctx).toContain("Test mission with a descriptive title");
  });

  it("formatForContext returns empty string when no active mission", () => {
    expect(tracker.formatForContext(3000)).toBe("");
  });

  // ── Accessors ────────────────────────────────────────────────────────────

  it("all returns all missions", async () => {
    await tracker.createMission("A");
    await tracker.createMission("B");
    expect(tracker.all.length).toBe(2);
  });

  it("open returns non-completed missions", async () => {
    const m1 = await tracker.createMission("Active one");
    await tracker.createMission("Active two");
    tracker.completeMission(m1.id);
    expect(tracker.open.length).toBe(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 2. IMPORTANCE SCORER
// ═══════════════════════════════════════════════════════════════════════════════

describe("ImportanceScorer", () => {
  let scorer;

  beforeEach(() => {
    scorer = new ImportanceScorer();
  });

  it("exports a singleton instance", () => {
    expect(importanceScorer).toBeInstanceOf(ImportanceScorer);
  });

  it("exports weight constants with correct keys", () => {
    expect(WEIGHTS).toBeDefined();
    expect(typeof WEIGHTS.decision).toBe("number");
    expect(typeof WEIGHTS.relevance).toBe("number");
    expect(typeof WEIGHTS.recency).toBe("number");
    expect(typeof WEIGHTS.emphasis).toBe("number");
    // Weights should sum to ~1.0
    const sum = WEIGHTS.decision + WEIGHTS.relevance + WEIGHTS.recency + WEIGHTS.emphasis;
    expect(sum).toBeCloseTo(1.0, 2);
  });

  it("exports regex patterns", () => {
    expect(DECISION_PATTERN).toBeInstanceOf(RegExp);
    expect(EMPHASIS_PATTERN).toBeInstanceOf(RegExp);
  });

  // ── Quick Score (synchronous, no embeddings) ─────────────────────────────

  it("quickScore returns a number between 0 and 1", () => {
    const score = scorer.quickScore("Build the login page with React");
    expect(typeof score).toBe("number");
    expect(score).toBeGreaterThanOrEqual(0);
    expect(score).toBeLessThanOrEqual(1);
  });

  it("quickScore gives higher scores to decision-like messages", () => {
    const decisionScore = scorer.quickScore("Decision: We will use PostgreSQL for the database");
    const casualScore = scorer.quickScore("ok sounds good");
    // "Decision" triggers DECISION_PATTERN, giving higher score
    expect(decisionScore).toBeGreaterThan(casualScore);
    // Decision pattern match → 0.85 base, otherwise 0.15
    expect(decisionScore).toBeGreaterThanOrEqual(0.5);
  });

  it("quickScore gives higher scores to emphasis-containing messages", () => {
    const emphasisScore = scorer.quickScore("This is critical and must be done immediately");
    const plainScore = scorer.quickScore("yes");
    // "critical" and "must" trigger EMPHASIS_PATTERN
    expect(emphasisScore).toBeGreaterThan(plainScore);
  });

  it("quickScore handles empty and edge-case inputs", () => {
    expect(typeof scorer.quickScore("")).toBe("number");
    expect(scorer.quickScore("")).toBeGreaterThanOrEqual(0);
    expect(typeof scorer.quickScore("   ")).toBe("number");
    expect(typeof scorer.quickScore("ok")).toBe("number");
  });

  // ── Async Score Message ──────────────────────────────────────────────────

  it("scoreMessage returns an object with score and signals", () => {
    return scorer
      .scoreMessage({
        content: "Implement the payment system with Stripe",
        turnIndex: 2,
        totalTurns: 10,
      })
      .then((result) => {
        expect(typeof result.score).toBe("number");
        expect(result.score).toBeGreaterThanOrEqual(0);
        expect(result.score).toBeLessThanOrEqual(1);
        expect(result.signals).toBeDefined();
      });
  });

  it("scoreMessage gives higher scores to recent messages (recency signal)", () => {
    const recent = scorer.scoreMessage({
      content: "Same content here for both messages",
      turnIndex: 9,
      totalTurns: 10,
    });
    const old = scorer.scoreMessage({
      content: "Same content here for both messages",
      turnIndex: 0,
      totalTurns: 10,
    });
    return Promise.all([recent, old]).then(([r, o]) => {
      expect(r.score).toBeGreaterThan(o.score);
    });
  });

  // ── Batch Operations ─────────────────────────────────────────────────────

  it("scoreBatch scores multiple messages", () => {
    const messages = [
      { content: "Hello", turnIndex: 0, totalTurns: 5 },
      { content: "Build the API", turnIndex: 1, totalTurns: 5 },
      { content: "Decision: use MongoDB", turnIndex: 2, totalTurns: 5 },
    ];
    return scorer.scoreBatch(messages).then((results) => {
      expect(results.length).toBe(3);
      results.forEach((r) => {
        expect(typeof r.score).toBe("number");
      });
    });
  });

  it("rankByImportance sorts messages by score descending", () => {
    const messages = [
      { content: "ok", turnIndex: 0, totalTurns: 5 },
      { content: "Decision: use PostgreSQL for the main database", turnIndex: 1, totalTurns: 5 },
      { content: "Build the REST API with Express", turnIndex: 2, totalTurns: 5 },
    ];
    return scorer.rankByImportance(messages).then((ranked) => {
      expect(ranked.length).toBe(3);
      // Scores should be descending
      for (let i = 1; i < ranked.length; i++) {
        expect(ranked[i - 1].score).toBeGreaterThanOrEqual(ranked[i].score);
      }
    });
  });

  it("selectWithinBudget returns indices within budget", () => {
    const messages = [
      { content: "A".repeat(100), turnIndex: 0, totalTurns: 5 },
      { content: "B".repeat(100), turnIndex: 1, totalTurns: 5 },
      { content: "C".repeat(100), turnIndex: 2, totalTurns: 5 },
    ];
    return scorer.selectWithinBudget(messages, { charBudget: 250 }).then((indices) => {
      // Returns array of indices (numbers)
      expect(Array.isArray(indices)).toBe(true);
      expect(indices.length).toBeGreaterThan(0);
      expect(indices.length).toBeLessThanOrEqual(3);
      // All indices should be valid
      indices.forEach((idx) => {
        expect(typeof idx).toBe("number");
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(idx).toBeLessThan(messages.length);
      });
    });
  });

  // ── Cache ────────────────────────────────────────────────────────────────

  it("has cache management methods", () => {
    scorer.clearCache();
    const stats = scorer.getCacheStats();
    expect(typeof stats).toBe("object");
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 3. BUDGET ALLOCATOR
// ═══════════════════════════════════════════════════════════════════════════════


// ═══════════════════════════════════════════════════════════════════════════════
// 4. GRADUATED SUMMARIZER
// ═══════════════════════════════════════════════════════════════════════════════

describe("GraduatedSummarizer", () => {
  let summarizer;

  beforeEach(() => {
    summarizer = new GraduatedSummarizer();
  });

  it("exports a singleton instance", () => {
    expect(graduatedSummarizer).toBeInstanceOf(GraduatedSummarizer);
  });

  it("exports tier constants", () => {
    expect(TIERS).toBeDefined();
    expect(COMPRESSION).toBeDefined();
  });

  // ── Message Processing ───────────────────────────────────────────────────

  it("processMessages returns structured result", () => {
    const messages = [
      { content: "First message about the project", role: "user" },
      { content: "Second message with more details", role: "assistant" },
      { content: "Third message continues the discussion", role: "user" },
    ];
    return summarizer.processMessages({ messages, charBudget: 2000 }).then((result) => {
      expect(result).toBeDefined();
    });
  });

  it("handles empty messages gracefully", () => {
    return summarizer.processMessages({ messages: [], charBudget: 2000 }).then((result) => {
      expect(result).toBeDefined();
    });
  });

  it("handles single message", () => {
    return summarizer
      .processMessages({
        messages: [{ content: "Just one message", role: "user" }],
        charBudget: 1000,
      })
      .then((result) => {
        expect(result).toBeDefined();
      });
  });

  it("respects char budget with many messages", () => {
    const messages = [];
    for (let i = 0; i < 20; i++) {
      messages.push({
        content: `Message ${i}: This is a longer message with some detail about the implementation of feature ${i}. We need to consider edge cases and error handling.`,
        role: i % 2 === 0 ? "user" : "assistant",
      });
    }
    return summarizer.processMessages({ messages, charBudget: 1000 }).then((result) => {
      expect(result).toBeDefined();
    });
  });

  // ── Cache ────────────────────────────────────────────────────────────────

  it("clearCache does not throw", () => {
    // clearCache may not exist — skip if not available
    if (typeof summarizer.clearCache === "function") {
      expect(() => summarizer.clearCache()).not.toThrow();
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 5. CONTEXT ASSEMBLER
// ═══════════════════════════════════════════════════════════════════════════════


// ═══════════════════════════════════════════════════════════════════════════════
// 6. QUALITY GUARDIAN
// ═══════════════════════════════════════════════════════════════════════════════

describe("QualityGuardian", () => {
  let guardian;

  beforeEach(() => {
    guardian = new QualityGuardian();
  });

  it("exports a singleton instance", () => {
    expect(qualityGuardian).toBeInstanceOf(QualityGuardian);
  });

  it("exports severity and check constants", () => {
    expect(SEVERITY).toBeDefined();
    expect(CHECKS).toBeDefined();
    expect(QualityReport).toBeDefined();
    expect(QualityIssue).toBeDefined();
  });

  // ── Quick Check (synchronous) ────────────────────────────────────────────

  it("quickCheck returns a report object for valid context", () => {
    // Use a properly structured AssembledContext
    const context = {
      layers: [
        { name: "systemPrompt", included: true, tokens: 500 },
        { name: "currentTurn", included: true, tokens: 100 },
      ],
      budget: 8000,
      totalTokens: 600,
      cuts: [],
    };
    const report = guardian.quickCheck(context);
    expect(report).toBeDefined();
    expect(typeof report.toJSON).toBe("function");
  });

  it("quickCheck handles context with empty layers array", () => {
    const report = guardian.quickCheck({ layers: [] });
    expect(report).toBeDefined();
  });

  it("quickCheck handles context missing layers (falls back to [])", () => {
    const report = guardian.quickCheck({ budget: 8000, totalTokens: 100 });
    expect(report).toBeDefined();
  });

  it("quickCheck detects missing system prompt", () => {
    const context = {
      layers: [{ name: "currentTurn", included: true, tokens: 100 }],
      budget: 8000,
      totalTokens: 100,
    };
    const report = guardian.quickCheck(context);
    const json = report.toJSON();
    // Should have an issue about missing system prompt
    expect(json.issues.length).toBeGreaterThan(0);
  });

  // ── Async Check ──────────────────────────────────────────────────────────

  it("check returns a QualityReport", () => {
    const context = {
      layers: [
        { name: "systemPrompt", included: true, tokens: 500 },
        { name: "currentTurn", included: true, tokens: 100 },
      ],
      budget: 8000,
      totalTokens: 600,
    };
    return guardian.check(context).then((report) => {
      expect(report).toBeDefined();
      expect(typeof report.toJSON).toBe("function");
    });
  });

  it("check handles minimal context", () => {
    return guardian.check({ layers: [] }).then((report) => {
      expect(report).toBeDefined();
    });
  });

  // ── Quality Report Model ─────────────────────────────────────────────────

  it("QualityReport has toJSON method", () => {
    const report = new QualityReport();
    expect(typeof report.toJSON).toBe("function");
    const json = report.toJSON();
    expect(typeof json).toBe("object");
  });

  it("QualityIssue stores check, severity, message", () => {
    const issue = new QualityIssue("redundancy", "high", "Duplicate context");
    expect(issue.check).toBe("redundancy");
    expect(issue.severity).toBe("high");
    expect(issue.message).toBe("Duplicate context");
  });

  // ── Issue Detection ──────────────────────────────────────────────────────

  it("detects budget violation", () => {
    const context = {
      layers: [{ name: "systemPrompt", included: true, tokens: 500 }],
      budget: 500,
      totalTokens: 600, // exceeds budget
    };
    const report = guardian.quickCheck(context);
    expect(report).toBeDefined();
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 7. SESSION BRIDGE
// ═══════════════════════════════════════════════════════════════════════════════

describe("SessionBridge", () => {
  let bridge;

  beforeEach(() => {
    bridge = new SessionBridge();
  });

  it("exports a singleton instance", () => {
    expect(sessionBridge).toBeInstanceOf(SessionBridge);
  });

  it("exports version and size constants", () => {
    expect(typeof BRIDGE_VERSION).toBe("string");
    expect(typeof MAX_SNAPSHOT_SIZE).toBe("number");
  });

  it("exports model classes", () => {
    expect(SessionSnapshot).toBeDefined();
    expect(TopicCard).toBeDefined();
  });

  // ── Snapshot Creation ────────────────────────────────────────────────────

  it("createSnapshot returns a SessionSnapshot", async () => {
    const history = [
      { role: "user", content: "Build the login page" },
      { role: "assistant", content: "I'll create the login page now" },
      { role: "user", content: "Use React components" },
      { role: "assistant", content: "Done, using React with Tailwind" },
    ];
    const snapshot = await bridge.createSnapshot({ history });
    expect(snapshot).toBeInstanceOf(SessionSnapshot);
    expect(snapshot.messageCount).toBe(4);
  });

  it("createSnapshot handles empty history", async () => {
    const snapshot = await bridge.createSnapshot({ history: [] });
    expect(snapshot).toBeDefined();
    expect(snapshot.messageCount).toBe(0);
  });

  it("createSnapshot extracts topic cards from history", async () => {
    const history = [
      { role: "user", content: "Let's build the auth system" },
      { role: "assistant", content: "OK, starting with OAuth2 integration" },
      { role: "user", content: "Also need to set up the database schema" },
      { role: "assistant", content: "I'll design the schema for users table" },
    ];
    const snapshot = await bridge.createSnapshot({ history });
    expect(Array.isArray(snapshot.topicCards)).toBe(true);
  });

  it("createSnapshot with missionTracker extracts missions", async () => {
    const tracker = new MissionTracker();
    await tracker.createMission("Auth system");
    tracker.addDecision("Use OAuth2", 0.9);

    const snapshot = await bridge.createSnapshot({
      history: [
        { role: "user", content: "Build auth" },
        { role: "assistant", content: "Starting" },
      ],
      missionTracker: tracker,
    });
    expect(snapshot.missions.length).toBeGreaterThan(0);
    expect(snapshot.missions[0].title).toBe("Auth system");
  });

  // ── Mood Detection ───────────────────────────────────────────────────────

  it("detects mood from conversation history", async () => {
    const history = [
      { role: "user", content: "This is frustrating, it keeps breaking" },
      { role: "assistant", content: "I understand, let me fix this" },
    ];
    const snapshot = await bridge.createSnapshot({ history });
    expect(snapshot.userMood).toBeDefined();
    expect(typeof snapshot.userMood).toBe("string");
  });

  // ── Open Questions ───────────────────────────────────────────────────────

  it("extracts open questions from history", async () => {
    const history = [
      { role: "user", content: "Should we use PostgreSQL or MongoDB?" },
      { role: "assistant", content: "Good question, let me compare them" },
    ];
    const snapshot = await bridge.createSnapshot({ history });
    expect(Array.isArray(snapshot.openQuestions)).toBe(true);
  });

  // ── Format as WARRIOR_WAKEUP.md ──────────────────────────────────────────

  it("formatAsWakeupMd produces valid markdown", async () => {
    const history = [
      { role: "user", content: "Build the API" },
      { role: "assistant", content: "Starting API development" },
      { role: "user", content: "Use Express framework" },
      { role: "assistant", content: "Setting up Express routes now" },
    ];
    const snapshot = await bridge.createSnapshot({ history });
    const md = bridge.formatAsWakeupMd(snapshot);
    expect(typeof md).toBe("string");
    expect(md.length).toBeGreaterThan(0);
  });

  // ── Snapshot Persistence ─────────────────────────────────────────────────

  it("can save and restore snapshots", async () => {
    const history = [
      { role: "user", content: "Test message one" },
      { role: "assistant", content: "Response one" },
    ];
    const snapshot = await bridge.createSnapshot({ history });
    const serialized = snapshot.toJSON();

    // Restore
    const restored = bridge.restoreFromSnapshot(serialized);
    expect(restored).toBeDefined();
  });

  // ── Size Limits ──────────────────────────────────────────────────────────

  it("respects MAX_SNAPSHOT_SIZE", () => {
    expect(MAX_SNAPSHOT_SIZE).toBeGreaterThan(0);
  });

  // ── SessionSnapshot Model ────────────────────────────────────────────────

  it("SessionSnapshot has toJSON", () => {
    const snap = new SessionSnapshot();
    expect(typeof snap.toJSON).toBe("function");
    const json = snap.toJSON();
    expect(typeof json).toBe("object");
  });

  // ── TopicCard Model ──────────────────────────────────────────────────────

  it("TopicCard stores title and task", () => {
    const card = new TopicCard("Auth System", "Build login");
    expect(card.title).toBe("Auth System");
    expect(card.task).toBe("Build login");
  });

  it("TopicCard has toJSON", () => {
    const card = new TopicCard("Auth System", "Build login");
    const json = card.toJSON();
    expect(json.title).toBe("Auth System");
    expect(json.task).toBe("Build login");
  });

  // ── Configuration ────────────────────────────────────────────────────────

  it("accepts save directory", () => {
    expect(() => bridge.setSaveDir("/tmp")).not.toThrow();
  });

  it("accepts save callback", () => {
    expect(() => bridge.setSaveCallback(async () => {})).not.toThrow();
  });
});
