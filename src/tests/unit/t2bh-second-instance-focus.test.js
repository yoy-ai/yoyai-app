"use strict";

/**
 * T2-BH - the second launch must surface the window that is already running.
 *
 * Boss on Windows: "double-clicking the desktop shortcut does nothing". It was not broken - the app
 * had been running all along (closing the window does not quit, by design). But the PRIMARY instance
 * never called app.requestSingleInstanceLock(), so Electron's 'second-instance' event could never
 * fire on it, and the second launch quit silently. The focus/restore handler was registered and dead.
 *
 * These are source-level pins: the real behaviour needs two OS processes to observe, and a unit test
 * that spawns Electron twice would be slower and flakier than the invariant it protects.
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "../../main/instance-boot.js");
const src = fs.readFileSync(SRC, "utf8");

describe("t2bh second-instance focus wiring", () => {
  it("the PRIMARY arms requestSingleInstanceLock (without this the event never fires)", () => {
    // The call must exist outside the !gotTheLock branch. Cheap structural check: the string must
    // appear at least twice (probe branch + primary branch).
    const calls = src.match(/requestSingleInstanceLock\s*\(/g) || [];
    assert.ok(calls.length >= 2, `expected >=2 requestSingleInstanceLock calls, found ${calls.length}`);
  });

  it("a false result does NOT quit — the app's own lock is the authority (T2-BT)", () => {
    assert.ok(/_electronLockHeld/.test(src), "the primary must capture the lock result");
    // #3334: quitting here took two headless workers down. This app keeps its own lock at
    // {dataDir}/SingletonLock/lock, which occupies the path Chromium wants for its singleton symlink, so
    // requestSingleInstanceLock() is ALWAYS false and quitting on it made every worker exit 0 at boot.
    // The authoritative duplicate guard is acquireInstanceLock(); the Electron lock only feeds focus/restore.
    const i = src.indexOf("if (!_electronLockHeld)");
    assert.ok(i > -1, "the false branch must still be explicit");
    const branch = src.slice(i, i + 900);
    assert.ok(
      !/app\.quit\s*\(/.test(
        branch
          .split("\n")
          .filter((l) => !/^\s*\/\//.test(l))
          .join("\n"),
      ),
      "must not quit on a false lock result",
    );
    assert.ok(/continuing|carry on|DO NOT QUIT/i.test(branch), "and must say why it continues");
  });

  it("the second-instance handler restores and focuses the existing window", () => {
    const i = src.indexOf('app.on("second-instance"');
    assert.ok(i > -1, "handler must be registered");
    const body = src.slice(i, i + 900);
    assert.ok(/isMinimized\(\)/.test(body), "must restore a minimised window");
    assert.ok(/\.restore\(\)/.test(body), "must call restore()");
    assert.ok(/\.focus\(\)/.test(body), "must call focus()");
  });

  it("the handler is registered in the primary branch, not the quitting branch", () => {
    const primaryIdx = src.indexOf("_electronLockHeld = app.requestSingleInstanceLock()");
    const handlerIdx = src.indexOf('app.on("second-instance"');
    assert.ok(primaryIdx > -1 && handlerIdx > primaryIdx, "handler must come after the primary lock");
  });
});
