/**
 * w1110-gmail-rest-pause-timer.test.js — W1110 timer-hygiene pins
 *
 * Frontier: the Gmail REST (OAuth) sync path, `GmailSync.syncViaAPI()`.
 *
 * Defect verified by reading the pre-fix code (src/email/gmail-sync.js):
 *   the pause branch awaited an inline
 *     `new Promise(resolve => { const check = setInterval(..., 500); ... })`
 *   — the handle was never bound to a variable that could be unref'd or cleared
 *   outside the tick, so:
 *     (1) a paused sync kept the Node event loop alive (no unref) and could
 *         never reach a natural process exit while paused;
 *     (2) there was no single release point — abandoning the await left a live
 *         500 ms poll behind.
 *   Additionally `_syncing` was cleared in two hand-written places (happy path +
 *   catch) instead of one `finally`, so any new early exit re-introduces a
 *   permanently "Sync already in progress" instance.
 *
 * Pins:
 *   P1 `_waitForResume()` does not arm a timer when already resumed/cancelled.
 *   P2 the armed poll handle is unref'd  → cannot pin the process open.
 *   P3 the armed poll handle is cleared on resume (settle-once).
 *   P4 the armed poll handle is cleared on cancel.
 *   P5 `syncViaAPI()` always releases `_syncing` (finally), even on throw.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

describe("W1110 gmail REST pause timer hygiene", () => {
  let gmailSync, tmp;

  function instrumentTimers() {
    const origSetInterval = global.setInterval;
    const origClearInterval = global.clearInterval;
    const armed = [];
    const cleared = [];
    global.setInterval = (fn, ms, ...rest) => {
      const h = origSetInterval(fn, ms, ...rest);
      const origUnref = typeof h.unref === "function" ? h.unref.bind(h) : null;
      h.__unrefCalled = false;
      if (origUnref) {
        h.unref = () => {
          h.__unrefCalled = true;
          return origUnref();
        };
      }
      armed.push(h);
      return h;
    };
    global.clearInterval = (h) => {
      if (h) cleared.push(h);
      return origClearInterval(h);
    };
    return {
      armed,
      cleared,
      restore() {
        global.setInterval = origSetInterval;
        global.clearInterval = origClearInterval;
      },
    };
  }

  beforeEach(() => {
    delete require.cache[require.resolve("../../email/gmail-sync")];
    ({ gmailSync } = require("../../email/gmail-sync"));
    gmailSync._paused = false;
    gmailSync._cancelled = false;
    gmailSync._syncing = false;
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "w1110-gmail-"));
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("P1: does not arm a poll timer when the sync is not paused", async () => {
    const t = instrumentTimers();
    try {
      gmailSync._paused = false;
      await gmailSync._waitForResume(5); // must resolve immediately
      expect(t.armed.length).toBe(0);
    } finally {
      t.restore();
    }
  });

  it("P1b: does not arm a poll timer when already cancelled", async () => {
    const t = instrumentTimers();
    try {
      gmailSync._paused = true;
      gmailSync._cancelled = true;
      await gmailSync._waitForResume(5);
      expect(t.armed.length).toBe(0);
    } finally {
      t.restore();
    }
  });

  it("P2: the pause poll handle is unref'd (cannot pin the process open)", async () => {
    const t = instrumentTimers();
    try {
      gmailSync._paused = true;
      const p = gmailSync._waitForResume(5);
      expect(t.armed.length).toBe(1);
      expect(t.armed[0].__unrefCalled).toBe(true);
      gmailSync._paused = false;
      await p;
    } finally {
      t.restore();
    }
  });

  it("P3: the pause poll timer is cleared on resume", async () => {
    const t = instrumentTimers();
    try {
      gmailSync._paused = true;
      const p = gmailSync._waitForResume(5);
      const handle = t.armed[0];
      gmailSync._paused = false;
      await p;
      expect(t.cleared).toContain(handle);
    } finally {
      t.restore();
    }
  });

  it("P4: the pause poll timer is cleared on cancel", async () => {
    const t = instrumentTimers();
    try {
      gmailSync._paused = true;
      const p = gmailSync._waitForResume(5);
      const handle = t.armed[0];
      gmailSync._cancelled = true;
      await p;
      expect(t.cleared).toContain(handle);
    } finally {
      t.restore();
    }
  });

  it("P5: syncViaAPI releases _syncing via finally when the REST call throws", async () => {
    gmailSync._accessToken = "fake-token";
    gmailSync._gmailFetch = async () => {
      throw new Error("kaboom-from-gmail");
    };
    const res = await gmailSync.syncViaAPI({ outputDir: tmp });
    expect(res.error).toBe("kaboom-from-gmail");
    expect(gmailSync._syncing).toBe(false);
  });

  it("P5b: a second syncViaAPI call is not blocked after a failed run", async () => {
    gmailSync._accessToken = "fake-token";
    let calls = 0;
    gmailSync._gmailFetch = async () => {
      calls++;
      throw new Error("fail-" + calls);
    };
    await gmailSync.syncViaAPI({ outputDir: tmp });
    const second = await gmailSync.syncViaAPI({ outputDir: tmp });
    expect(calls).toBe(2);
    expect(second.error).toBe("fail-2"); // reached the fetch stage, not "already in progress"
  });
});
