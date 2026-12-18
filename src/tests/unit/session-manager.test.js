/**
 * session-manager.test.js - Unit tests for Session Manager
 *
 * Behavioural tests: instantiate the real SessionManager and assert
 * observable state transitions (previously these were source-text
 * includes() checks that passed even if every behaviour was broken).
 *
 * Run: npm test
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const SRC = path.join(__dirname, "..", "..");
const sessionManagerPath = path.join(SRC, "ai", "session-manager.js");

const { SessionManager } = require(sessionManagerPath);

// Each manager gets a throwaway data dir so checkpoints never touch real state.
function newManager(overrides = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-session-"));
  return new SessionManager(Object.assign({ dataDir }, overrides));
}

// -- 1. Module Load -----------------------------------------------------------
describe("Session Manager - Module Load", () => {
  it("session-manager.js should load without error", () => {
    expect(() => require(sessionManagerPath)).not.toThrow();
  });

  it("exports a SessionManager class", () => {
    expect(typeof SessionManager).toBe("function");
  });
});

// -- 2. Session Lifecycle States ---------------------------------------------
describe("Session Manager - Lifecycle States", () => {
  it("starts inactive with no session and zero messages", () => {
    const sm = newManager();
    expect(sm.sessionState).toBe("inactive");
    expect(sm.sessionId).toBeNull();
    expect(sm.messageCount).toBe(0);
  });

  it("startSession activates and returns the session id", () => {
    const sm = newManager();
    const id = sm.startSession("s-lifecycle");
    expect(id).toBe("s-lifecycle");
    expect(sm.sessionId).toBe("s-lifecycle");
    expect(sm.sessionState).toBe("active");
    expect(typeof sm.createdAt).toBe("number");
  });

  it("pause only applies to an active session", () => {
    const sm = newManager();
    expect(sm.pauseSession()).toBe("inactive");
    sm.startSession("s-pause");
    expect(sm.pauseSession()).toBe("paused");
    expect(sm.sessionState).toBe("paused");
  });

  it("resume only applies to a paused session", () => {
    const sm = newManager();
    expect(sm.resumeSession()).toBe("inactive");
    sm.startSession("s-resume");
    expect(sm.resumeSession()).toBe("active");
    sm.pauseSession();
    expect(sm.resumeSession()).toBe("active");
  });

  it("endSession returns the session to inactive", () => {
    const sm = newManager();
    sm.startSession("s-end");
    expect(sm.endSession()).toBe("s-end");
    expect(sm.sessionState).toBe("inactive");
  });
});

// -- 3. Checkpoint Mechanism --------------------------------------------------
describe("Session Manager - Checkpoint", () => {
  it("saveCheckpoint writes a file into the session directory", () => {
    const sm = newManager();
    sm.startSession("s-ckpt");
    sm.recordMessage("user", 10);
    const before = fs.readdirSync(sm.sessionDir).length;
    sm.saveCheckpoint();
    const after = fs.readdirSync(sm.sessionDir).length;
    expect(after).toBeGreaterThan(before);
  });

  it("loadCheckpoint restores the recorded message count", () => {
    const sm = newManager();
    sm.startSession("s-load");
    sm.recordMessage("user", 10);
    sm.recordMessage("assistant", 20);
    expect(sm.messageCount).toBe(2);
    sm.saveCheckpoint();
    const loaded = sm.loadCheckpoint("s-load");
    expect(loaded).toBeTruthy();
    expect(sm.messageCount).toBe(2);
  });
});

// -- 4. Context Budget --------------------------------------------------------
describe("Session Manager - Context Budget", () => {
  it("reports ok well below the warn threshold", () => {
    const sm = newManager({ maxTokens: 100000 });
    const r = sm.checkContextBudget(1000);
    expect(r.decision).toBe("ok");
    expect(r.shouldCompact).toBe(false);
  });

  it("warns at or above the warn threshold (80%)", () => {
    const sm = newManager({ maxTokens: 100, warnAtPercent: 80, compactAtPercent: 95 });
    expect(sm.checkContextBudget(80).decision).toBe("warn");
    expect(sm.checkContextBudget(94).decision).toBe("warn");
  });

  it("compacts at or above the compact threshold (95%)", () => {
    const sm = newManager({ maxTokens: 100, warnAtPercent: 80, compactAtPercent: 95 });
    const r = sm.checkContextBudget(95);
    expect(r.decision).toBe("compact");
    expect(r.shouldCompact).toBe(true);
  });
});

// -- 5. Message Count Tracking ------------------------------------------------
describe("Session Manager - Message Tracking", () => {
  it("increments messageCount on each recordMessage", () => {
    const sm = newManager();
    sm.startSession("s-msg");
    sm.recordMessage("user", 5);
    expect(sm.messageCount).toBe(1);
    const r = sm.recordMessage("assistant", 7);
    expect(r.messageCount).toBe(2);
    expect(sm.messageCount).toBe(2);
  });
});
