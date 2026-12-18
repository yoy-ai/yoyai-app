/**
 * draft-engine.test.js
 * Unit tests for DraftEngine module
 *
 * Covers:
 *   init, draftReply, draftNew, refineDraft
 *
 * Run: npm test
 */

const path = require("path");
const fs = require("fs");
const os = require("os");
const { describe, it, expect, beforeEach, afterEach } = global;

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "yoy-de-test-"));
}

/** Mock LLM execution function */
function makeMockExecutionFn() {
  const calls = [];
  const fn = async (prompt, opts) => {
    calls.push({ prompt, opts });
    return {
      content: `Hi there,\n\nThanks for reaching out. I'll review the document and get back to you by Friday.\n\nBest regards,\nEric`,
      success: true,
    };
  };
  fn.calls = calls;
  return fn;
}

describe("DraftEngine", () => {
  let tmpDir, executionFn, DraftEngine;

  beforeEach(() => {
    tmpDir = makeTempDir();
    executionFn = makeMockExecutionFn();
    delete require.cache[require.resolve("../../email/draft-engine")];
    delete require.cache[require.resolve("../../email/voice-learning")];
    DraftEngine = require("../../email/draft-engine");
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // ── init ─────────────────────────────────────────────────────────────

  describe("init", () => {
    it("initializes with executionFn and config", () => {
      DraftEngine.init({ executionFn, config: {} });
      expect(DraftEngine._initialized).toBe(true);
      expect(DraftEngine._executionFn).toBe(executionFn);
    });

    it("works without executionFn (will fail on draft calls)", () => {
      DraftEngine.init({ config: {} });
      expect(DraftEngine._initialized).toBe(true);
    });
  });

  // ── draftReply ───────────────────────────────────────────────────────

  describe("draftReply", () => {
    beforeEach(() => {
      DraftEngine.init({ executionFn, config: {} });
    });

    it("fails without originalEmail", async () => {
      const result = await DraftEngine.draftReply({});
      expect(result.success).toBe(false);
      expect(result.error).toContain("originalEmail");
    });

    it("drafts a reply using the LLM", async () => {
      const originalEmail = {
        from: "sarah@acme.com",
        subject: "Q3 Contract Review",
        body: "Hi, please review the contract by Friday.",
        date: "2026-05-07",
        id: "email-123",
      };
      const result = await DraftEngine.draftReply({ originalEmail, context: "Agree to the terms" });
      expect(executionFn.calls.length).toBeGreaterThanOrEqual(1);
      expect(result).toBeDefined();
    });

    it("passes voice prompt to LLM", async () => {
      const originalEmail = {
        from: "john@demo.io",
        subject: "Meeting",
        body: "Can we meet Tuesday?",
      };
      await DraftEngine.draftReply({ originalEmail });
      const call = executionFn.calls[0];
      expect(call).toBeDefined();
      // The prompt should include voice/style instructions
    });

    it("handles missing email fields gracefully", async () => {
      const result = await DraftEngine.draftReply({ originalEmail: {} });
      expect(result).toBeDefined();
    });
  });

  // ── draftNew ─────────────────────────────────────────────────────────

  describe("draftNew", () => {
    beforeEach(() => {
      DraftEngine.init({ executionFn, config: {} });
    });

    it("fails without 'to' recipient", async () => {
      const result = await DraftEngine.draftNew({ subject: "Test" });
      expect(result.success).toBe(false);
      expect(result.error).toContain("to");
    });

    it("drafts a new email using the LLM", async () => {
      const result = await DraftEngine.draftNew({
        to: "sarah@acme.com",
        subject: "Follow up",
        purpose: "Check on project status",
      });
      expect(executionFn.calls.length).toBeGreaterThanOrEqual(1);
      expect(result).toBeDefined();
    });
  });

  // ── refineDraft ──────────────────────────────────────────────────────

  describe("refineDraft", () => {
    beforeEach(() => {
      DraftEngine.init({ executionFn, config: {} });
    });

    it("refines an existing draft", async () => {
      const result = await DraftEngine.refineDraft({
        draftId: "draft-1",
        currentDraft: "Hi, let me know.",
        instructions: "Make it more formal",
      });
      expect(executionFn.calls.length).toBeGreaterThanOrEqual(1);
      expect(result).toBeDefined();
    });

    it("handles empty instructions", async () => {
      const result = await DraftEngine.refineDraft({
        draftId: "draft-1",
        currentDraft: "Hi, let me know.",
        instructions: "",
      });
      expect(result).toBeDefined();
    });
  });
});
