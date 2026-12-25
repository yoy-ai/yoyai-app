/**
 * G8 (2026-12-22 Hugo) — reply drafts carry the WHOLE thread, not one orphan mail.
 *
 * Locks the gap the boss called out: "read 一個 email 唔夠 — 要追返之前成條
 * thread 先知件事發展成點". draftReply() used to prompt the LLM with the single
 * email only. Now it pulls the back-and-forth out of EmailMemory
 * (threadMessages — RFC 5322 References root, populated since #5358) and puts it
 * in the prompt, oldest -> newest, before drafting.
 *
 * Covers:
 *  - draftReply prompt contains the earlier messages of the thread (from/subject/body)
 *  - the email being replied to is not duplicated inside the thread block
 *  - no EmailMemory / no thread -> no thread block, draft still works
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
const fs = require("fs");
const path = require("path");
const os = require("os");

const ME = "user@example.com";
const ALICE = "alice@acme.com";
const DAY = 86400000;
const daysAgo = (n) => new Date(Date.now() - n * DAY).toISOString();

const ROOT_ID = "<root-9001@acme.com>";
const R1_ID = "<user@example.com>";
const R2_ID = "<r2@acme.com>";

const root = {
  messageId: ROOT_ID,
  from: `Alice Wong <${ALICE}>`,
  to: [ME],
  subject: "Quote for the marble job",
  date: daysAgo(10),
  body: "Hi Boss, could you please send the quote for the marble job? Need it before Friday.",
};
const reply1 = {
  messageId: R1_ID,
  inReplyTo: ROOT_ID,
  references: [ROOT_ID],
  from: `Boss <${ME}>`,
  to: [ALICE],
  subject: "Re: Quote for the marble job",
  date: daysAgo(8),
  body: "Sure Alice, I will send the quote tomorrow morning.",
};
const reply2 = {
  messageId: R2_ID,
  inReplyTo: R1_ID,
  references: [ROOT_ID, R1_ID],
  from: `Alice Wong <${ALICE}>`,
  to: [ME],
  subject: "Re: Quote for the marble job",
  date: daysAgo(2),
  body: "Any update on the quote? Our client is waiting.",
};

function makeEngine() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "g8-draft-thread-"));
  const archive = path.join(dir, "archive");
  fs.mkdirSync(archive, { recursive: true });
  for (const [name, em] of [
    ["m001.json", root],
    ["m002.json", reply1],
    ["m003.json", reply2],
  ]) {
    fs.writeFileSync(path.join(archive, name), JSON.stringify(em));
  }
  return { dir, archive };
}

describe("G8 — reply draft uses whole thread (draftReply thread context)", () => {
  let tmpDir, DraftEngine, executionFn, savedMemory;

  beforeEach(() => {
    delete require.cache[require.resolve("../../email/draft-engine")];
    DraftEngine = require("../../email/draft-engine");
    const { dir, archive } = makeEngine();
    tmpDir = dir;
    const { EmailMemory } = require("../../email/email-memory");
    const eng = new EmailMemory({
      getEmailArchiveDir: () => archive,
      getConfig: () => ({ emailMemory: { email: ME }, emailAccounts: [{ email: ME }] }),
      dataDir: archive,
      log: () => {},
    });
    savedMemory = global.__emailMemory;
    global.__emailMemory = eng;
    executionFn = async (arg) => {
      // _generateDraft calls executionFn({ prompt, maxTokens, temperature, systemPrompt })
      executionFn.lastPrompt = typeof arg === "string" ? arg : arg.prompt || "";
      return { content: "Hi Alice,\n\nThe quote is ready.", success: true };
    };
    DraftEngine.init({ executionFn, config: {} });
  });

  afterEach(() => {
    if (savedMemory === undefined) delete global.__emailMemory;
    else global.__emailMemory = savedMemory;
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("puts the earlier messages of the thread into the reply prompt, oldest first", async () => {
    await DraftEngine.draftReply({ originalEmail: reply2 });
    const prompt = executionFn.lastPrompt || "";
    expect(prompt).toContain("Earlier messages in this thread");
    // the two earlier messages are there, with what was actually said
    expect(prompt).toContain("send the quote for the marble job");
    expect(prompt).toContain("I will send the quote tomorrow morning");
    // root comes before the middle reply inside the thread block
    const block = prompt.slice(prompt.indexOf("Earlier messages in this thread"));
    expect(block.indexOf("send the quote for the marble job")).toBeLessThan(
      block.indexOf("I will send the quote tomorrow morning"),
    );
  });

  it("does not repeat the email being replied to inside the thread block", async () => {
    await DraftEngine.draftReply({ originalEmail: reply2 });
    const prompt = executionFn.lastPrompt || "";
    const block = prompt.slice(prompt.indexOf("Earlier messages in this thread"));
    expect(block).not.toContain("Our client is waiting");
  });

  it("no EmailMemory -> no thread block, draft still succeeds", async () => {
    delete global.__emailMemory;
    const res = await DraftEngine.draftReply({ originalEmail: reply2 });
    expect(res.success).toBe(true);
    expect(executionFn.lastPrompt || "").not.toContain("Earlier messages in this thread");
  });

  it("orphan email (no thread) -> no thread block", async () => {
    const orphan = {
      messageId: "<lonely-1@nowhere.com>",
      from: "bob@nowhere.com",
      to: [ME],
      subject: "Standalone question",
      date: daysAgo(1),
      body: "Just this one message, no thread.",
    };
    await DraftEngine.draftReply({ originalEmail: orphan });
    expect(executionFn.lastPrompt || "").not.toContain("Earlier messages in this thread");
  });
});
