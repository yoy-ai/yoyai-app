/**
 * w1110-gmail-imap-pause-release.test.js — W1110-A13 pin
 *
 * Bug pinned here: `GmailSync.sync()` (IMAP mode) has two pause exits — one at the
 * top of the folder loop, one inside the per-message loop. Both `return
 * { paused: true }` from INSIDE the `try`, and neither released `_syncing`.
 *
 * In IMAP mode a pause genuinely ENDS the run: unlike the Gmail REST path there is
 * no `_waitForResume()` park, so the loop that would have cleared the flag is the
 * very one returning. Consequences:
 *   1. `getStatus()` reports `syncing: true` forever with nothing running.
 *   2. `resume()` only flips `_paused` — it cannot restart anything, because the
 *      loop is gone. The instance then hits the `if (this._syncing)` guard on every
 *      later `sync()` and answers "Sync already in progress" permanently.
 *   3. `cancel()` does not clear `_syncing` either, so there is NO recovery path
 *      short of restarting the app.
 *
 * These tests are RED on the pre-fix source (each `expect(..._syncing).toBe(false)`
 * after a pause sees `true`, and the post-resume `sync()` returns the wedge error).
 *
 * Hermetic: NO network. `gmail-sync.js` does a native `require("imapflow")` at
 * module load, which bypasses vitest's module registry, so the stub is pre-seeded
 * into `require.cache` BEFORE the module under test is required — same idiom as
 * `w1110-gmail-imap-socket-release.test.js` (W1110-A10).
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const state = { instances: [], messages: [] };

class FakeImapFlow {
  constructor(opts) {
    this.opts = opts;
    this.logoutCalls = 0;
    this.closeCalls = 0;
    state.instances.push(this);
  }
  async connect() {
    return true;
  }
  async list() {
    return [{ path: "INBOX" }, { path: "[Gmail]/Sent Mail" }];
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
  async logout() {
    this.logoutCalls++;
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

describe("W1110-A13 — IMAP pause releases _syncing (no permanent wedge)", () => {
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
    outputDir = fs.mkdtempSync(path.join(os.tmpdir(), "w1110-imap-pause-"));
  });

  afterEach(() => {
    fs.rmSync(outputDir, { recursive: true, force: true });
  });

  it("early pause (folder boundary): _syncing is released — pre-fix stays true forever", async () => {
    const res = await gmailSync.sync({
      outputDir,
      folders: ["INBOX"],
      onProgress: () => {
        gmailSync._paused = true;
      },
    });

    expect(res.paused).toBe(true);
    expect(gmailSync._syncing).toBe(false);
  });

  it("pause inside the message loop: _syncing is released — pre-fix stays true forever", async () => {
    state.messages = [
      { uid: 101, envelope: { subject: "hi" }, flags: [], labels: [] },
    ];

    const res = await gmailSync.sync({
      outputDir,
      folders: ["INBOX"],
      onProgress: (p) => {
        // The loop emits phase "Syncing INBOX" right before iterating messages.
        if (String(p?.phase || "").startsWith("Syncing ")) gmailSync._paused = true;
      },
    });

    expect(res.paused).toBe(true);
    expect(gmailSync._syncing).toBe(false);
    expect(state.instances[0].logoutCalls).toBe(1);
  });

  it("getStatus() does not claim syncing after a pause with no loop in flight", async () => {
    await gmailSync.sync({
      outputDir,
      folders: ["INBOX"],
      onProgress: () => {
        gmailSync._paused = true;
      },
    });

    expect(gmailSync.getStatus().syncing).toBe(false);
    expect(gmailSync.getStatus().progress.phase).toBe("paused");
  });

  it("recovery: resume() then sync() starts a fresh run instead of wedging on 'Sync already in progress'", async () => {
    await gmailSync.sync({
      outputDir,
      folders: ["INBOX"],
      onProgress: () => {
        gmailSync._paused = true;
      },
    });

    expect(gmailSync.resume()).toBe(true);

    const again = await gmailSync.sync({ outputDir, folders: ["INBOX"] });

    expect(again.error).toBeUndefined();
    expect(again.paused).toBeUndefined();
    expect(state.instances).toHaveLength(2); // a second, real connection was opened
  });

  it("guard intact: a genuinely concurrent sync is still rejected with the same message", async () => {
    gmailSync._syncing = true;
    gmailSync._paused = false;

    const res = await gmailSync.sync({ outputDir, folders: ["INBOX"] });

    expect(res.error).toBe("Sync already in progress");
    expect(state.instances).toHaveLength(0);
  });

  it("happy path unchanged: completes, releases the flag and logs out", async () => {
    const res = await gmailSync.sync({ outputDir, folders: ["INBOX"] });

    expect(res.error).toBeUndefined();
    expect(res.paused).toBeUndefined();
    expect(gmailSync._syncing).toBe(false);
    expect(state.instances[0].logoutCalls).toBe(1);
  });

  it("cancel path unchanged: flag released, not reported as paused", async () => {
    const res = await gmailSync.sync({
      outputDir,
      folders: ["INBOX"],
      onProgress: () => {
        gmailSync.cancel();
      },
    });

    expect(res.paused).toBeUndefined();
    expect(gmailSync._syncing).toBe(false);
    expect(state.instances[0].logoutCalls).toBe(1);
  });
});
