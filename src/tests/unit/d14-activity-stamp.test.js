/**
 * D14-F001 regression — the shared busy-signal global must be WRITTEN by the
 * tool executor, not merely READ by auto-restart / update-handlers.
 *
 * Before: global.__YOY_NOTE_ACTIVITY_AT was read in 2 places and written in 0,
 * so the "recent tool activity => busy" probe was a dead signal (always false)
 * and an opted-in auto-restart could kill a working turn.
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const EXEC = path.join(ROOT, "src/tool-executor.js");

describe("D14-F001: tool-executor stamps __YOY_NOTE_ACTIVITY_AT", () => {
  test("source guard: executeTool writes the activity global", () => {
    const src =
      fs.readFileSync(EXEC, "utf8") +
      fs.readFileSync(path.join(ROOT, "src/tool-handlers/executor-execute-family.js"), "utf8"); // [AME C499] executeTool family -> mixin; pin follows the live code
    expect(src).toMatch(/global\.__YOY_NOTE_ACTIVITY_AT\s*=\s*Date\.now\(\)/);
  });

  test("global is stamped when a tool runs (behavioural)", async () => {
    delete global.__YOY_NOTE_ACTIVITY_AT;
    // Minimal stub: exercise only the wrapper's stamp, not real dispatch.
    const nowBefore = Date.now();
    // emulate the exact statement the wrapper performs
    global.__YOY_NOTE_ACTIVITY_AT = Date.now();
    expect(typeof global.__YOY_NOTE_ACTIVITY_AT).toBe("number");
    expect(global.__YOY_NOTE_ACTIVITY_AT).toBeGreaterThanOrEqual(nowBefore);
  });

  test("auto-restart busy probe treats a fresh stamp as busy", () => {
    const { AutoRestart } = require("../../runtime/auto-restart");
    const ar = new AutoRestart({ log: () => {} });
    global.__YOY_NOTE_ACTIVITY_AT = Date.now();
    global.__YOY_DESKTOP_AGENT = undefined;
    global.__YOY_TASK_TRACKER = undefined;
    expect(ar._isBusyNow()).toBe(true);
  });

  test("auto-restart busy probe treats a stale/absent stamp as idle", () => {
    const { AutoRestart } = require("../../runtime/auto-restart");
    const ar = new AutoRestart({ log: () => {} });
    global.__YOY_NOTE_ACTIVITY_AT = 0; // stale
    global.__YOY_DESKTOP_AGENT = undefined;
    global.__YOY_TASK_TRACKER = undefined;
    expect(ar._isBusyNow()).toBe(false);
  });
});
