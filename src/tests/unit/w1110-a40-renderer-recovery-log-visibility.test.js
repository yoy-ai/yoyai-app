/**
 * [W1110-A40] renderer-recovery: the diagnostic seam must not eat its own evidence.
 *
 * Live defect found on main @ 6632d94b4: `createRendererRecovery` defaulted its
 * `log` seam to `() => {}` and the only production caller
 * (src/window-init.js:524) never passes `log` — so EVERY diagnostic inside the
 * module that exists precisely to stop the window dying silently was itself
 * destroyed silently. census `audit-silent-catch` scored 4 error-path sites
 * SILENT for this reason (L56 / L60 / L75 / L124 pre-fix).
 *
 * These pins are on the two guarantees that actually matter:
 *   1. an un-injected caller still gets a console trail (no NO-OP default);
 *   2. an injected no-op log cannot swallow an ERROR path — the failure of a
 *      reload, of a give-up hook, or of a clearTimeout must always reach the
 *      console, because each of those leaves the user with a frozen desktop.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
const { createRendererRecovery } = require("../../runtime/renderer-recovery");

// A timer seam that runs the callback synchronously and hands back a
// clearTimer-able fake handle, so no real timer can leak into the suite.
function syncTimer() {
  return (fn) => {
    fn();
    return { unref() {}, __fake: true };
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("W1110-A40 renderer-recovery log visibility", () => {
  it("A40-1: reload throwing reaches the console even with NO log injected (the production wiring)", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const rec = createRendererRecovery({
      isAlive: () => true,
      reload: () => {
        throw new Error("webContents.reload exploded");
      },
      setTimeout: syncTimer(),
      clearTimeout: () => {},
      // NOTE: no `log` — exactly what window-init.js does.
    });

    rec.handleGone({ reason: "crashed" });

    const out = [...errorSpy.mock.calls, ...warnSpy.mock.calls].flat().join(" | ");
    expect(out).toContain("reload failed");
    expect(out).toContain("webContents.reload exploded");
  });

  it("A40-2: an injected NO-OP log cannot swallow the reload failure (fail-loud path stays loud)", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const seam = vi.fn(); // observes the seam, discards everything — the old default

    const rec = createRendererRecovery({
      isAlive: () => true,
      reload: () => {
        throw new Error("reload died");
      },
      log: seam,
      setTimeout: syncTimer(),
      clearTimeout: () => {},
    });

    rec.handleGone({ reason: "crashed" });

    // Both channels must carry it: console unconditionally, seam for tests.
    expect(errorSpy.mock.calls.flat().join(" | ")).toContain("reload died");
    expect(seam.mock.calls.flat().join(" | ")).toContain("reload died");
  });

  it("A40-3: afterReload hook failure is visible instead of vanishing into the no-op default", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const rec = createRendererRecovery({
      isAlive: () => true,
      reload: () => {},
      afterReload: () => {
        throw new Error("hook blew up");
      },
      setTimeout: syncTimer(),
      clearTimeout: () => {},
    });

    rec.handleGone({ reason: "crashed" });

    const out = warnSpy.mock.calls.flat().join(" | ");
    expect(out).toContain("afterReload hook failed");
    expect(out).toContain("hook blew up");
  });

  it("A40-4: a throwing onGiveUp hook still reports 'unrecoverable' — the gaveUp state survives", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const rec = createRendererRecovery({
      isAlive: () => true,
      reload: () => {},
      maxReloads: 0, // first crash exhausts the budget -> _giveUp
      onGiveUp: () => {
        throw new Error("nerveBus down");
      },
      setTimeout: syncTimer(),
      clearTimeout: () => {},
    });

    const res = rec.handleGone({ reason: "crashed" });

    expect(res.action).toBe("give-up");
    expect(rec.stats().gaveUp).toBe(true);
    const out = errorSpy.mock.calls.flat().join(" | ");
    expect(out).toContain("onGiveUp hook failed");
    expect(out).toContain("nerveBus down");
  });

  it("A40-5: clearTimeout throwing is loud — a stale watchdog can reload a HEALTHY window", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const rec = createRendererRecovery({
      isAlive: () => true,
      reload: () => {},
      // armed watchdog; never fired because we cancel it
      setTimeout: () => ({ unref() {}, __fake: true }),
      clearTimeout: () => {
        throw new Error("timer table corrupted");
      },
    });

    rec.handleUnresponsive(); // arms pendingUnresponsive
    const res = rec.handleResponsive(); // -> _cancelUnresponsive -> clearTimer throws

    expect(res.action).toBe("cancelled");
    const out = warnSpy.mock.calls.flat().join(" | ");
    expect(out).toContain("clearTimeout failed");
    expect(out).toContain("timer table corrupted");
    expect(out).toContain("watchdog may still fire");
  });
});
