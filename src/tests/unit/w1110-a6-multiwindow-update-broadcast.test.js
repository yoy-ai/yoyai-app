"use strict";
/**
 * A6 — reliability:multi-window-update
 *
 * Contract: auto-update notifications (update-available / update-progress /
 * update-downloaded / update-error) are RENDERER-facing. When the app has more
 * than one BrowserWindow open, EVERY live window must receive them — otherwise a
 * user working in a secondary window never sees the update banner and the app
 * installs silently underneath them.
 *
 * Defect this pins: _send() resolved ONLY ctx.getMainWindow(), so with 2+ open
 * windows the non-main windows were blind to the whole update lifecycle.
 */
const { EventEmitter } = require("node:events");
const { registerAutoUpdate, detachAutoUpdate } = require("../../main/whenready-autoupdate");

function makeWindow(id) {
  const received = [];
  return {
    id,
    received,
    isDestroyed: () => false,
    webContents: {
      send(channel, payload) {
        received.push({ channel, payload });
      },
    },
  };
}

function makeUpdater() {
  return new EventEmitter();
}

function makeCtx(windows, mainWindow) {
  return {
    get autoUpdater() {
      return ctxUpdater;
    },
    getMainWindow: () => (mainWindow === undefined ? windows[0] : mainWindow),
    getAllWindows: () => windows,
  };
}

let ctxUpdater;

describe("A6 multi-window auto-update broadcast", () => {
  afterEach(() => {
    detachAutoUpdate();
  });

  it("delivers update-available to EVERY live window (not just the main one)", () => {
    const w1 = makeWindow(1);
    const w2 = makeWindow(2);
    const w3 = makeWindow(3);
    ctxUpdater = makeUpdater();

    registerAutoUpdate(makeCtx([w1, w2, w3], w1));
    ctxUpdater.emit("update-available", { version: "9.9.9", releaseDate: "2026-11-23" });

    for (const w of [w1, w2, w3]) {
      expect(w.received.length, `window ${w.id} must receive update-available`).toBe(1);
      expect(w.received[0].channel).toBe("update-available");
      expect(w.received[0].payload.version).toBe("9.9.9");
    }
  });

  it("delivers the whole lifecycle (progress / downloaded / error) to secondary windows too", () => {
    const w1 = makeWindow(1);
    const w2 = makeWindow(2);
    ctxUpdater = makeUpdater();

    registerAutoUpdate(makeCtx([w1, w2], w1));
    ctxUpdater.emit("download-progress", { percent: 42.4, transferred: 1, total: 2, bytesPerSecond: 3 });
    ctxUpdater.emit("update-downloaded", { version: "9.9.9", releaseDate: null });
    ctxUpdater.emit("error", new Error("feed unreachable"));

    const channels2 = w2.received.map((r) => r.channel);
    expect(channels2).toEqual(["update-progress", "update-downloaded", "update-error"]);
    expect(w2.received[0].payload.percent).toBe(42);
    expect(w2.received[2].payload.message).toBe("feed unreachable");
  });

  it("skips destroyed windows without throwing and still reaches live ones", () => {
    const live = makeWindow(1);
    const dead = makeWindow(2);
    dead.isDestroyed = () => true;
    ctxUpdater = makeUpdater();

    registerAutoUpdate(makeCtx([live, dead], live));
    expect(() => ctxUpdater.emit("update-available", { version: "1.0.1" })).not.toThrow();
    expect(live.received.length).toBe(1);
    expect(dead.received.length).toBe(0);
  });

  it("falls back to getMainWindow when the host exposes no getAllWindows (single-window hosts unchanged)", () => {
    const only = makeWindow(1);
    ctxUpdater = makeUpdater();

    registerAutoUpdate({
      get autoUpdater() {
        return ctxUpdater;
      },
      getMainWindow: () => only,
    });
    ctxUpdater.emit("update-available", { version: "2.0.0" });

    expect(only.received.length).toBe(1);
    expect(only.received[0].payload.version).toBe("2.0.0");
  });

  it("never double-sends to the same window when getAllWindows overlaps the main window", () => {
    const w1 = makeWindow(1);
    const w2 = makeWindow(2);
    ctxUpdater = makeUpdater();

    registerAutoUpdate(makeCtx([w1, w2, w1], w1));
    ctxUpdater.emit("update-available", { version: "3.0.0" });

    expect(w1.received.length).toBe(1);
    expect(w2.received.length).toBe(1);
  });
});
