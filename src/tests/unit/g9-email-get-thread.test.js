/**
 * G9 (2026-12-22 Hugo) — email_get_thread actually returns the thread.
 *
 * The agent tool `email_get_thread` calls searchEmails({ query: `thread:${id}` }).
 * There is no IMAP `thread:` operator, and searchEmails only did token-AND text
 * matching — so the literal string "thread:<id>" never appeared in any email and
 * the tool ALWAYS returned zero. A tool the model can see but that never answers
 * is worse than no tool.
 *
 * Fix: searchEmails resolves a `thread:<key>` query against EmailMemory
 * (threadMessages — RFC 5322 References root), oldest first. Same source the
 * email_memory tool's `thread` action uses.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
const fs = require("fs");
const path = require("path");
const os = require("os");

const ME = "user@example.com";
const ALICE = "alice@acme.com";
const DAY = 86400000;
const daysAgo = (n) => new Date(Date.now() - n * DAY).toISOString();

const ROOT_ID = "<g9-root@acme.com>";
const R1_ID = "<user@example.com>";
const R2_ID = "<g9-r2@acme.com>";

const root = {
  messageId: ROOT_ID,
  from: `Alice Wong <${ALICE}>`,
  to: [ME],
  subject: "Invoice 4471 short payment",
  date: daysAgo(9),
  body: "Hi Boss, we received 60% of the invoice total. Can you check?",
};
const reply1 = {
  messageId: R1_ID,
  inReplyTo: ROOT_ID,
  references: [ROOT_ID],
  from: `Boss <${ME}>`,
  to: [ALICE],
  subject: "Re: Invoice 4471 short payment",
  date: daysAgo(7),
  body: "Checking with accounts today and will come back to you.",
};
const reply2 = {
  messageId: R2_ID,
  inReplyTo: R1_ID,
  references: [ROOT_ID, R1_ID],
  from: `Alice Wong <${ALICE}>`,
  to: [ME],
  subject: "Re: Invoice 4471 short payment",
  date: daysAgo(1),
  body: "Any news? Our finance team needs the balance this week.",
};

const THREAD_KEY = `r:${ROOT_ID.slice(1, -1).toLowerCase()}`;

function makeArchive() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "g9-get-thread-"));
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

describe("G9 — email_get_thread resolves thread:<key> via EmailMemory", () => {
  let tmpDir, EmailIntelligence, savedMemory, savedEI;

  beforeEach(() => {
    delete require.cache[require.resolve("../../email/email-intelligence")];
    EmailIntelligence = require("../../email/email-intelligence").constructor;
    const { dir, archive } = makeArchive();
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

    const ei = new EmailIntelligence();
    ei.init({ dataDir: dir, config: {} });
    ei._emailArchiveDir = archive;
    savedEI = global.emailIntelligence;
    global.emailIntelligence = ei;
  });

  afterEach(() => {
    if (savedMemory === undefined) delete global.__emailMemory;
    else global.__emailMemory = savedMemory;
    if (savedEI === undefined) delete global.emailIntelligence;
    else global.emailIntelligence = savedEI;
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("searchEmails('thread:<key>') returns the whole chain, oldest first", async () => {
    const res = await global.emailIntelligence.searchEmails({
      query: `thread:${THREAD_KEY}`,
      limit: 50,
    });
    expect(res.success).toBe(true);
    expect(res.source).toBe("email-memory-thread");
    expect(res.count).toBe(3);
    expect(res.emails.length).toBe(3);
    // oldest first: the root message opens the chain
    expect(res.emails[0].snippet).toContain("60% of the invoice");
    expect(res.emails[2].snippet).toContain("finance team needs the balance");
  });

  it("the email_get_thread tool returns the chain (no longer always empty)", async () => {
    const { EMAIL_AGENT_TOOLS } = require("../../runtime/sdk/tools-agent-defs");
    const tool = EMAIL_AGENT_TOOLS.email_get_thread;
    expect(tool).toBeTruthy();
    const res = await tool.execute({ threadId: THREAD_KEY });
    expect(res.success).toBe(true);
    expect(res.count).toBe(3);
    expect(res.emails[0].subject).toContain("Invoice 4471");
  });

  it("unknown thread key -> zero emails, still a success envelope", async () => {
    const res = await global.emailIntelligence.searchEmails({
      query: "thread:r:no-such-thread@nowhere",
      limit: 20,
    });
    expect(res.success).toBe(true);
    expect(res.emails.length).toBe(0);
  });

  it("no EmailMemory -> falls through to the legacy keyword path (no throw)", async () => {
    delete global.__emailMemory;
    const res = await global.emailIntelligence.searchEmails({
      query: `thread:${THREAD_KEY}`,
      limit: 20,
    });
    expect(res.success).toBe(true);
    expect(Array.isArray(res.emails)).toBe(true);
  });
});
