/**
 * gmail-sync.test.js — EMAIL-01 review regression tests
 * F-1: persistent 429 must terminate (bounded retry), not hang forever
 * F-2: _saveCheckpoint must persist caller-provided resume state
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

describe("gmail-sync review fixes (EMAIL-01)", () => {
  let gmailSync, tmp, origHandleRateLimit;

  beforeEach(() => {
    delete require.cache[require.resolve("../../email/gmail-sync")];
    ({ gmailSync } = require("../../email/gmail-sync"));
    origHandleRateLimit = gmailSync._handleRateLimit; // capture before any stub
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gmail-sync-test-"));
  });

  afterEach(() => {
    // [FIX] restore the production method - the old tests stubbed
    // _handleRateLimit and leaked it into any later test in this file.
    if (origHandleRateLimit) gmailSync._handleRateLimit = origHandleRateLimit;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("F-2: _saveCheckpoint persists caller state (nextBatchIndex)", () => {
    gmailSync._checkpointPath = path.join(tmp, ".sync-checkpoint.json");
    gmailSync._saveCheckpoint({ nextBatchIndex: 300, processed: 42, skipped: 7, errors: 1 });
    const cp = JSON.parse(fs.readFileSync(gmailSync._checkpointPath, "utf8"));
    expect(cp.nextBatchIndex).toBe(300);
    expect(cp.processed).toBe(42);
    expect(cp.skipped).toBe(7);
    expect(cp.errors).toBe(1);
  });

  it("F-2: no-arg _saveCheckpoint still writes legacy checkpoint shape", () => {
    gmailSync._checkpointPath = path.join(tmp, ".sync-checkpoint.json");
    gmailSync._saveCheckpoint();
    const cp = JSON.parse(fs.readFileSync(gmailSync._checkpointPath, "utf8"));
    expect(cp.timestamp).toBeTruthy();
    expect(typeof cp.lastMessageIndex).toBe("number");
  });


  it("SUCCESS PATH: a real message is written and counted (processed > 0)", async () => {
    gmailSync.setAccessToken("fake-token");
    const b64 = Buffer.from("hello world body", "utf8").toString("base64");
    gmailSync._gmailFetch = async (endpoint) => {
      if (endpoint === "users/me/profile") return { historyId: "1" };
      if (endpoint.startsWith("users/me/messages?")) return { messages: [{ id: "m1" }] };
      if (endpoint.startsWith("users/me/messages/m1")) {
        return {
          id: "m1",
          threadId: "t1",
          internalDate: String(Date.now()),
          payload: {
            mimeType: "text/plain",
            headers: [
              { name: "Subject", value: "Quarterly report Q3" },
              { name: "From", value: "alice@example.com" },
              { name: "To", value: "ivan@example.com" },
              { name: "Date", value: new Date().toUTCString() },
            ],
            body: { data: b64 },
          },
        };
      }
      return { error: { code: 404, message: "unexpected endpoint " + endpoint } };
    };

    const res = await gmailSync.syncViaAPI({ outputDir: tmp, maxMessages: 5, since: "all" });

    // The whole point: the SUCCESS accounting must actually run.
    expect(res.processed).toBeGreaterThan(0);
    expect(res.errors).toBe(0);
    const written = fs.readdirSync(tmp).filter((f) => f.startsWith("email_gapi_"));
    expect(written.length).toBe(1);

    // Round-trip: the persisted JSON must carry the real subject, not a stub.
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, written[0]), "utf8"));
    expect(String(saved.subject || "")).toContain("Quarterly report");
  }, 10000);
  it("F-1: persistent 429 terminates with errors counted (no infinite retry)", async () => {
    gmailSync.setAccessToken("fake-token");
    const calls = { get: 0 };
    gmailSync._gmailFetch = async (endpoint) => {
      if (endpoint === "users/me/profile") return { historyId: "1" };
      if (endpoint.startsWith("users/me/messages?")) {
        return { messages: [{ id: "m1" }] };
      }
      calls.get++;
      return { error: { code: 429, message: "Rate limit exceeded" } };
    };
    gmailSync._handleRateLimit = async () => true; // skip real backoff sleeps

    const res = await gmailSync.syncViaAPI({ outputDir: tmp, maxMessages: 1, since: "all" });

    expect(calls.get).toBe(3); // retries=2 → 3 total attempts, then bail
    expect(res.errors).toBeGreaterThanOrEqual(1);
    expect(res.processed).toBe(0);
  }, 10000);

  it("F-1: 403 permission-denied also terminates (no infinite retry)", async () => {
    gmailSync.setAccessToken("fake-token");
    gmailSync._gmailFetch = async (endpoint) => {
      if (endpoint === "users/me/profile") return { historyId: "1" };
      if (endpoint.startsWith("users/me/messages?")) {
        return { messages: [{ id: "m1" }, { id: "m2" }] };
      }
      return { error: { code: 403, message: "PERMISSION_DENIED" } };
    };
    gmailSync._handleRateLimit = async () => true;

    const res = await gmailSync.syncViaAPI({ outputDir: tmp, maxMessages: 2, since: "all" });

    expect(res.errors).toBeGreaterThanOrEqual(2); // both messages failed and returned
    expect(res.processed).toBe(0);
  }, 10000);
});
