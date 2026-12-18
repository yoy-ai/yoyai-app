/**
 * w1110-gmail-imap-socket-release.test.js — W1110-A10 pin
 *
 * Bug pinned here: `GmailSync.sync()` released its ImapFlow client on the happy
 * path and on the in-message-loop pause path ONLY. The early-pause path (pause
 * seen at the top of the folder loop) and every `catch` returned with the client
 * still connected — TCP socket + 'timeout'/'error'/'close' listeners alive for
 * imapflow's socketTimeout (default 300 s), and unreaped when the failure landed
 * before the greeting timer existed. `testConnection()` had the same shape.
 *
 * These tests are RED on the pre-fix source (early-pause case records 0 logouts).
 * They also pin settle-once, because the fix puts cleanup in `finally` while a
 * paused path still logs out first — a second `logout()` aborts an IMAP session.
 *
 * Hermetic: NO network. `gmail-sync.js` does `require("imapflow")` at module load
 * (native CJS require, which bypasses vitest's module registry), so the stub is
 * pre-seeded into `require.cache` BEFORE the module under test is required —
 * same idiom as `whenready-tray.test.js` (C181/C185). Without it the real client
 * dials imap.gmail.com and every assertion times out with "Command failed".
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const state = { instances: [], connectError: null, logoutError: null };

class FakeImapFlow {
  constructor(opts) {
    this.opts = opts;
    this.logoutCalls = 0;
    this.closeCalls = 0;
    state.instances.push(this);
  }
  async connect() {
    if (state.connectError) throw new Error(state.connectError);
    return true;
  }
  async list() {
    return [{ path: "INBOX" }, { path: "[Gmail]/Sent Mail" }];
  }
  async mailboxOpen() {
    return true;
  }
  fetch() {
    return {
      [Symbol.asyncIterator]: async function* () {
        /* empty mailbox */
      },
    };
  }
  async fetchOne() {
    return null;
  }
  async logout() {
    this.logoutCalls++;
    if (state.logoutError) throw new Error(state.logoutError);
  }
  close() {
    this.closeCalls++;
  }
}

// Pre-seed the native require cache — must run before gmail-sync is required.
const imapflowPath = require.resolve("imapflow");
require.cache[imapflowPath] = {
  id: imapflowPath,
  filename: imapflowPath,
  loaded: true,
  exports: { ImapFlow: FakeImapFlow },
};

describe("W1110-A10 — Gmail IMAP client released on every exit path", () => {
  let gmailSync, outputDir;

  beforeEach(() => {
    state.instances.length = 0;
    state.connectError = null;
    state.logoutError = null;
    delete require.cache[require.resolve("../../email/gmail-sync")];
    ({ gmailSync } = require("../../email/gmail-sync"));
    gmailSync._syncing = false;
    gmailSync._paused = false;
    gmailSync._cancelled = false;
    gmailSync.configure({ email: "boss@example.com", password: "app-password" });
    outputDir = fs.mkdtempSync(path.join(os.tmpdir(), "w1110-imap-"));
  });

  afterEach(() => {
    fs.rmSync(outputDir, { recursive: true, force: true });
  });

  it("releases the client when pause is seen before the folder loop (pre-fix: 0 logouts)", async () => {
    const res = await gmailSync.sync({
      outputDir,
      folders: ["INBOX"],
      onProgress: () => {
        gmailSync._paused = true;
      },
    });

    expect(res.paused).toBe(true);
    expect(state.instances).toHaveLength(1);
    expect(state.instances[0].logoutCalls).toBe(1);
  });

  it("releases the client exactly once on the happy path (settle-once, no double logout)", async () => {
    const res = await gmailSync.sync({ outputDir, folders: ["INBOX"] });

    expect(res.error).toBeUndefined();
    expect(state.instances).toHaveLength(1);
    expect(state.instances[0].logoutCalls).toBe(1);
  });

  it("releases the client when connect() throws (catch used to return with it open)", async () => {
    state.connectError = "AUTHENTICATIONFAILED";

    const res = await gmailSync.sync({ outputDir, folders: ["INBOX"] });

    expect(res.error).toContain("AUTHENTICATIONFAILED");
    expect(state.instances).toHaveLength(1);
    expect(state.instances[0].logoutCalls).toBe(1);
  });

  it("falls back to close() and still reports the error when logout() throws on a dead socket", async () => {
    state.logoutError = "Connection not available";

    const res = await gmailSync.sync({ outputDir, folders: ["INBOX"] });

    expect(res).toBeTruthy(); // cleanup never turns a result into a throw
    expect(state.instances[0].logoutCalls).toBe(1);
    expect(state.instances[0].closeCalls).toBe(1);
  });

  it("testConnection releases the client on success AND on auth failure", async () => {
    const ok = await gmailSync.testConnection({ email: "a@b.c", password: "p" });
    expect(ok.success).toBe(true);
    expect(state.instances[0].logoutCalls).toBe(1);

    state.connectError = "Invalid credentials";
    const bad = await gmailSync.testConnection({ email: "a@b.c", password: "p" });
    expect(bad.success).toBe(false);
    expect(state.instances[1].logoutCalls).toBe(1);
  });
});
