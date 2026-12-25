// W5 — EmailMemory open items aging (2026-12-22, Hugo)
//
// Live state before this change: 57 unresolved open items, 0 ever resolved,
// oldest 50 days — and openItems() returned no age at all, so the
// "Needs your reply" panel showed a 50-day-old ask exactly like today's.
// Two real gaps covered here:
//   1. openPromises never aged out — _prune() only filtered `!p.resolved`
//      (openAsks had a staleAskDays cutoff, promises had none = permanent leak).
//   2. openItems() carried no ageDays / stale marker for UI or LLM to rank by.
//
// READ-ONLY: local tmpdir fixtures only, no IMAP, no mail mutation.
import { describe, it, expect } from "vitest";
const fs = require("fs");
const path = require("path");
const os = require("os");
const { EmailMemory } = require("../../email/email-memory");

const ME = "user@example.com";
const ALICE = "alice@acme.com";

const DAY = 86400000;
const daysAgo = (n) => new Date(Date.now() - n * DAY).toISOString();

function makeEngine() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "w5-openitems-age-"));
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

function writeEmail(archive, n, email) {
  fs.writeFileSync(path.join(archive, `m${String(n).padStart(3, "0")}.json`), JSON.stringify(email));
}

describe("W5 — EmailMemory open items aging", () => {
  it("openItems() exposes ageDays and a stale flag (fresh vs old)", async () => {
    const { eng, archive } = makeEngine();
    writeEmail(archive, 1, {
      threadId: "T1",
      messageId: "<a1@acme.com>",
      from: `Alice Wong <${ALICE}>`,
      to: [ME],
      subject: "Invoice — September",
      date: daysAgo(2),
      body: "Could you please confirm the September invoice total?",
    });
    writeEmail(archive, 2, {
      threadId: "T2",
      messageId: "<a2@acme.com>",
      from: `Alice Wong <${ALICE}>`,
      to: [ME],
      subject: "Invoice — July",
      date: daysAgo(20),
      body: "Could you please confirm the July invoice total?",
    });
    await eng.buildIndex();
    const items = eng.openItems();
    expect(items.length).toBeGreaterThanOrEqual(2);

    // newest first — the 2-day-old ask must not be flagged stale
    const fresh = items[0];
    expect(typeof fresh.ageDays).toBe("number");
    expect(fresh.ageDays).toBeLessThan(3);
    expect(fresh.stale).toBe(false);

    // the 20-day-old ask (past staleItemDays: 14) must be flagged stale
    const old = items[items.length - 1];
    expect(old.ageDays).toBeGreaterThanOrEqual(19);
    expect(old.stale).toBe(true);
  });

  it("_prune() ages out openPromises beyond stalePromiseDays (previously never expired)", async () => {
    const { eng, archive } = makeEngine();
    writeEmail(archive, 1, {
      threadId: "T3",
      messageId: "<user@example.com>",
      from: `Boss <${ME}>`,
      to: [ALICE],
      subject: "Re: PO",
      date: daysAgo(90),
      body: "I will send the signed PO tomorrow.",
    });
    await eng.buildIndex();
    const promises = eng.openItems().filter((i) => i.kind === "promise");
    expect(promises.length).toBe(0);
  });

  it("_prune() keeps a recent promise", async () => {
    const { eng, archive } = makeEngine();
    writeEmail(archive, 1, {
      threadId: "T4",
      messageId: "<user@example.com>",
      from: `Boss <${ME}>`,
      to: [ALICE],
      subject: "Re: PO",
      date: daysAgo(3),
      body: "I will send the signed PO tomorrow.",
    });
    await eng.buildIndex();
    const promises = eng.openItems().filter((i) => i.kind === "promise");
    expect(promises.length).toBeGreaterThan(0);
    expect(promises[0].stale).toBe(false);
  });
});
