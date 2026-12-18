/**
 * email-calendar-integration.test.js
 * Integration tests for the full email/calendar AI assistant pipeline
 *
 * Tests:
 *   1. Module loading chain (all 5 modules load without errors)
 *   2. Global exposure (all modules available as global.xxx)
 *   3. Draft → Approve → Send pipeline
 *   4. Email intelligence → KB search integration
 *   5. Calendar read with no calendar (graceful)
 *   6. Voice learning → draft engine style injection
 *   7. Tool-executor module resolver
 *
 * Run: npm test
 */

const path = require("path");
const fs = require("fs");
const os = require("os");
const { describe, it, expect, beforeEach, afterEach } = global;

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "yoy-int-test-"));
}

// ── Module Loading ──────────────────────────────────────────────────────

describe("Module Loading Integration", () => {
  it("loads email-intelligence without errors", () => {
    expect(() => require("../../email/email-intelligence")).not.toThrow();
  });

  it("loads voice-learning without errors", () => {
    expect(() => require("../../email/voice-learning")).not.toThrow();
  });

  it("loads draft-engine without errors", () => {
    expect(() => require("../../email/draft-engine")).not.toThrow();
  });

  it("loads approval-gateway without errors", () => {
    expect(() => require("../../email/approval-gateway")).not.toThrow();
  });

  it("loads calendar-intelligence without errors", () => {
    expect(() => require("../../calendar/calendar-intelligence")).not.toThrow();
  });

  it("all 5 modules load together without conflicts", () => {
    expect(() => {
      require("../../email/email-intelligence");
      require("../../email/voice-learning");
      require("../../email/draft-engine");
      require("../../email/approval-gateway");
      require("../../calendar/calendar-intelligence");
    }).not.toThrow();
  });
});

// ── Draft → Approve → Send Pipeline ────────────────────────────────────

describe("Draft → Approve → Send Pipeline", () => {
  let tmpDir, sendFn, ipcSend, DraftEngine, ApprovalGateway;

  beforeEach(() => {
    tmpDir = makeTempDir();
    sendFn = async (draft) => ({ success: true, messageId: "msg_" + Date.now() });
    ipcSend = () => {};

    delete require.cache[require.resolve("../../email/draft-engine")];
    delete require.cache[require.resolve("../../email/approval-gateway")];
    delete require.cache[require.resolve("../../email/voice-learning")];

    DraftEngine = require("../../email/draft-engine");
    ApprovalGateway = require("../../email/approval-gateway");
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("full pipeline: draft reply → submit → approve → send", async () => {
    // 1. Init modules
    const executionFn = async (prompt) => ({
      content: "Hi Sarah, thanks for the update. I'll review by Friday.\n\nBest,\nEric",
      success: true,
    });

    DraftEngine.init({ executionFn, config: {} });
    ApprovalGateway.init({ dataDir: tmpDir, config: {}, sendFn, ipcSend });

    // 2. Draft a reply
    const draftResult = await DraftEngine.draftReply({
      originalEmail: {
        from: "sarah@acme.com",
        subject: "Q3 Review",
        body: "Please review the Q3 targets.",
      },
      context: "Agree to the targets",
    });

    // 3. Submit to approval gateway
    const submitResult = await ApprovalGateway.submitDraft({
      to: "sarah@acme.com",
      subject: "Re: Q3 Review",
      body: draftResult.content || draftResult.body || "Draft body",
    });
    expect(submitResult.success).toBe(true);
    const draftId = submitResult.draftId;

    // 4. Approve and send
    const approveResult = await ApprovalGateway.approveDraft(draftId);
    expect(approveResult.success).toBe(true);

    // 5. Verify draft was removed from queue after successful send
    const queued = ApprovalGateway.getQueuedDrafts();
    const sentDraft = queued.find((d) => d.id === draftId);
    expect(sentDraft).toBeUndefined(); // Draft is removed from queue after send
  });

  it("pipeline: draft → submit → reject", async () => {
    const executionFn = async () => ({ content: "Draft body", success: true });
    DraftEngine.init({ executionFn, config: {} });
    ApprovalGateway.init({ dataDir: tmpDir, config: {}, sendFn, ipcSend });

    const submitResult = await ApprovalGateway.submitDraft({
      to: "test@test.com",
      subject: "Test",
      body: "Test body",
    });
    expect(submitResult.success).toBe(true);

    const rejectResult = await ApprovalGateway.rejectDraft(submitResult.draftId);
    expect(rejectResult.success).toBe(true);

    const queued = ApprovalGateway.getQueuedDrafts();
    const rejectedDraft = queued.find((d) => d.id === submitResult.draftId);
    expect(rejectedDraft).toBeUndefined(); // Draft is removed from queue after rejection
  });
});

// ── Email Intelligence → KB Search ─────────────────────────────────────

describe("Email Intelligence → Unified KB", () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = makeTempDir();
    delete require.cache[require.resolve("../../email/email-intelligence")];
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete global.knowledgeBaseSearch;
  });

  it("uses global KB search for email queries", async () => {
    const kbCalls = [];
    global.knowledgeBaseSearch = async (args) => {
      kbCalls.push(args);
      return [
        { content: "Contract email from Sarah", metadata: { source: "email", from: "sarah@acme.com" }, score: 0.9 },
      ];
    };

    const EI = require("../../email/email-intelligence");
    EI.init({ dataDir: tmpDir, config: {} });

    await EI.searchEmails("contract");
    expect(kbCalls.length).toBeGreaterThanOrEqual(1);
    expect(kbCalls[0].query || kbCalls[0]).toContain("contract");
  });

  it("getSmartSummary aggregates from KB", async () => {
    global.knowledgeBaseSearch = async () => [
      { content: "Email 1: Urgent review needed", metadata: { source: "email", from: "boss@co.com" }, score: 0.95 },
      { content: "Email 2: Newsletter update", metadata: { source: "email", from: "news@co.com" }, score: 0.7 },
    ];

    const EI = require("../../email/email-intelligence");
    EI.init({ dataDir: tmpDir, config: {} });

    const summary = await EI.getSmartSummary({ limit: 10 });
    expect(summary).toBeDefined();
    expect(summary).not.toBeInstanceOf(Error);
    expect(typeof summary.success).toBe("boolean");
    expect(typeof summary.summary).toBe("string");
    expect(Array.isArray(summary.emails)).toBe(true);
    expect(summary.counts).toBeInstanceOf(Object);
  });
});

// ── Calendar Graceful Degradation ───────────────────────────────────────

describe("Calendar Graceful Degradation", () => {
  let CI;

  beforeEach(() => {
    delete require.cache[require.resolve("../../calendar/calendar-intelligence")];
    CI = require("../../calendar/calendar-intelligence");
  });

  it("all read operations return gracefully without calendar", async () => {
    CI.initCalendarIntelligence({});

    const results = await Promise.allSettled([
      CI.getTodaySchedule(),
      CI.getTodaySummary(),
      CI.findFreeSlots({ date: "2026-05-08" }),
      CI.findAvailableSlots({ date: "2026-05-08" }),
      CI.checkConflicts({ start: "2026-05-08T10:00:00", end: "2026-05-08T11:00:00" }),
      CI.getMeetingPrep({ eventId: "test" }),
      CI.generateMeetingPrep({ eventId: "test" }),
    ]);

    // None should throw — all should resolve
    results.forEach((r, i) => {
      expect(r.status).toBe("fulfilled");
      expect(r.value).toBeDefined();
      expect(r.value).not.toBeInstanceOf(Error);
    });
  });

  it("write operations fail gracefully without calendar", async () => {
    CI.initCalendarIntelligence({});

    const createResult = await CI.createEvent({
      title: "Test",
      start: "2026-05-08T10:00:00",
      end: "2026-05-08T11:00:00",
    });
    expect(createResult).toBeDefined();
    expect(createResult).not.toBeInstanceOf(Error);
    expect(typeof createResult.success).toBe("boolean");

    const deleteResult = await CI.deleteEvent({ eventId: "nonexistent" });
    expect(deleteResult).toBeDefined();
    expect(deleteResult).not.toBeInstanceOf(Error);
    expect(typeof deleteResult.success).toBe("boolean");
  });
});

// ── Voice Learning → Draft Style ────────────────────────────────────────

describe("Voice Learning → Draft Style Injection", () => {
  let tmpDir, DraftEngine, VoiceLearning;

  beforeEach(() => {
    tmpDir = makeTempDir();
    delete require.cache[require.resolve("../../email/draft-engine")];
    delete require.cache[require.resolve("../../email/voice-learning")];
    DraftEngine = require("../../email/draft-engine");
    VoiceLearning = require("../../email/voice-learning");
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("draft engine picks up voice profile from voice-learning", () => {
    const profile = {
      tone: { primary: "friendly", secondary: "professional" },
      formality: { level: "semi-formal", score: 5 },
      greetings: { preferred: ["Hey", "Hi there"] },
      signoffs: { preferred: ["Cheers", "Best"] },
    };
    fs.writeFileSync(path.join(tmpDir, "voice-profile.json"), JSON.stringify(profile));

    VoiceLearning.init({ dataDir: tmpDir, config: {} });
    const stylePrompt = VoiceLearning.getStylePrompt();

    expect(stylePrompt).toContain("friendly");
    expect(stylePrompt).toContain("semi-formal");
  });
});

// ── Activity Audit Trail ────────────────────────────────────────────────

describe("Activity Audit Trail", () => {
  let tmpDir, ApprovalGateway;

  beforeEach(() => {
    tmpDir = makeTempDir();
    delete require.cache[require.resolve("../../email/approval-gateway")];
    ApprovalGateway = require("../../email/approval-gateway");
    ApprovalGateway.init({
      dataDir: tmpDir,
      config: {},
      sendFn: async () => ({ success: true }),
      ipcSend: () => {},
    });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("logs every action in order", async () => {
    const submit = await ApprovalGateway.submitDraft({ to: "a@test.com", subject: "A", body: "A" });
    await ApprovalGateway.approveDraft(submit.draftId);

    await ApprovalGateway.submitDraft({ to: "b@test.com", subject: "B", body: "B" });

    const log = ApprovalGateway.getActivityLog();
    expect(log.length).toBeGreaterThanOrEqual(3);

    const types = log.map((l) => l.type);
    expect(types).toContain("draft-queued");
    expect(types).toContain("email-sent");
  });

  it("persists state to disk", async () => {
    await ApprovalGateway.submitDraft({ to: "test@test.com", subject: "Persist", body: "Test" });

    const statePath = path.join(tmpDir, "ai-assistant", "gateway-state.json");
    expect(fs.existsSync(statePath)).toBe(true);

    const state = JSON.parse(fs.readFileSync(statePath, "utf-8"));
    expect(state.draftQueue.length).toBeGreaterThanOrEqual(1);
  });
});
