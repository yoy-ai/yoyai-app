"use strict";

/**
 * T2-BI - closing the window must SAY that YOY is still running.
 *
 * Boss closed the window on Windows, saw the processes still alive, and concluded the app could not be
 * closed. The behaviour is intentional (channels and scheduled work live in the main process), but it
 * was silent, and the Quit affordance is a tray icon usually hidden in the Windows overflow area.
 *
 * Pins: the notice exists, fires once per process, names the tray Quit path, and can never throw into
 * the window lifecycle (a missing notification sink must not break close handling).
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "../../main/window-lifecycle-band.js");
const src = fs.readFileSync(SRC, "utf8");

describe("t2bi close notice", () => {
  it("window-all-closed still does NOT quit", () => {
    const i = src.indexOf('app.on("window-all-closed"');
    assert.ok(i > -1);
    const body = src.slice(i, i + 1600);
    // Strip comment lines first: the block deliberately MENTIONS `app.quit()` ("Do NOT add
    // app.quit() here") and a naive substring test catches the warning as if it were the bug.
    const code = body
      .split("\n")
      .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
      .join("\n");
    assert.ok(!/app\.quit\s*\(/.test(code), "must not quit — channels would disconnect");
  });

  it("it explains that the agent is still running and how to stop it", () => {
    assert.ok(/still running/i.test(src), "the notice must say the app is still running");
    assert.ok(/tray/i.test(src), "it must point at the tray");
    assert.ok(/Quit/i.test(src), "it must name the Quit action");
  });

  it("it fires at most once per process", () => {
    assert.ok(/_closeNoticeShown/.test(src), "needs a once-guard");
    const guardUses = src.match(/_closeNoticeShown/g) || [];
    assert.ok(guardUses.length >= 2, "guard must be read and set");
  });

  it("a broken notification path cannot break the lifecycle", () => {
    const i = src.indexOf('app.on("window-all-closed"');
    const body = src.slice(i, i + 1600);
    assert.ok(/try\s*\{/.test(body) && /catch\s*\(/.test(body), "notice must be inside try/catch");
  });
});
