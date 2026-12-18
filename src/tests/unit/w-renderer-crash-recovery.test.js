"use strict";
/**
 * W-RECOVERY — a crashed renderer must heal itself, not leave a frozen window.
 *
 * Field evidence (2026-10-31 → 11-02, both Windows agents): `render-process-gone`
 * with reason `crashed` / exit `-1` was logged and nothing else happened. The
 * BrowserWindow kept its last painted frame, so the desktop looked completely dead
 * while the main process kept working (Telegram replies, memory writes). One instance
 * logged three of these in 48h; another logged six. Each one is a frozen desktop until
 * a human restarts the app.
 *
 * These guards pin the contract of runtime/renderer-recovery.js and its wiring into
 * window-init.js (a reload, a crash budget, an unresponsive grace window, and a loud
 * give-up — never a silent one).
 */

const fs = require("fs");
const path = require("path");

const { createRendererRecovery } = require("../../runtime/renderer-recovery");

const SRC = path.join(__dirname, "..", "..");
const readSrc = (p) => fs.readFileSync(path.join(SRC, p), "utf8");

/** Deterministic timer harness — no real waits. */
function harness(overrides = {}) {
  let clock = 1000;
  const timers = [];
  const events = [];
  const rec = createRendererRecovery({
    isAlive: () => true,
    reload: () => events.push("reload"),
    afterReload: (r) => events.push("afterReload:" + r),
    onGiveUp: (r) => events.push("giveUp:" + r),
    log: () => {},
    now: () => clock,
    setTimeout: (fn, ms) => {
      const t = { fn, ms, at: clock + ms, cancelled: false };
      timers.push(t);
      return t;
    },
    clearTimeout: (t) => {
      if (t) t.cancelled = true;
    },
    ...overrides,
  });
  return {
    rec,
    events,
    timers,
    advance(ms) {
      clock += ms;
      let moved = true;
      while (moved) {
        moved = false;
        for (const t of timers) {
          if (!t.cancelled && !t.fired && t.at <= clock) {
            t.fired = true;
            moved = true;
            t.fn();
          }
        }
      }
    },
    tick() {
      clock += 1;
    },
  };
}

describe("W-RECOVERY — renderer crash self-heal", () => {
  it("G1: a crashed renderer is reloaded (not just logged)", () => {
    const h = harness();
    const res = h.rec.handleGone({ reason: "crashed", exitCode: -1 });
    expect(res.action).toBe("reload");
    expect(h.events).toEqual([]); // deferred, not synchronous
    h.advance(1000);
    expect(h.events).toEqual(["reload", "afterReload:crashed"]);
    expect(h.rec.stats().reloads).toBe(1);
  });

  it("G2: a clean-exit is never fought", () => {
    const h = harness();
    expect(h.rec.handleGone({ reason: "clean-exit", exitCode: 0 }).action).toBe("none");
    h.advance(1000);
    expect(h.events).toEqual([]);
  });

  it("G3: no reload when the window is already gone", () => {
    const h = harness({ isAlive: () => false });
    expect(h.rec.handleGone({ reason: "crashed", exitCode: -1 }).action).toBe("none");
    h.advance(1000);
    expect(h.events).toEqual([]);
  });

  it("G4: crash-loop budget — 3 reloads allowed, the 4th gives up loudly", () => {
    const h = harness();
    for (let i = 0; i < 3; i++) {
      expect(h.rec.handleGone({ reason: "crashed", exitCode: -1 }).action).toBe("reload");
      h.advance(1000);
    }
    expect(h.rec.stats().reloads).toBe(3);
    const res = h.rec.handleGone({ reason: "crashed", exitCode: -1 });
    expect(res.action).toBe("give-up");
    expect(h.events.filter((e) => e.startsWith("giveUp:"))).toHaveLength(1);
    // …and it stays given-up instead of thrashing
    expect(h.rec.handleGone({ reason: "crashed", exitCode: -1 }).action).toBe("gave-up-earlier");
  });

  it("G5: the budget window expires — crashes 6 minutes apart never exhaust it", () => {
    const h = harness();
    for (let i = 0; i < 5; i++) {
      expect(h.rec.handleGone({ reason: "crashed", exitCode: -1 }).action).toBe("reload");
      h.advance(6 * 60 * 1000);
    }
    expect(h.rec.stats().reloads).toBe(5);
    expect(h.events.filter((e) => e.startsWith("giveUp:"))).toHaveLength(0);
  });

  it("G6: unresponsive window gets a grace window, then reloads", () => {
    const h = harness();
    expect(h.rec.handleUnresponsive().action).toBe("armed");
    h.advance(5 * 1000);
    expect(h.events).toEqual([]); // still inside grace
    h.advance(20 * 1000);
    h.advance(500); // grace expired → reload timer (250ms) fires
    expect(h.events).toContain("reload");
    expect(h.events).toContain("afterReload:unresponsive");
  });

  it("G7: a responsive event inside the grace window cancels the reload", () => {
    const h = harness();
    h.rec.handleUnresponsive();
    h.advance(2000);
    expect(h.rec.handleResponsive().action).toBe("cancelled");
    h.advance(60 * 1000);
    expect(h.events).toEqual([]);
  });

  it("G8: a crash cancels a pending unresponsive reload (no double reload)", () => {
    const h = harness();
    h.rec.handleUnresponsive();
    h.rec.handleGone({ reason: "crashed", exitCode: -1 });
    h.advance(60 * 1000);
    expect(h.events.filter((e) => e === "reload")).toHaveLength(1);
  });

  it("G9: a throwing reload is escalated, not swallowed", () => {
    const h = harness({
      reload: () => {
        throw new Error("webContents destroyed");
      },
    });
    h.rec.handleGone({ reason: "crashed", exitCode: -1 });
    h.advance(1000);
    expect(h.events.some((e) => e.startsWith("giveUp:") && e.includes("webContents destroyed"))).toBe(true);
  });
});

describe("W-RECOVERY — wiring in window-init.js", () => {
  const src = readSrc("window-init.js");

  it("W1: instantiates the recovery engine and keeps a handle", () => {
    expect(src).toMatch(/require\("\.\/runtime\/renderer-recovery"\)/);
    expect(src).toMatch(/const rendererRecovery = createRendererRecovery\(/);
  });

  it("W2: the render-process-gone handler calls the engine (logging alone is the bug)", () => {
    const handler = src.slice(src.indexOf('"render-process-gone"'));
    const body = handler.slice(0, handler.indexOf("});") + 3);
    expect(body).toContain("rendererRecovery.handleGone(details)");
  });

  it("W3: unresponsive arms recovery and responsive cancels it", () => {
    const un = src.slice(src.indexOf('"unresponsive"'));
    expect(un.slice(0, 400)).toContain("rendererRecovery.handleUnresponsive()");
    const on = src.slice(src.indexOf('"responsive"'));
    expect(on.slice(0, 400)).toContain("rendererRecovery.handleResponsive()");
  });

  it("W4: recovery reloads through the live window and never invents a second one", () => {
    const idx = src.indexOf("createRendererRecovery(");
    const body = src.slice(idx, idx + 1600);
    expect(body).toContain("ctx.mainWindow.webContents.reload()");
    expect(body).not.toContain("new ctx.BrowserWindow");
  });

  it("W5: the user is told what happened after a recovery", () => {
    const idx = src.indexOf("createRendererRecovery(");
    const body = src.slice(idx, idx + 1600);
    expect(body).toContain('"system-notice"');
  });
});
