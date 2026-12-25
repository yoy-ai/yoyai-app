/**
 * email-imap-incremental-sync.test.js — IMAP incremental cursor pin
 *
 * Before this change the IMAP sync path re-scanned the whole default window
 * (`_parseDateRange(opts.since || "3m")`) on EVERY run — it never persisted a
 * cursor, so a proactive check re-listed 3 months of UIDs and, worse, called
 * `fetchOne({source:true})` for every already-archived message before the
 * `fs.existsSync(filePath)` check threw the download away.
 *
 * Pinned here:
 *   1. `_beginImapRun` reads `.sync-state-imap.json` and derives `since` from
 *      `lastSync` (1-day overlap) when the caller did NOT pass an explicit `since`.
 *   2. An explicit `since` is never overridden by the state file.
 *   3. `sync()` writes `.sync-state-imap.json` with a fresh `lastSync`.
 *   4. `_imapArchiveExists` mirrors the archive filename rule from the envelope
 *      alone (uid + md5(messageId)) so the body download can be skipped.
 *
 * Hermetic: NO network. imapflow is pre-seeded into require.cache before the
 * module under test is required (same idiom as w1110-gmail-imap-pause-release).
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const state = { instances: [], messages: [] };

class FakeImapFlow {
  constructor(opts) {
    this.opts = opts;
    state.instances.push(this);
  }
  async connect() {
    return true;
  }
  async list() {
    return [{ path: "INBOX" }];
  }
  async mailboxOpen() {
    return true;
  }
  fetch() {
    const msgs = state.messages;
    return {
      [Symbol.asyncIterator]: async function* () {
        for (const m of msgs) yield m;
      },
    };
  }
  async fetchOne() {
    return null;
  }
  async logout() {}
  close() {}
}

const imapflowPath = require.resolve("imapflow");
require.cache[imapflowPath] = {
  id: imapflowPath,
  filename: imapflowPath,
  loaded: true,
  exports: { ImapFlow: FakeImapFlow },
};

const hashOf = (s) => crypto.createHash("md5").update(s).digest("hex").slice(0, 8);

describe("IMAP incremental sync cursor", () => {
  let gmailSync, outputDir;

  beforeEach(() => {
    state.instances.length = 0;
    state.messages.length = 0;
    delete require.cache[require.resolve("../../email/gmail-sync")];
    ({ gmailSync } = require("../../email/gmail-sync"));
    gmailSync._syncing = false;
    gmailSync._paused = false;
    gmailSync._cancelled = false;
    gmailSync.configure({ email: "boss@example.com", password: "app-password" });
    outputDir = fs.mkdtempSync(path.join(os.tmpdir(), "email-imap-incremental-"));
  });

  afterEach(() => {
    fs.rmSync(outputDir, { recursive: true, force: true });
  });

  it("P1: no explicit since + state file → since is lastSync minus 1 day", () => {
    const last = new Date("2026-12-20T00:00:00.000Z");
    fs.writeFileSync(path.join(outputDir, ".sync-state-imap.json"), JSON.stringify({ lastSync: last.toISOString() }));

    const run = gmailSync._beginImapRun({ outputDir, folders: ["INBOX"] });
    const expected = last.getTime() - 24 * 60 * 60 * 1000;
    expect(run.since instanceof Date).toBe(true);
    expect(run.since.getTime()).toBe(expected);
    gmailSync._syncing = false;
  });

  it("P2: explicit since is honoured even when a state file exists", () => {
    fs.writeFileSync(
      path.join(outputDir, ".sync-state-imap.json"),
      JSON.stringify({ lastSync: "2026-12-20T00:00:00.000Z" }),
    );

    const run = gmailSync._beginImapRun({ outputDir, since: "2w", folders: ["INBOX"] });
    // "2w" → a Date roughly two weeks back, NOT the state-derived 1-day overlap.
    expect(run.since instanceof Date).toBe(true);
    const daysBack = (Date.now() - run.since.getTime()) / (24 * 60 * 60 * 1000);
    expect(daysBack).toBeGreaterThan(12);
    expect(daysBack).toBeLessThan(16);
    gmailSync._syncing = false;
  });

  it("P3: a completed sync() writes .sync-state-imap.json with lastSync", async () => {
    const res = await gmailSync.sync({ outputDir, folders: ["INBOX"] });
    expect(res.error).toBeUndefined();

    const statePath = path.join(outputDir, ".sync-state-imap.json");
    expect(fs.existsSync(statePath)).toBe(true);
    const st = JSON.parse(fs.readFileSync(statePath, "utf8"));
    expect(Number.isFinite(Date.parse(st.lastSync))).toBe(true);
  });

  it("P4: _imapArchiveExists matches the archive filename rule from the envelope", () => {
    const messageId = "<abc123@mail.gmail.com>";
    const uid = 4242;
    const fname = `email_imap_${uid}_${hashOf(messageId)}.json`;

    expect(gmailSync._imapArchiveExists({ uid, envelope: { messageId } }, outputDir)).toBe(false);

    fs.writeFileSync(path.join(outputDir, fname), "{}");
    expect(gmailSync._imapArchiveExists({ uid, envelope: { messageId } }, outputDir)).toBe(true);

    // No messageId → no pre-check (subject is only decoded after parse) → false
    expect(gmailSync._imapArchiveExists({ uid, envelope: {} }, outputDir)).toBe(false);
  });
});
