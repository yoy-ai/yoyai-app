// TAIL-001 regression: AccountManager.initialize() must not leave the 3s
// startup timeout alive once getUser() wins the race.
//
// Before the fix the timer promise was created inline and never cleared, so a
// fast getUser() still left a live 3000ms handle behind. Under vitest that
// shows up as "test did not exit" / open-handle flakiness, and any test that
// stubs timers can hang. The assertion below tracks real timer ids, so it
// fails if the finally-block cleanup is ever removed.
const fs = require("fs");
const os = require("os");
const path = require("path");

const { AccountManager } = require("../../account/account-manager.js");

describe("account-manager startup timeout", () => {
  it("leaves no live timer when getUser resolves immediately", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-am-"));
    const sessionFile = path.join(tmpDir, "session.json");
    fs.writeFileSync(sessionFile, JSON.stringify({ access_token: "a", refresh_token: "r" }), "utf8");

    const mgr = Object.create(AccountManager.prototype);
    mgr.dataDir = tmpDir;
    mgr.sessionPath = sessionFile;
    mgr.profile = null;
    mgr.subscription = null;
    mgr.isLoggedIn = false;
    mgr.client = {
      fromJSON() {},
      getUser: async () => ({ email: "unit@example.com" }),
      refreshSession: async () => {},
    };
    mgr.loadProfile = async () => {};
    mgr.loadSubscription = async () => {};
    mgr.saveSession = () => {};
    mgr.checkActivationGate = async () => ({ allowed: true });

    const liveTimers = new Set();
    const realSetTimeout = global.setTimeout;
    const realClearTimeout = global.clearTimeout;
    global.setTimeout = function patchedSetTimeout(...args) {
      const id = realSetTimeout(...args);
      liveTimers.add(id);
      return id;
    };
    global.clearTimeout = function patchedClearTimeout(id) {
      liveTimers.delete(id);
      return realClearTimeout(id);
    };

    const started = Date.now();
    let result;
    try {
      result = await mgr.initialize();
    } finally {
      global.setTimeout = realSetTimeout;
      global.clearTimeout = realClearTimeout;
    }
    const elapsed = Date.now() - started;

    try {
      expect(result.loggedIn).toBe(true);
      expect(result.user.email).toBe("unit@example.com");
      // Fast path: must not wait for the 3s timeout.
      expect(elapsed).toBeLessThan(2000);
      // The real regression guard: zero timers still alive after resolve.
      expect(liveTimers.size).toBe(0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
