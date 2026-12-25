/**
 * G7 (2026-12-22 Hugo) — email thread chase.
 *
 * Locks the behaviour the boss asked for: when YOY reads ONE email it must be
 * able to pull the WHOLE back-and-forth of that thread (root -> replies), oldest
 * first, from the local archive — instead of answering from an orphan mail.
 *
 * Covers:
 *  - EmailMemory.threadMessages(key): RFC 5322 References root grouping, oldest
 *    first ordering, snippet excerpt, unrelated mail excluded, limit keeps newest
 *  - IMAP_RETRIEVAL._toolEmailMemory({action:"thread"}): handler + tool def enum
 */
import { describe, it, expect } from "vitest";
const fs = require("fs");
const path = require("path");
const os = require("os");
const { EmailMemory } = require("../../email/email-memory");
const { IMAP_RETRIEVAL_TOOLS, IMAP_RETRIEVAL } = require("../../integrations/connectors/imap-retrieval");

const ME = "user@example.com";
const ALICE = "alice@acme.com";
const DAY = 86400000;
const daysAgo = (n) => new Date(Date.now() - n * DAY).toISOString();

function makeEngine() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "g7-thread-"));
  const archive = path.join(dir, "archive");
  fs.mkdirSync(archive, { recursive: true });
  const eng = new EmailMemory({
    getEmailArchiveDir: () => archive,
    getConfig: () => ({ emailMemory: { email: ME }, emailAccounts: [{ email: ME }] }),
    dataDir: archive,
    log: () => {},
  });
  return { eng, archive };
}

function writeEmail(archive, name, email) {
  fs.writeFileSync(path.join(archive, name), JSON.stringify(email));
}

const ROOT_ID = "<root-9001@acme.com>";

const root = {
  messageId: ROOT_ID,
  from: `Alice Wong <${ALICE}>`,
  to: [ME],
  subject: "Quote for the marble job",
  date: daysAgo(10),
  body: "Hi Boss, could you please send the quote for the marble job? Need it before Friday.",
};
const reply1 = {
  messageId: "<user@example.com>",
  inReplyTo: ROOT_ID,
  references: [ROOT_ID],
  from: `Boss <${ME}>`,
  to: [ALICE],
  subject: "Re: Quote for the marble job",
  date: daysAgo(8),
  body: "Sure Alice, I will send the quote tomorrow morning.",
};
const reply2 = {
  messageId: "<r2@acme.com>",
  inReplyTo: "<user@example.com>",
  references: [ROOT_ID, "<user@example.com>"],
  from: `Alice Wong <${ALICE}>`,
  to: [ME],
  subject: "Re: Quote for the marble job",
  date: daysAgo(2),
  body: "Any update on the quote? Our client is waiting.",
};
const unrelated = {
  messageId: "<other-1@foo.com>",
  from: "Bob <bob@foo.com>",
  to: [ME],
  subject: "Newsletter",
  date: daysAgo(3),
  body: "This is an unrelated newsletter.",
};

function seed(archive) {
  writeEmail(archive, "m001.json", root);
  writeEmail(archive, "m002.json", reply1);
  writeEmail(archive, "m003.json", reply2);
  writeEmail(archive, "m004.json", unrelated);
}

describe("G7 — email thread chase (threadMessages + email_memory action=thread)", () => {
  it("groups the whole thread by RFC 5322 References root, oldest first, unrelated mail excluded", () => {
    const { eng, archive } = makeEngine();
    seed(archive);
    const msgs = eng.threadMessages("r:root-9001@acme.com");
    expect(msgs.length).toBe(3);
    expect(msgs[0].messageId).toBe(ROOT_ID);
    expect(msgs[1].messageId).toBe("<user@example.com>");
    expect(msgs[2].messageId).toBe("<r2@acme.com>");
    // oldest -> newest by date
    expect(new Date(msgs[0].at).getTime()).toBeLessThan(new Date(msgs[2].at).getTime());
    // body excerpt present so the model sees what was actually said
    expect(msgs[2].snippet).toContain("Any update on the quote");
    // unrelated mail never joins the thread
    expect(msgs.some((m) => m.messageId === "<other-1@foo.com>")).toBe(false);
  });

  it("limit keeps the NEWEST messages, still returned oldest first", () => {
    const { eng, archive } = makeEngine();
    seed(archive);
    const msgs = eng.threadMessages("r:root-9001@acme.com", { limit: 2 });
    expect(msgs.length).toBe(2);
    expect(msgs[0].messageId).toBe("<user@example.com>");
    expect(msgs[1].messageId).toBe("<r2@acme.com>");
  });

  it("empty / missing key returns [] (fail-soft, never throws)", () => {
    const { eng, archive } = makeEngine();
    seed(archive);
    expect(eng.threadMessages("")).toEqual([]);
    expect(eng.threadMessages(null)).toEqual([]);
    expect(eng.threadMessages("r:nope@nowhere")).toEqual([]);
  });

  it("email_memory tool def exposes the thread action + threadKey parameter", () => {
    const def = IMAP_RETRIEVAL_TOOLS.find((t) => t.name === "email_memory");
    expect(def).toBeTruthy();
    expect(def.parameters.properties.action.enum).toContain("thread");
    expect(def.parameters.properties.threadKey).toBeTruthy();
  });

  it("_toolEmailMemory action=thread returns the thread summary + messages", () => {
    const { eng, archive } = makeEngine();
    seed(archive);
    // stats() must report a built index for the tool handler to proceed
    eng._state = {
      version: 1,
      updatedAt: null,
      processed: { seed: 1 },
      contacts: {},
      threads: {
        "r:root-9001@acme.com": {
          key: "r:root-9001@acme.com",
          subject: "Quote for the marble job",
          participants: [ALICE, ME],
          messages: 3,
          topics: ["quote", "marble"],
          decisions: [{ text: "quote due Friday", at: daysAgo(8), by: ALICE }],
          openItems: [{ text: "send the quote", at: daysAgo(8), kind: "promise", from: "user" }],
        },
      },
    };
    const prev = global.__emailMemory;
    global.__emailMemory = eng;
    try {
      const res = IMAP_RETRIEVAL._toolEmailMemory({ action: "thread", threadKey: "r:root-9001@acme.com" });
      expect(res.action).toBe("thread");
      expect(res.count).toBe(3);
      expect(res.messages.length).toBe(3);
      expect(res.thread.subject).toBe("Quote for the marble job");
      // missing key -> explicit error, no throw
      const err = IMAP_RETRIEVAL._toolEmailMemory({ action: "thread" });
      expect(String(err.error)).toContain("threadKey");
    } finally {
      global.__emailMemory = prev;
    }
  });
});
