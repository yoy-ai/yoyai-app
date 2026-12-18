"use strict";

/**
 * P3-87 — channel parity + restart coalescing (Boss, 2026-10-29):
 *   1. "點解 chatroom 唔見佢哋彈出嚟但係淨係 Telegram 彈出嚟" — progress
 *      checkpoints were Telegram-only; they now also surface in the desktop
 *      chatroom as an ephemeral toast (no history / AI-context pollution).
 *      Throttle 4 → 10 min so notices stop feeling like noise.
 *   2. "成日無啦啦自己 restart" — deploy-main-sync bounced every idle agent on
 *      every src advance; now coalesced to ≤1 restart per 30 min window.
 */

const fs = require("fs");
const path = require("path");

const REPO = path.join(__dirname, "..", "..", "..");
const readSrc = (rel) => fs.readFileSync(path.join(REPO, "src", rel), "utf8");

describe("P3-87 — checkpoint parity", () => {
  test("G1: checkpoint throttle is 10 min, not 4", () => {
    const s = readSrc("chatroom/relay.js") + readSrc("chatroom/relay-pm-stream.js"); // C502: stream family moved to mixin
    expect(s).toContain("sinceMs >= 10 * 60 * 1000");
    expect(s).not.toContain("sinceMs >= 4 * 60 * 1000");
  });

  test("G2: TG checkpoint mirrored to the desktop chatroom, same block", () => {
    const s = readSrc("chatroom/relay.js") + readSrc("chatroom/relay-pm-stream.js"); // C502: stream family moved to mixin
    expect(s).toContain('webContents.send("system-notice"');
    expect(s).toContain('kind: "checkpoint"');
    const iTg = s.indexOf("this.telegramRef?.send?.({ text: _ckptText })");
    const iUi = s.indexOf('webContents.send("system-notice"');
    expect(iTg).toBeGreaterThan(-1);
    expect(iUi).toBeGreaterThan(iTg);
    expect(iUi - iTg).toBeLessThan(900);
  });

  test("G3: preload exposes onSystemNotice; dedicated renderer file consumes it", () => {
    expect(readSrc("preload.js") + readSrc("preload-parts/ipc-events.js")).toContain('ipcRenderer.on("system-notice"');
    const r = readSrc("renderer/js/channel-parity-notice.js");
    expect(r).toContain("window.YOY.onSystemNotice");
    expect(r).toContain('showToast(text, "info")');
    expect(readSrc("renderer/index.html")).toContain("js/channel-parity-notice.js");
    // pinned-geometry file stays untouched
    expect(readSrc("renderer/js/index-inline-1.js")).not.toContain("onSystemNotice");
  });
});

describe("P3-87 — restart coalescing (live deploy script)", () => {
  test("G4: deploy-main-sync.sh coalesces restarts within 30 min", () => {
    const live = path.join(process.env.HOME || "", "YOY", "deploy-main-sync.sh");
    if (!fs.existsSync(live)) return; // not this machine's role
    const s = fs.readFileSync(live, "utf8");
    expect(s).toContain(".deploy-last-bounce.");
    expect(s).toContain("COALESCE_SECONDS:-1800");
    expect(s).toContain("coalesced — last restart");
    expect(s).toContain('if [ "$FORCE" != "1" ]; then');
    expect(s).toContain("run-heartbeat"); // P3-85 gate still present
  });
});
