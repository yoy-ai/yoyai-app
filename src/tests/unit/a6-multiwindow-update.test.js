/**
 * A6 reliability:multi-window-update — class-level regression tests.
 * ROOT CAUSE under test: update IPC (update-available/progress/downloaded)
 * was sent ONLY to ctx.getMainWindow() (whenready-autoupdate.js L105-108),
 * so with multiple windows open, window #2+'s update banner never fired.
 *
 * RED before fix: update-window-broadcast.js did not exist → suite cannot
 * even load. GREEN after fix: multi-window delivery proven at mechanism level.
 *
 * (vitest 4: require("vitest") from CJS test files is forbidden — see w341
 * lesson. ESM harness + createRequire bridge for the CJS module under test,
 * per dedup-window-owner.test.js convention.)
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const nodeRequire = createRequire(import.meta.url);
const { resolveUpdateTargets, broadcastUpdateToAllWindows } = nodeRequire("../../main/update-window-broadcast.js");

function mkWin(id, { destroyed = false, throwOnSend = false } = {}) {
  const sends = [];
  const win = {
    id,
    isDestroyed: () => destroyed,
    webContents: {
      send: (ch, payload) => {
        if (throwOnSend) throw new Error(`win-${id} send exploded`);
        sends.push([ch, payload]);
      },
    },
    _sends: sends,
  };
  return win;
}

describe("A6 multi-window-update — resolveUpdateTargets", () => {
  it("includes ALL live windows, not just the main one", () => {
    const w1 = mkWin("w1");
    const w2 = mkWin("w2");
    const w3 = mkWin("w3");
    const targets = resolveUpdateTargets(
      () => [w1, w2, w3],
      () => w1,
    );
    expect(targets).toEqual([w1, w2, w3]);
    expect(targets.length).toBe(3);
  });

  it("skips destroyed windows but keeps the rest (one dead window cannot starve the family)", () => {
    const w1 = mkWin("w1");
    const w2 = mkWin("w2", { destroyed: true });
    const w3 = mkWin("w3");
    const targets = resolveUpdateTargets(() => [w1, w2, w3]);
    expect(targets).toEqual([w1, w3]);
  });

  it("skips poisoned window objects without throwing", () => {
    const poisoned = {
      get isDestroyed() {
        throw new Error("zombie");
      },
    };
    const ok = mkWin("ok");
    expect(resolveUpdateTargets(() => [poisoned, ok])).toEqual([ok]);
  });

  it("skips windows without a callable webContents.send", () => {
    const noBridge = { isDestroyed: () => false, webContents: {} };
    const ok = mkWin("ok");
    expect(resolveUpdateTargets(() => [noBridge, ok])).toEqual([ok]);
  });

  it("dedupes a window repeated across accessors", () => {
    const w1 = mkWin("w1");
    const w2 = mkWin("w2");
    expect(
      resolveUpdateTargets(
        () => [w1, w2],
        () => w1,
      ),
    ).toEqual([w1, w2]);
  });

  it("survives accessor throwing / returning garbage", () => {
    const w1 = mkWin("w1");
    expect(
      resolveUpdateTargets(
        () => {
          throw new Error("ctx exploded");
        },
        () => w1,
      ),
    ).toEqual([w1]);
    expect(
      resolveUpdateTargets(
        () => undefined,
        () => w1,
      ),
    ).toEqual([w1]);
    expect(
      resolveUpdateTargets(
        () => ({ not: "an array" }),
        () => w1,
      ),
    ).toEqual([w1]);
  });

  it("returns [] when no accessor is wired at all (no crash)", () => {
    expect(resolveUpdateTargets(null, null, null)).toEqual([]);
  });
});

describe("A6 multi-window-update — broadcastUpdateToAllWindows", () => {
  it("LEGACY ROOT CAUSE: multi-window ctx delivers to every window (old _send delivered to main only)", () => {
    const wMain = mkWin("main");
    const wSecond = mkWin("second");
    const ctx = {
      getAllWindows: () => [wMain, wSecond],
      getMainWindow: () => wMain,
    };
    const res = broadcastUpdateToAllWindows(ctx, "update-available", { version: "9.9.9" });
    expect(res).toEqual({ sent: 2, failed: 0, errors: [] });
    expect(wSecond._sends).toEqual([["update-available", { version: "9.9.9" }]]);
    expect(wMain._sends).toEqual([["update-available", { version: "9.9.9" }]]);
  });

  it("collects per-window send failures without starving the other windows", () => {
    const bad = mkWin("bad", { throwOnSend: true });
    const good = mkWin("good");
    const ctx = { getAllWindows: () => [bad, good] };
    const res = broadcastUpdateToAllWindows(ctx, "update-progress", { percent: 50 });
    expect(res.sent).toBe(1);
    expect(res.failed).toBe(1);
    expect(res.errors).toEqual(["win-bad send exploded"]);
    expect(good._sends.length).toBe(1);
  });

  it("no-window ctx → zero sent, no throw", () => {
    expect(broadcastUpdateToAllWindows({}, "update-downloaded", {})).toEqual({
      sent: 0,
      failed: 0,
      errors: [],
    });
  });

  it("all three update channels pass through untouched", () => {
    const w = mkWin("w");
    const ctx = { getAllWindows: () => [w] };
    broadcastUpdateToAllWindows(ctx, "update-available", { version: "1" });
    broadcastUpdateToAllWindows(ctx, "update-progress", { percent: 99 });
    broadcastUpdateToAllWindows(ctx, "update-downloaded", { version: "1" });
    expect(w._sends.map((s) => s[0])).toEqual(["update-available", "update-progress", "update-downloaded"]);
  });
});
