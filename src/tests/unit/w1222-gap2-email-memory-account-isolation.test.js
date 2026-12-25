/**
 * GAP2 — per-account email memory isolation (2026-12-22, GraceRoy).
 *
 * WHY: email-memory had NO account dimension (grep "account" = 0 hits), so
 * threads / contacts / open items from every connected mailbox were merged
 * into ONE index — "what do I owe Alice" could answer from the wrong account
 * when the user has Gmail + Microsoft connected.
 *
 * Fix: _accountOf() derives the mailbox (sent -> From, received -> the user
 * address in To/Cc); threads + contacts carry accountIds[]; the query APIs
 * accept an optional accountId filter. Legacy records (never stamped) stay
 * visible — nothing is hidden or deleted.
 */
import { describe, it, expect } from "vitest";
const fs = require("fs");
const path = require("path");
const os = require("os");
const { EmailMemory } = require("../../email/email-memory");

const ME1 = "me1@example.com";
const ME2 = "me2@example.com";

function mkDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "gap2-acct-"));
}

function makeEngine() {
  const dir = mkDir();
  const archive = path.join(dir, "archive");
  fs.mkdirSync(archive, { recursive: true });
  const eng = new EmailMemory({
    getEmailArchiveDir: () => archive,
    getConfig: () => ({ emailMemory: { email: ME1 }, emailAccounts: [{ email: ME1 }, { email: ME2 }] }),
    dataDir: archive,
    log: () => {},
  });
  return { eng, archive };
}

function writeEmail(archive, n, email) {
  fs.writeFileSync(path.join(archive, `m${String(n).padStart(3, "0")}.json`), JSON.stringify(email));
}

const NOW = Date.now();

describe("GAP2 — per-account email memory isolation", () => {
  it("derives the mailbox: received -> To user address, sent -> From", () => {
    const { eng } = makeEngine();
    const ue = new Set([ME1, ME2]);
    expect(eng._accountOf({ from: "Alice <alice@acme.com>", to: ME1 }, ue)).toBe(ME1);
    expect(eng._accountOf({ from: "Alice <alice@acme.com>", to: "Sales <" + ME2 + ">" }, ue)).toBe(ME2);
    expect(eng._accountOf({ from: ME2, to: "bob@acme.com" }, ue)).toBe(ME2);
    expect(eng._accountOf({ from: "x@y.com", to: "z@y.com" }, ue)).toBe(null);
  });

  it("stamps accountIds on threads and contacts and filters by accountId", async () => {
    const { eng, archive } = makeEngine();
    writeEmail(archive, 1, {
      messageId: "<a1@acme.com>",
      from: "Alice <alice@acme.com>",
      to: ME1,
      subject: "Invoice for project A",
      textBody: "Could you please confirm the invoice for project A?",
      date: new Date(NOW - 3600000).toISOString(),
    });
    writeEmail(archive, 2, {
      messageId: "<b1@acme.com>",
      from: "Bob <bob@acme.com>",
      to: ME2,
      subject: "Quote for project B",
      textBody: "Could you please confirm the quote for project B?",
      date: new Date(NOW - 3500000).toISOString(),
    });
    writeEmail(archive, 3, {
      messageId: "<user@example.com>",
      from: ME2,
      to: "bob@acme.com",
      subject: "Quote for project B - our reply",
      textBody: "I will send the quote tomorrow.",
      date: new Date(NOW - 3400000).toISOString(),
    });

    const res = await eng.buildIndex({ limit: 100 });
    expect(res.added).toBe(3);

    // threads carry the mailbox (ME1: 1 thread, ME2: 2 threads)
    expect(eng.recentThreads({ accountId: ME1 }).length).toBe(1);
    expect(eng.recentThreads({ accountId: ME1 })[0].subject).toContain("Invoice");
    expect(eng.recentThreads({ accountId: ME2 }).length).toBe(2);

    // contacts carry the mailbox
    const alice = eng.getContact("alice@acme.com");
    expect(alice.accountIds).toEqual([ME1]);
    const bob = eng.getContact("bob@acme.com");
    expect(bob.accountIds).toEqual([ME2]);

    // stats() reports the account list
    expect(eng.stats().accounts.sort()).toEqual([ME1, ME2].sort());
  });

  it("openItems / searchMemory / summaryFor honour the accountId filter", async () => {
    const { eng, archive } = makeEngine();
    writeEmail(archive, 1, {
      messageId: "<a1@acme.com>",
      from: "Alice <alice@acme.com>",
      to: ME1,
      subject: "Invoice for project A",
      textBody: "Could you please confirm the invoice for project A?",
      date: new Date(NOW - 3600000).toISOString(),
    });
    writeEmail(archive, 2, {
      messageId: "<b1@acme.com>",
      from: "Bob <bob@acme.com>",
      to: ME2,
      subject: "Quote for project B",
      textBody: "Could you please confirm the quote for project B?",
      date: new Date(NOW - 3500000).toISOString(),
    });
    await eng.buildIndex({ limit: 100 });

    // ME1: only Alice's ask. ME2: only Bob's ask.
    const oi1 = eng.openItems({ accountId: ME1 });
    expect(oi1.length).toBe(1);
    expect(oi1[0].address).toBe("alice@acme.com");
    const oi2 = eng.openItems({ accountId: ME2 });
    expect(oi2.length).toBe(1);
    expect(oi2[0].address).toBe("bob@acme.com");

    // search is scoped too
    const hits1 = eng.searchMemory("invoice", { accountId: ME1 });
    expect(hits1.length).toBeGreaterThan(0);
    const hits2 = eng.searchMemory("invoice", { accountId: ME2 });
    expect(hits2.filter((h) => String(h.subject || "").includes("Invoice")).length).toBe(0);

    // summaryFor: Bob has no thread in ME1's scope
    const s1 = eng.summaryFor("bob@acme.com", { accountId: ME1 });
    expect(s1).not.toContain("Quote for project B");
    const s2 = eng.summaryFor("bob@acme.com", { accountId: ME2 });
    expect(s2).toContain("Quote for project B");
  });

  it("legacy records (no accountIds) stay visible — never hidden or deleted", async () => {
    const { eng } = makeEngine();
    const st = eng._ensureState();
    st.threads["s:legacy thread"] = {
      key: "s:legacy thread",
      subject: "Legacy thread",
      participants: ["old@acme.com"],
      firstSeen: new Date(NOW - 86400000).toISOString(),
      lastSeen: new Date(NOW - 86400000).toISOString(),
      messages: 1,
      topics: [],
      decisions: [],
      openItems: [],
    };
    st.contacts["old@acme.com"] = {
      address: "old@acme.com",
      name: "Old",
      messages: 1,
      sent: 0,
      received: 1,
      topics: [],
      openPromises: [
        {
          text: "legacy promise",
          at: new Date(NOW - 86400000).toISOString(),
          threadKey: "s:legacy thread",
          resolved: false,
        },
      ],
      openAsks: [],
      threads: ["s:legacy thread"],
    };
    expect(eng._matchAccount(st.threads["s:legacy thread"], ME1)).toBe(true);
    expect(eng.recentThreads({ accountId: ME1 })[0].subject).toBe("Legacy thread");
    expect(eng.openItems({ accountId: ME1 }).length).toBe(1);
  });

  it("threadMessages honours the accountId filter when the thread exists in both mailboxes", async () => {
    const { eng, archive } = makeEngine();
    writeEmail(archive, 1, {
      messageId: "<dup@acme.com>",
      from: "Alice <alice@acme.com>",
      to: ME1,
      subject: "Shared subject line",
      textBody: "Could you please confirm the shared subject line?",
      date: new Date(NOW - 3600000).toISOString(),
    });
    writeEmail(archive, 2, {
      messageId: "<dup2@acme.com>",
      from: "Carol <carol@acme.com>",
      to: ME2,
      subject: "Shared subject line",
      textBody: "Could you please confirm the shared subject line too?",
      date: new Date(NOW - 3500000).toISOString(),
    });
    await eng.buildIndex({ limit: 100 });
    const key = eng.recentThreads()[0].key;
    const all = eng.threadMessages(key, { limit: 10 });
    expect(all.length).toBe(2);
    const only1 = eng.threadMessages(key, { limit: 10, accountId: ME1 });
    expect(only1.length).toBe(1);
    expect(only1[0].from).toContain("alice@acme.com");
  });
});
