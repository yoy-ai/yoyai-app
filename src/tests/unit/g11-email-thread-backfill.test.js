/**
 * g11-email-thread-backfill.test.js — pin for the W1a backfill
 *
 * Bug pinned here: #5358 made `_normalizeEmail` copy `inReplyTo` / `references`
 * into the archive record, but every record written BEFORE it has neither key —
 * and the incremental skip in `sync()` (`_imapArchiveExists` → skipped++ →
 * continue) meant those legacy records were never revisited. In the live
 * archive 165 of 167 records had no threading data, so EmailMemory could only
 * guess a thread by subject.
 *
 * The fix refreshes ONLY the two threading header lines of such a record
 * (BODY.PEEK[HEADER.FIELDS], no body download) and merges them into the file.
 *
 * These tests are RED on the pre-fix source (backfill helpers do not exist).
 *
 * Hermetic: NO network. `gmail-sync.js` requires "imapflow" with a native CJS
 * require that bypasses vitest's module registry, so the stub is pre-seeded
 * into `require.cache` BEFORE the module under test is required — same idiom
 * as `w1110-gmail-imap-socket-release.test.js` (W1110-A10). sync() is driven
 * through the REAL `_beginImapRun` (the production path), with only the IMAP
 * socket replaced.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const state = { instances: [], fetchOneCalls: [], envelopes: [], nextHeaders: Buffer.alloc(0) };

class FakeImapFlow {
  constructor(opts) {
    this.opts = opts;
    this.logoutCalls = 0;
    state.instances.push(this);
  }
  async connect() {}
  async logout() {
    this.logoutCalls++;
  }
  async close() {}
  async mailboxOpen() {}
  // Folder scan: yield every UID so the sync loop reaches the
  // archive-exists branch for each one (envelope-level, like the real scan).
  async *fetch() {
    for (const e of state.envelopes) yield { uid: e.uid, envelope: e.envelope, flags: new Set(), labels: new Set() };
  }
  async fetchOne(seq, query) {
    state.fetchOneCalls.push({ seq, query });
    if (query.source) throw new Error("body download attempted for an already-archived record");
    return { uid: Number(seq), headers: state.nextHeaders };
  }
}

const imapflowPath = require.resolve("imapflow");
require.cache[imapflowPath] = {
  id: imapflowPath,
  filename: imapflowPath,
  loaded: true,
  exports: { ImapFlow: FakeImapFlow },
};

const md5_8 = (s) => crypto.createHash("md5").update(s).digest("hex").slice(0, 8);
const msgId = (id) => "<" + id + "@test>";
const archiveName = (uid, id) => "email_imap_" + uid + "_" + md5_8(msgId(id)) + ".json";

// Exactly the pre-#5358 shape: no inReplyTo / references keys at all.
function legacyRecord(id, uid) {
  return { type: "email", source: "gmail-sync", messageId: msgId(id), subject: "s " + id, textBody: "body " + id, uid };
}
function writeLegacy(dir, uid, id) {
  const file = path.join(dir, archiveName(uid, id));
  fs.writeFileSync(file, JSON.stringify(legacyRecord(id, uid), null, 2));
  return file;
}
const envFor = (uid, id) => ({ uid, envelope: { messageId: msgId(id), subject: "s " + id } });

describe("G11 — thread header backfill for legacy archive records", () => {
  let gmailSync, outputDir;

  beforeEach(() => {
    state.instances.length = 0;
    state.fetchOneCalls.length = 0;
    state.envelopes = [];
    state.nextHeaders = Buffer.alloc(0);
    // Fresh singleton per test — same idiom as the W1110-A10 pin.
    delete require.cache[require.resolve("../../email/gmail-sync")];
    ({ gmailSync } = require("../../email/gmail-sync"));
    gmailSync._syncing = false;
    gmailSync._paused = false;
    gmailSync._cancelled = false;
    gmailSync.configure({ email: "boss@example.com", password: "app-password" });
    outputDir = fs.mkdtempSync(path.join(os.tmpdir(), "g11-backfill-"));
  });

  afterEach(() => {
    fs.rmSync(outputDir, { recursive: true, force: true });
  });

  const run = () => gmailSync.sync({ outputDir, folders: ["INBOX"], since: "1d" });

  test("_needsThreadBackfill: true for a pre-#5358 record (no keys)", () => {
    const file = writeLegacy(outputDir, 7, "a");
    expect(gmailSync._needsThreadBackfill(file)).toBe(true);
  });

  test("_needsThreadBackfill: false for a record that already carries threading data", () => {
    const file = path.join(outputDir, "fresh.json");
    fs.writeFileSync(
      file,
      JSON.stringify({ ...legacyRecord("a", 1), inReplyTo: "<root@test>", references: ["<root@test>"] }),
    );
    expect(gmailSync._needsThreadBackfill(file)).toBe(false);
  });

  test("_needsThreadBackfill: false for an unreadable record — left untouched", () => {
    const file = path.join(outputDir, "broken.json");
    fs.writeFileSync(file, "{not json");
    expect(gmailSync._needsThreadBackfill(file)).toBe(false);
  });

  test("_parseThreadHeaders: unfolds continuation lines and keeps References order", () => {
    const buf = Buffer.from(
      "In-Reply-To: <parent@test>\r\n" +
        "References: <root@test>\r\n <child@test>\r\n\t<parent@test>\r\n" +
        "Subject: ignored\r\n",
    );
    expect(gmailSync._parseThreadHeaders(buf)).toEqual({
      inReplyTo: "<parent@test>",
      references: ["<root@test>", "<child@test>", "<parent@test>"],
    });
  });

  test("_parseThreadHeaders: a root message yields empty threading data", () => {
    expect(gmailSync._parseThreadHeaders(Buffer.from("References:\r\nSubject: hi\r\n"))).toEqual({
      inReplyTo: "",
      references: [],
    });
  });

  test("sync(): a legacy record is refreshed in place, headers only — no body download", async () => {
    const file = writeLegacy(outputDir, 7, "a");
    state.envelopes = [envFor(7, "a")];
    state.nextHeaders = Buffer.from("In-Reply-To: <parent@test>\r\nReferences: <root@test> <parent@test>\r\n");

    const out = await run();

    // The record kept its content and gained the threading headers.
    const after = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(after.textBody).toBe("body a");
    expect(after.inReplyTo).toBe("<parent@test>");
    expect(after.references).toEqual(["<root@test>", "<parent@test>"]);
    // Headers-only fetch: no `source`, so no body was downloaded.
    expect(state.fetchOneCalls).toHaveLength(1);
    expect(state.fetchOneCalls[0].seq).toBe("7");
    expect(state.fetchOneCalls[0].query).toEqual({ uid: true, headers: ["in-reply-to", "references"] });
    expect(out.threadBackfilled).toBe(1);
  });

  test("sync(): a conversation root is written with empty threading data and never re-fetched", async () => {
    const file = writeLegacy(outputDir, 8, "b");
    state.envelopes = [envFor(8, "b")];

    // Server answers with an empty header block → this mail is a thread root.
    state.nextHeaders = Buffer.from("\r\n");
    await run();
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toMatchObject({ inReplyTo: "", references: [] });

    // Second run: the record now has both keys → not a backfill candidate.
    state.fetchOneCalls.length = 0;
    const out = await run();
    expect(state.fetchOneCalls).toHaveLength(0);
    expect(out.threadBackfilled).toBe(0);
  });

  test("sync(): a record that already has threading data is not re-fetched (byte-identical)", async () => {
    const file = path.join(outputDir, archiveName(9, "a"));
    fs.writeFileSync(
      file,
      JSON.stringify({ ...legacyRecord("a", 9), inReplyTo: "<parent@test>", references: ["<parent@test>"] }, null, 2),
    );
    const before = fs.readFileSync(file, "utf8");
    state.envelopes = [envFor(9, "a")];

    const out = await run();

    expect(state.fetchOneCalls).toHaveLength(0);
    expect(out.threadBackfilled).toBe(0);
    expect(fs.readFileSync(file, "utf8")).toBe(before);
  });

  test("sync(): a header fetch that fails leaves the record untouched and the run healthy", async () => {
    const file = writeLegacy(outputDir, 10, "a");
    const before = fs.readFileSync(file, "utf8");
    state.envelopes = [envFor(10, "a")];
    const client = state.instances[0];
    // The run's client is created inside _beginImapRun — fail the next one built.
    const Orig = FakeImapFlow.prototype.fetchOne;
    FakeImapFlow.prototype.fetchOne = async () => {
      throw new Error("ECONNRESET");
    };
    try {
      const out = await run();
      expect(out.error).toBeUndefined();
      expect(out.threadBackfilled).toBe(0);
      expect(fs.readFileSync(file, "utf8")).toBe(before);
    } finally {
      FakeImapFlow.prototype.fetchOne = Orig;
      void client;
    }
  });

  test("sync(): backfill never exceeds the per-run cap on a large legacy archive", async () => {
    const envelopes = [];
    for (let uid = 100; uid < 108; uid++) {
      const id = "c" + uid;
      writeLegacy(outputDir, uid, id);
      envelopes.push(envFor(uid, id));
    }
    state.envelopes = envelopes;
    state.nextHeaders = Buffer.from("References: <root@test>\r\n");

    const out = await run();

    expect(out.threadBackfilled).toBe(8); // all 8 legacy records fit under the cap
    expect(state.fetchOneCalls).toHaveLength(8);
    for (const uid of [100, 107]) {
      expect(JSON.parse(fs.readFileSync(path.join(outputDir, archiveName(uid, "c" + uid)), "utf8")).references).toEqual(
        ["<root@test>"],
      );
    }
  });
});
