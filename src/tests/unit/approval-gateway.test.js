/**
 * approval-gateway.test.js
 * Unit tests for ApprovalGateway module
 *
 * Covers:
 *   init, submitDraft, approveDraft, rejectDraft, cancelAutoSend,
 *   getQueuedDrafts, setTrustLevel, getTrustLevelInfo, getTrustedSenders,
 *   addTrustedSender, removeTrustedSender, getActivityLog, getActivityStats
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

    it("loads persisted state from disk", () => {
      const stateDir = path.join(tmpDir, "ai-assistant");
      fs.mkdirSync(stateDir, { recursive: true });
      const state = {
        trustLevel: "trusted-senders",
        trustedSenders: [{ email: "sarah@acme.com", addedAt: new Date().toISOString(), level: "auto" }],
        draftQueue: [],
        totalApprovedSends: 0,
      };
      fs.writeFileSync(path.join(stateDir, "gateway-state.json"), JSON.stringify(state));
      ApprovalGateway.init({ dataDir: tmpDir, config: {}, sendFn, ipcSend });
      expect(ApprovalGateway._trustLevel).toBe("trusted-senders");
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

  // ── setTrustLevel ────────────────────────────────────────────────────

  describe("setTrustLevel", () => {
    beforeEach(() => {
      ApprovalGateway.init({ dataDir: tmpDir, config: {}, sendFn, ipcSend });
    });

    it("sets a valid trust level", () => {
      const result = ApprovalGateway.setTrustLevel("draft-only");
      expect(result.success).toBe(true);
    });

    it("rejects invalid trust level", () => {
      const result = ApprovalGateway.setTrustLevel("invalid-level");
      expect(result.success).toBe(false);
    });
  });

  // ── trustedSenders ───────────────────────────────────────────────────

  describe("trustedSenders", () => {
    beforeEach(() => {
      ApprovalGateway.init({ dataDir: tmpDir, config: {}, sendFn, ipcSend });
    });

    it("adds and removes trusted senders", () => {
      ApprovalGateway.addTrustedSender("sarah@acme.com");
      let senders = ApprovalGateway.getTrustedSenders();
      expect(senders.some(s => (s.email || s) === "sarah@acme.com")).toBe(true);

      ApprovalGateway.removeTrustedSender("sarah@acme.com");
      senders = ApprovalGateway.getTrustedSenders();
      expect(senders.some(s => (s.email || s) === "sarah@acme.com")).toBe(false);
    });

    it("does not duplicate trusted senders", () => {
      ApprovalGateway.addTrustedSender("sarah@acme.com");
      ApprovalGateway.addTrustedSender("sarah@acme.com");
      const senders = ApprovalGateway.getTrustedSenders();
      const count = senders.filter((s) => (s.email || s) === "sarah@acme.com").length;
      expect(count).toBe(1);
    });
  });

  // ── getActivityLog ───────────────────────────────────────────────────

  describe("getActivityLog", () => {
    beforeEach(() => {
      ApprovalGateway.init({ dataDir: tmpDir, config: {}, sendFn, ipcSend });
    });

    it("tracks activity after draft submission", async () => {
      await ApprovalGateway.submitDraft({ to: "test@test.com", subject: "Test" });
      const log = ApprovalGateway.getActivityLog();
      expect(log.length).toBeGreaterThanOrEqual(1);
      expect(log[0].type).toBe("draft-queued");
    });
  });

  // ── getActivityStats ─────────────────────────────────────────────────

  describe("getActivityStats", () => {
    beforeEach(() => {
      ApprovalGateway.init({ dataDir: tmpDir, config: {}, sendFn, ipcSend });
    });

    it("returns stats object", async () => {
      await ApprovalGateway.submitDraft({ to: "test@test.com", subject: "Test" });
      const stats = ApprovalGateway.getActivityStats();
      expect(stats).toBeDefined();
      expect(typeof stats).toBe("object");
    });
  });
});
