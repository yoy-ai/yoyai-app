/**
 * [W1110-A13] Gmail pause checkpoint must record a resumable batch cursor.
 *
 * Finding (read-before-modify, src/email/gmail-sync.js @ a63883c47):
 *   pause()  ->  this._saveCheckpoint();          // NO state argument
 *   _saveCheckpoint(state) builds
 *        { ...state, timestamp, progress, results,
 *          lastMessageIndex: this._lastProcessedIndex || 0,   // field never assigned
 *          allMessageIds:    this._checkpointMessageIds || [] } // field never assigned
 *   resume   ->  const startIndex = checkpoint?.nextBatchIndex || 0;
 *
 * So the ONLY checkpoint written by an explicit user pause carried no
 * nextBatchIndex at all, and the two "position" fields it did carry were dead
 * (both fields are never assigned anywhere in src/ — grep proof). Result: a
 * pause followed by an app restart resumed at batch 0, re-walking up to
 * maxMessages ids (10k default) with an existsSync per id, and rebuilding
 * seenThreads from just the re-walked tail, so `threads` under-reported.
 *
 * These pins fix the contract, not the byte shape: any _saveCheckpoint() call
 * — argument or not — must leave a cursor the resume path can honour, and a
 * stored cursor must never be used to skip mail that is not actually scanned.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const MODULE = "../../email/gmail-sync";

function freshClass() {
  delete require.cache[require.resolve(MODULE)];
  const { gmailSync } = require(MODULE);
  return Object.getPrototypeOf(gmailSync).constructor;
}

function gapiMessage(id) {
  const b64 = Buffer.from("body of " + id, "utf8").toString("base64");
  return {
    id,
    threadId: "t-" + id,
    internalDate: String(Date.now()),
    payload: {
      mimeType: "text/plain",
      headers: [
        { name: "Subject", value: "Weekly report " + id },
        { name: "From", value: "alice@example.com" },
        { name: "To", value: "ivan@example.com" },
        { name: "Date", value: new Date().toUTCString() },
      ],
      body: { data: b64 },
    },
  };
}

describe("W1110-A13 gmail pause checkpoint cursor", () => {
  let GmailSync, tmp, cpPath;

  beforeEach(() => {
    GmailSync = freshClass();
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "w1110-a13-"));
    cpPath = path.join(tmp, ".sync-checkpoint.json");
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("A13-1: a fresh instance starts with a numeric cursor at 0", () => {
    const inst = new GmailSync();
    expect(inst._lastProcessedIndex).toBe(0);
  });

  it("A13-2: no-arg _saveCheckpoint() records the live cursor (was: key absent)", () => {
    const inst = new GmailSync();
    inst._checkpointPath = cpPath;
    inst._lastProcessedIndex = 400;
    inst._saveCheckpoint();
    const cp = JSON.parse(fs.readFileSync(cpPath, "utf8"));
    // Pre-fix this key was missing entirely -> resume fell back to 0.
    expect(cp.nextBatchIndex).toBe(400);
    expect(cp.lastMessageIndex).toBe(400);
  });

  it("A13-3: pause() writes a resumable cursor, not an empty position", () => {
    const inst = new GmailSync();
    inst._syncing = true;
    inst._checkpointPath = cpPath;
    inst._lastProcessedIndex = 400;
    inst._progress = { phase: "Indexing", processed: 400, total: 450, current: "" };

    expect(inst.pause()).toBe(true);

    const cp = JSON.parse(fs.readFileSync(cpPath, "utf8"));
    expect(cp.nextBatchIndex).toBe(400);
    expect(cp.progress.processed).toBe(400);
    expect(cp.timestamp).toBeTruthy();
  });

  it("A13-4: an explicit caller cursor still wins over the live cursor", () => {
    const inst = new GmailSync();
    inst._checkpointPath = cpPath;
    inst._lastProcessedIndex = 400;
    // 0 is falsy but explicit — `??` must keep it, `||` would not.
    inst._saveCheckpoint({ nextBatchIndex: 0, processed: 0 });
    const cp = JSON.parse(fs.readFileSync(cpPath, "utf8"));
    expect(cp.nextBatchIndex).toBe(0);
  });

  it("A13-5: pause -> restart resumes at the stored batch, not at batch 0", async () => {
    // --- run 1: 450 ids listed, user pauses after batch 0..99 is written
    const run1 = new GmailSync();
    run1._syncing = true;
    run1._checkpointPath = cpPath;
    run1._lastProcessedIndex = 400;
    run1._progress = { phase: "Indexing", processed: 400, total: 450, current: "" };
    run1.pause();
    run1._syncing = false;
    expect(JSON.parse(fs.readFileSync(cpPath, "utf8")).nextBatchIndex).toBe(400);

    // --- run 2: simulated app restart (new instance, same output dir)
    const ids = Array.from({ length: 450 }, (_, i) => "m" + i);
    const msgFetches = [];
    const run2 = new GmailSync();
    run2.setAccessToken("fake-token");
    run2._gmailFetch = async (endpoint) => {
      if (endpoint === "users/me/profile") return { historyId: "1" };
      if (endpoint.startsWith("users/me/messages?")) {
        return { messages: ids.map((id) => ({ id })) };
      }
      const m = endpoint.match(/^users\/me\/messages\/(m\d+)\?format=full$/);
      if (m) {
        msgFetches.push(m[1]);
        return gapiMessage(m[1]);
      }
      return { error: { code: 404, message: "unexpected endpoint " + endpoint } };
    };

    const res = await run2.syncViaAPI({ outputDir: tmp, maxMessages: 10000 });

    expect(res.error).toBeUndefined();
    // 450 ids with cursor 400 -> one batch of 50. Pre-fix: 450 fetches from batch 0.
    expect(msgFetches.length).toBe(50);
    expect(msgFetches[0]).toBe("m400");
    expect(fs.existsSync(path.join(tmp, "email_gapi_m0.json"))).toBe(false);
    expect(res.processed).toBe(450);
  });

  it("A13-6: a stale cursor past the end of the fresh listing is clamped", async () => {
    fs.writeFileSync(cpPath, JSON.stringify({ nextBatchIndex: 9000, processed: 9000 }), "utf8");

    const ids = Array.from({ length: 3 }, (_, i) => "n" + i);
    const msgFetches = [];
    const run = new GmailSync();
    run.setAccessToken("fake-token");
    run._gmailFetch = async (endpoint) => {
      if (endpoint === "users/me/profile") return { historyId: "1" };
      if (endpoint.startsWith("users/me/messages?")) return { messages: ids.map((id) => ({ id })) };
      const m = endpoint.match(/^users\/me\/messages\/(n\d+)\?format=full$/);
      if (m) {
        msgFetches.push(m[1]);
        return gapiMessage(m[1]);
      }
      return { error: { code: 404, message: "unexpected endpoint " + endpoint } };
    };

    const res = await run.syncViaAPI({ outputDir: tmp, maxMessages: 10000 });

    expect(res.error).toBeUndefined();
    // Clamped to length 3 -> nothing to walk, and no negative/NaN index weirdness.
    expect(msgFetches.length).toBe(0);
    expect(run._lastProcessedIndex).toBe(3);
  });
});
