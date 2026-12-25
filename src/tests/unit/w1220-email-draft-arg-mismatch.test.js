/**
 * w1220-email-draft-arg-mismatch.test.js
 *
 * Locks the 2026-12-20 fix for the email_draft_reply / email_refine_draft
 * argument mismatch.
 *
 * THE BUG (both reproduced from the real tool schemas):
 *   1. `email_draft_reply` schema sends { emailId, tone, additionalInstructions }
 *      but DraftEngine.draftReply() read { originalEmail, context }
 *      → it ALWAYS returned { success:false, error:"originalEmail is required." }
 *   2. `email_refine_draft` schema sends { draftId, feedback }
 *      but DraftEngine.refineDraft() read { currentBody, instruction } and used
 *      draftId only as a presence flag — it never loaded the draft body, so the
 *      prompt went out as "(no current body)" and the user's feedback was dropped.
 *
 * These tests fail on the old code and pass only with the fix.
 */

const path = require("path");
const fs = require("fs");
const os = require("os");
const { describe, it, expect, beforeEach, afterEach } = global;

/** DraftEngine._generateDraft calls _executionFn with ONE payload object. */
function makeMockExecutionFn() {
  const calls = [];
  const fn = async (payload) => {
    calls.push(payload);
    return { content: "Thanks for the note — I'll take care of it today." };
  };
  fn.calls = calls;
  return fn;
}

describe("email draft tool-arg contract (w1220)", () => {
  let tmpDir, archiveDir, executionFn, DraftEngine;
  let origEI, origGW;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-w1220-"));
    archiveDir = path.join(tmpDir, "email-archive");
    fs.mkdirSync(archiveDir, { recursive: true });

    // One archived email — the id the tool schema passes is `emailId`.
    fs.writeFileSync(
      path.join(archiveDir, "em-42.json"),
      JSON.stringify({
        id: "em-42",
        messageId: "<em-42@example.com>",
        from: "client@acme.com",
        subject: "Invoice 1234 overdue",
        date: "2026-12-19T01:02:03.000Z",
        body: "Hi, invoice 1234 is now 30 days overdue. Please advise.",
      }),
      "utf-8",
    );

    executionFn = makeMockExecutionFn();
    origEI = global.emailIntelligence;
    origGW = global.approvalGateway;

    global.emailIntelligence = { _emailArchiveDir: archiveDir };
    global.approvalGateway = {
      getDraftById: (id) =>
        id === "draft-7" ? { id: "draft-7", body: "Thanks — I'll send the payment today." } : null,
    };

    delete require.cache[require.resolve("../../email/draft-engine")];
    DraftEngine = require("../../email/draft-engine");
    DraftEngine.init({ executionFn, config: {} });
  });

  afterEach(() => {
    global.emailIntelligence = origEI;
    global.approvalGateway = origGW;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // ── Bug 1: email_draft_reply ─────────────────────────────────────────

  it("draftReply accepts the emailId the tool schema actually sends", async () => {
    const result = await DraftEngine.draftReply({
      emailId: "em-42",
      tone: "professional",
      additionalInstructions: "keep it short",
    });

    expect(result.success).toBe(true);
    expect(executionFn.calls.length).toBe(1);

    const prompt = executionFn.calls[0].prompt;
    // the real email content must reach the LLM
    expect(prompt).toContain("invoice 1234 is now 30 days overdue");
    expect(prompt).toContain("client@acme.com");
    expect(prompt).toContain("Invoice 1234 overdue");
    // additionalInstructions must reach the prompt as context
    expect(prompt).toContain("keep it short");
  });

  it("draftReply resolves the recipient/subject from the archived email", async () => {
    const result = await DraftEngine.draftReply({ emailId: "em-42" });
    expect(result.success).toBe(true);
    expect(result.draft.to).toContain("client@acme.com");
    expect(result.draft.subject).toContain("Re:");
  });

  it("draftReply errors when neither originalEmail nor a resolvable emailId is given", async () => {
    const nope = await DraftEngine.draftReply({ emailId: "does-not-exist" });
    expect(nope.success).toBe(false);
    expect(nope.error).toContain("emailId");

    const empty = await DraftEngine.draftReply({});
    expect(empty.success).toBe(false);
    expect(executionFn.calls.length).toBe(0);
  });

  it("draftReply keeps working with the original originalEmail shape", async () => {
    const result = await DraftEngine.draftReply({
      originalEmail: { from: "x@y.com", subject: "Hello", body: "Ping" },
      context: "say yes",
    });
    expect(result.success).toBe(true);
    expect(executionFn.calls[0].prompt).toContain("Ping");
    expect(executionFn.calls[0].prompt).toContain("say yes");
  });

  // ── Bug 2: email_refine_draft ────────────────────────────────────────

  it("refineDraft loads the draft body by draftId and applies the feedback", async () => {
    const result = await DraftEngine.refineDraft({
      draftId: "draft-7",
      feedback: "make it shorter and friendlier",
    });

    expect(result.success).toBe(true);
    expect(executionFn.calls.length).toBe(1);

    const prompt = executionFn.calls[0].prompt;
    // the real draft body must be in the prompt (old code sent "(no current body)")
    expect(prompt).toContain("I'll send the payment today");
    expect(prompt).not.toContain("(no current body)");
    // the user's feedback must be the instruction (old code dropped it)
    expect(prompt).toContain("make it shorter and friendlier");
  });

  it("refineDraft refuses when the draftId cannot be resolved (no silent garbage)", async () => {
    const result = await DraftEngine.refineDraft({
      draftId: "unknown-draft",
      feedback: "make it formal",
    });
    expect(result.success).toBe(false);
    expect(executionFn.calls.length).toBe(0);
  });

  it("refineDraft still accepts the legacy currentBody/instruction shape", async () => {
    const result = await DraftEngine.refineDraft({
      currentBody: "Hi there",
      instruction: "be formal",
    });
    expect(result.success).toBe(true);
    expect(executionFn.calls[0].prompt).toContain("Hi there");
    expect(executionFn.calls[0].prompt).toContain("be formal");
  });

  it("refineDraft accepts the currentDraft/instructions aliases seen in older callers", async () => {
    const result = await DraftEngine.refineDraft({
      draftId: "draft-7",
      currentDraft: "Hi, let me know.",
      instructions: "Make it more formal",
    });
    expect(result.success).toBe(true);
    expect(executionFn.calls[0].prompt).toContain("Make it more formal");
  });
});
