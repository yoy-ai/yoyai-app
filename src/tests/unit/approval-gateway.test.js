/**
 * approval-gateway.test.js
 * Unit tests for ApprovalGateway module
 *
 * 2026-12-20 (Boss directive): the 4-level trust ladder (draft-only →
 * draft-suggest → trusted-senders → full-auto with 5/15/30 approved-send
 * gates), trusted-senders auto-send and the 10s countdown were REMOVED.
 * One rule now: YOY drafts, the user decides.
 *
 * Covers:
 *   init, submitDraft, approveDraft, rejectDraft, getQueuedDrafts,
 *   getDraftById, getActivityLog, getActivityStats,
 *   + the removed ladder stays removed (no setTrustLevel / getTrustLevelInfo /
 *     trusted-sender / cancelAutoSend surface).
 *
 * Run: npm test
 */

const path = require("path");
const fs = require("fs");
const os = require("os");
const { describe, it, expect, beforeEach, afterEach } = global;

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "yoy-ag-test-"));
}

/** Mock send function */
function makeMockSendFn() {
  const calls = [];
  const fn = async (draft) => {
    calls.push(draft);
    return { success: true, messageId: "msg_" + Date.now() };
  };
  fn.calls = calls;
  return fn;
}

/** Mock IPC send */
function makeMockIpcSend() {
  const calls = [];
  const fn = (channel, data) => {
    calls.push({ channel, data });
  };
  fn.calls = calls;
  return fn;
}

describe("ApprovalGateway", () => {
  let tmpDir, sendFn, ipcSend, ApprovalGateway;

  beforeEach(() => {
    tmpDir = makeTempDir();
    sendFn = makeMockSendFn();
    ipcSend = makeMockIpcSend();
    delete require.cache[require.resolve("../../email/approval-gateway")];
    ApprovalGateway = require("../../email/approval-gateway");
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // ── init ─────────────────────────────────────────────────────────────

  describe("init", () => {
    it("initializes with required dependencies", () => {
      ApprovalGateway.init({ dataDir: tmpDir, config: {}, sendFn, ipcSend });
      expect(ApprovalGateway._initialized).toBe(true);
      expect(ApprovalGateway._sendFn).toBe(sendFn);
      expect(ApprovalGateway._ipcSend).toBe(ipcSend);
    });

    it("loads the persisted draft queue and ignores legacy ladder fields", () => {
      const stateDir = path.join(tmpDir, "ai-assistant");
      fs.mkdirSync(stateDir, { recursive: true });
      const state = {
        // legacy fields from the removed trust ladder — must be ignored, not crash
        trustLevel: "trusted-senders",
        trustedSenders: [{ email: "sarah@acme.com", addedAt: new Date().toISOString(), level: "auto" }],
        totalApprovedSends: 42,
        draftQueue: [{ id: "draft_kept", to: "sarah@acme.com", subject: "Kept", status: "queued" }],
      };
      fs.writeFileSync(path.join(stateDir, "gateway-state.json"), JSON.stringify(state));
      ApprovalGateway.init({ dataDir: tmpDir, config: {}, sendFn, ipcSend });
      expect(ApprovalGateway.getQueuedDrafts().length).toBe(1);
      expect(ApprovalGateway.getDraftById("draft_kept")).toBeTruthy();
      // ladder state is gone for good
      expect(ApprovalGateway._trustLevel).toBeUndefined();
      expect(ApprovalGateway._trustedSenders).toBeUndefined();
    });
  });

  // ── submitDraft ──────────────────────────────────────────────────────

  describe("submitDraft", () => {
    beforeEach(() => {
      ApprovalGateway.init({ dataDir: tmpDir, config: {}, sendFn, ipcSend });
    });

    it("fails without 'to' field", async () => {
      const result = await ApprovalGateway.submitDraft({ subject: "Test" });
      expect(result.success).toBe(false);
      expect(result.error).toContain("to");
    });

    it("queues a valid draft", async () => {
      const result = await ApprovalGateway.submitDraft({
        to: "sarah@acme.com",
        subject: "Q3 Review",
        body: "Hi Sarah, please find attached...",
      });
      expect(result.success).toBe(true);
      expect(result.draftId).toBeDefined();
      expect(result.status).toBe("queued");
    });

    it("never sends on submit — no auto-send exists", async () => {
      await ApprovalGateway.submitDraft({
        to: "sarah@acme.com",
        subject: "Test",
        body: "Body",
      });
      expect(sendFn.calls.length).toBe(0);
    });

    it("notifies renderer via IPC", async () => {
      await ApprovalGateway.submitDraft({
        to: "sarah@acme.com",
        subject: "Test",
        body: "Body",
      });
      expect(ipcSend.calls.length).toBeGreaterThanOrEqual(1);
      expect(ipcSend.calls[0].channel).toBe("ai-assistant:event");
    });

    it("generates a draftId when not provided", async () => {
      const result = await ApprovalGateway.submitDraft({ to: "test@test.com" });
      expect(result.draftId).toMatch(/^draft_\d+_/);
    });

    it("uses provided draftId", async () => {
      const result = await ApprovalGateway.submitDraft({
        id: "my-custom-id",
        to: "test@test.com",
      });
      expect(result.draftId).toBe("my-custom-id");
    });
  });

  // ── approveDraft ─────────────────────────────────────────────────────

  describe("approveDraft", () => {
    let draftId;

    beforeEach(async () => {
      ApprovalGateway.init({ dataDir: tmpDir, config: {}, sendFn, ipcSend });
      const result = await ApprovalGateway.submitDraft({
        to: "sarah@acme.com",
        subject: "Test",
        body: "Hello",
      });
      draftId = result.draftId;
    });

    it("approves and sends a queued draft", async () => {
      const result = await ApprovalGateway.approveDraft(draftId);
      expect(result.success).toBe(true);
      expect(sendFn.calls.length).toBe(1);
    });

    it("accepts the agent-tool args object shape ({ draftId })", async () => {
      // tools-agent-defs email_send / executor-tail-family pass the whole args object
      const result = await ApprovalGateway.approveDraft({ draftId });
      expect(result.success).toBe(true);
      expect(sendFn.calls.length).toBe(1);
    });

    it("fails for non-existent draft", async () => {
      const result = await ApprovalGateway.approveDraft("nonexistent");
      expect(result.success).toBe(false);
      expect(result.error).toContain("not found");
    });

    it("fails for already-sent draft", async () => {
      await ApprovalGateway.approveDraft(draftId);
      // Draft is removed from queue after successful send, so re-approve returns not found
      const result = await ApprovalGateway.approveDraft(draftId);
      expect(result.success).toBe(false);
      expect(result.error).toContain("not found");
    });
  });

  // ── rejectDraft ──────────────────────────────────────────────────────

  describe("rejectDraft", () => {
    let draftId;

    beforeEach(async () => {
      ApprovalGateway.init({ dataDir: tmpDir, config: {}, sendFn, ipcSend });
      const result = await ApprovalGateway.submitDraft({
        to: "sarah@acme.com",
        subject: "Test",
        body: "Hello",
      });
      draftId = result.draftId;
    });

    it("rejects a queued draft", async () => {
      const result = await ApprovalGateway.rejectDraft(draftId);
      expect(result.success).toBe(true);
      // Should not have called sendFn
      expect(sendFn.calls.length).toBe(0);
    });

    it("accepts the args object shape ({ draftId })", async () => {
      const result = await ApprovalGateway.rejectDraft({ draftId });
      expect(result.success).toBe(true);
    });

    it("fails for non-existent draft", async () => {
      const result = await ApprovalGateway.rejectDraft("nonexistent");
      expect(result.success).toBe(false);
    });
  });

  // ── getQueuedDrafts ──────────────────────────────────────────────────

  describe("getQueuedDrafts", () => {
    beforeEach(() => {
      ApprovalGateway.init({ dataDir: tmpDir, config: {}, sendFn, ipcSend });
    });

    it("returns empty array initially", () => {
      const drafts = ApprovalGateway.getQueuedDrafts();
      expect(Array.isArray(drafts)).toBe(true);
    });

    it("returns queued drafts after submission", async () => {
      await ApprovalGateway.submitDraft({ to: "a@test.com", subject: "A" });
      await ApprovalGateway.submitDraft({ to: "b@test.com", subject: "B" });
      const drafts = ApprovalGateway.getQueuedDrafts();
      expect(drafts.length).toBe(2);
    });
  });

  // ── getDraftById ─────────────────────────────────────────────────────

  describe("getDraftById", () => {
    beforeEach(async () => {
      ApprovalGateway.init({ dataDir: tmpDir, config: {}, sendFn, ipcSend });
      await ApprovalGateway.submitDraft({ id: "d1", to: "a@test.com", subject: "A" });
    });

    it("finds a draft by bare id", () => {
      expect(ApprovalGateway.getDraftById("d1")?.subject).toBe("A");
    });

    it("finds a draft by args object ({ draftId })", () => {
      expect(ApprovalGateway.getDraftById({ draftId: "d1" })?.subject).toBe("A");
    });

    it("returns null for unknown id", () => {
      expect(ApprovalGateway.getDraftById("nope")).toBeNull();
    });
  });

  // ── activity log / stats ─────────────────────────────────────────────

  describe("activity log", () => {
    beforeEach(() => {
      ApprovalGateway.init({ dataDir: tmpDir, config: {}, sendFn, ipcSend });
    });

    it("records a draft-queued entry and counts it in stats", async () => {
      await ApprovalGateway.submitDraft({ to: "a@test.com", subject: "A" });
      const stats = ApprovalGateway.getActivityStats();
      expect(stats.totalDrafted).toBe(1);
      expect(stats.totalSent).toBe(0);
      expect(ApprovalGateway.getActivityLog(10).length).toBeGreaterThanOrEqual(1);
    });

    it("counts an approved send and a discard", async () => {
      const a = await ApprovalGateway.submitDraft({ to: "a@test.com", subject: "A" });
      const b = await ApprovalGateway.submitDraft({ to: "b@test.com", subject: "B" });
      await ApprovalGateway.approveDraft(a.draftId);
      await ApprovalGateway.rejectDraft(b.draftId);
      const stats = ApprovalGateway.getActivityStats();
      expect(stats.totalSent).toBe(1);
      expect(stats.totalDiscarded).toBe(1);
    });
  });

  // ── the ladder stays removed ─────────────────────────────────────────

  describe("trust ladder is gone (2026-12-20)", () => {
    beforeEach(() => {
      ApprovalGateway.init({ dataDir: tmpDir, config: {}, sendFn, ipcSend });
    });

    it("exposes no trust-level / trusted-sender / countdown API", () => {
      expect(ApprovalGateway.setTrustLevel).toBeUndefined();
      expect(ApprovalGateway.getTrustLevelInfo).toBeUndefined();
      expect(ApprovalGateway.getTrustedSenders).toBeUndefined();
      expect(ApprovalGateway.addTrustedSender).toBeUndefined();
      expect(ApprovalGateway.removeTrustedSender).toBeUndefined();
      expect(ApprovalGateway.cancelAutoSend).toBeUndefined();
    });

    it("has no auto-send timers after a submit", async () => {
      await ApprovalGateway.submitDraft({ to: "a@test.com", subject: "A" });
      // nothing scheduled, nothing pending
      expect(ApprovalGateway._countdownTimers).toBeUndefined();
    });

    it("persists only the draft queue (no trustLevel in gateway-state.json)", async () => {
      await ApprovalGateway.submitDraft({ to: "a@test.com", subject: "A" });
      const statePath = path.join(tmpDir, "ai-assistant", "gateway-state.json");
      const onDisk = JSON.parse(fs.readFileSync(statePath, "utf-8"));
      expect(onDisk.draftQueue.length).toBe(1);
      expect(onDisk.trustLevel).toBeUndefined();
      expect(onDisk.totalApprovedSends).toBeUndefined();
      expect(onDisk.trustedSenders).toBeUndefined();
    });
  });
});
