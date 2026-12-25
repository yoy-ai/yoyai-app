/**
 * w1101-per-account-reply-routing.test.js
 *
 * [per-account reply routing 2026-12-22] Boss directive: multiple email accounts
 * (Google / Microsoft / Apple, N of each) must stay separate — "reply to an email
 * that arrived in account B must leave from account B, never from account A".
 *
 * Verified gaps before the fix:
 *   - draft-engine._generateDraft() built drafts with NO accountId
 *   - approval-gateway._sendDraft() called sendFn without accountId
 *   - email-handlers sendFn read ONLY cfg.integrations.email (single mailbox)
 *
 * Covers:
 *   1. _resolveEmailById stamps accountId from the archive subdirectory
 *   2. draftReply carries accountId onto the draft (and stays null when absent)
 *   3. approval-gateway forwards accountId through the ONE send path
 */

const path = require("path");
const fs = require("fs");
const os = require("os");
const { describe, it, expect, beforeEach, afterEach } = global;

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix || "yoy-acct-send-"));
}

describe("per-account reply routing", () => {
  let tmpDir, archiveDir, draftEngine, approvalGateway;

  beforeEach(() => {
    tmpDir = makeTempDir();
    archiveDir = path.join(tmpDir, "email-archive");
    fs.mkdirSync(archiveDir, { recursive: true });

    delete require.cache[require.resolve("../../email/draft-engine")];
    delete require.cache[require.resolve("../../email/approval-gateway")];
    draftEngine = require("../../email/draft-engine");
    approvalGateway = require("../../email/approval-gateway");
  });

  afterEach(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (_) {}
  });

  it("stamps accountId from the archive subdirectory the email lives in", () => {
    const acctDir = path.join(archiveDir, "acct_abc123");
    fs.mkdirSync(acctDir, { recursive: true });
    fs.writeFileSync(
      path.join(acctDir, "m1.json"),
      JSON.stringify({ id: "m1", messageId: "<m1@mail>", from: "user@example.com", subject: "Quote" }),
    );
    draftEngine.init({ config: { emailArchiveDir: archiveDir } });

    const found = draftEngine._resolveEmailById("m1");
    expect(found).toBeTruthy();
    expect(found.accountId).toBe("acct_abc123");
  });

  it("leaves accountId undefined for a flat (legacy primary) archive file", () => {
    fs.writeFileSync(
      path.join(archiveDir, "m2.json"),
      JSON.stringify({ id: "m2", messageId: "<m2@mail>", from: "x@y.com", subject: "Flat" }),
    );
    draftEngine.init({ config: { emailArchiveDir: archiveDir } });

    const found = draftEngine._resolveEmailById("m2");
    expect(found).toBeTruthy();
    expect(found.accountId).toBeUndefined();
  });

  it("draftReply carries the source account onto the draft", async () => {
    draftEngine.init({
      config: { emailArchiveDir: archiveDir },
      executionFn: async () => "Thanks for the note — I will come back to you today.",
    });

    const res = await draftEngine.draftReply({
      originalEmail: {
        from: "client@example.com",
        subject: "Proposal",
        body: "Please send the quote.",
        messageId: "<p1@mail>",
        accountId: "acct_abc123",
      },
    });

    expect(res.success).toBe(true);
    expect(res.draft.accountId).toBe("acct_abc123");
  });

  it("draftReply leaves accountId null when the source email has none", async () => {
    draftEngine.init({
      config: { emailArchiveDir: archiveDir },
      executionFn: async () => "Thanks — noted, will revert shortly with details.",
    });

    const res = await draftEngine.draftReply({
      originalEmail: { from: "client@example.com", subject: "Hi", body: "Ping", messageId: "<h1@mail>" },
    });

    expect(res.success).toBe(true);
    expect(res.draft.accountId).toBeNull();
  });

  it("approval-gateway forwards accountId to the send function", async () => {
    const calls = [];
    const sendFn = async (d) => {
      calls.push(d);
      return { success: true, messageId: "msg_1" };
    };
    approvalGateway.init({ dataDir: tmpDir, config: {}, sendFn, ipcSend: () => {} });

    const sub = await approvalGateway.submitDraft({
      to: "client@example.com",
      subject: "Re: Proposal",
      body: "Here is the quote.",
      accountId: "acct_abc123",
    });
    expect(sub.success).toBe(true);

    const appr = await approvalGateway.approveDraft(sub.draftId);
    expect(appr.success).toBe(true);
    expect(calls.length).toBe(1);
    expect(calls[0].accountId).toBe("acct_abc123");
  });

  it("approval-gateway sends accountId null for a draft with no account", async () => {
    const calls = [];
    const sendFn = async (d) => {
      calls.push(d);
      return { success: true, messageId: "msg_2" };
    };
    approvalGateway.init({ dataDir: tmpDir, config: {}, sendFn, ipcSend: () => {} });

    const sub = await approvalGateway.submitDraft({ to: "a@b.com", subject: "S", body: "B" });
    await approvalGateway.approveDraft(sub.draftId);
    expect(calls[0].accountId).toBeNull();
  });
});
