/**
 * p3-161-capture-tier-budgets.test.js — [P3-161 2026-11-01]
 *
 * WHY THIS TEST EXISTS
 *
 * P3-140 added the native `screencapture` tier because Electron's
 * desktopCapturer was measured dead on this host while the OS could still
 * capture a full 3420x2214 PNG. That tier was correct — and it never ran in
 * practice.
 *
 * Fleet evidence, 2026-11-01 (all on this Mac):
 *
 *   05:20:43Z brian  take_screenshot {app:"Google Chrome"}       → HUNG 10s
 *   05:25:23Z brian  take_screenshot {app:"Google Chrome"}       → HUNG 10s
 *   05:25:59Z brian  take_screenshot {app:"Google Chrome"}       → HUNG 10s
 *   05:29:51Z brian  take_screenshot {app:"Google Chrome"}       → HUNG 10s
 *   05:37:00Z brian  take_screenshot {x:560,y:350,w:800,h:400}   → HUNG 10s
 *   12:27:17Z david  take_screenshot {x:500,y:120,w:760,h:880}   → HUNG 10s
 *
 * Every one of those carries a region or an `app`, so every one of them went
 * through _captureFullNative — the function whose tier 3 is the native capture
 * that works. The tiers were awaited with NO deadline of their own, so one
 * wedged tier (nut.js capture, or desktopCapturer.getSources — the documented
 * Electron hang) consumed the tool's whole 10s guard and the command was killed
 * before tier 3 was ever called. The agent was then told "the display is
 * asleep, run caffeinate and retry ONCE", a cause nothing had measured, and
 * Brian retried three times in 17 minutes and stayed blind.
 *
 * A per-tier budget is what turns "fall through to the next tier" from a
 * comment into behaviour; the tier trail is what turns a hang into a diagnosis.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const fs = require("fs");
const os = require("os");
const path = require("path");

const { applyScreenshotDevMixin } = require("../../tool-handlers/screenshot-dev-tools.js");

// [C521] capture-engine family (incl. CAPTURE_TIER_MS) moved verbatim to
// screenshot-capture-engine.js; budget ratchet reads the COMBINED source.
const SOURCE = path.join(__dirname, "../../tool-handlers/screenshot-dev-tools.js");
const SOURCE_ENGINE = path.join(__dirname, "../../tool-handlers/screenshot-capture-engine.js");
const FAST = { nut: 40, electron: 40, native: 400 };

function mkHost(overrides = {}) {
  class Host {}
  applyScreenshotDevMixin(Host);
  const h = new Host();
  h.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "p3-161-"));
  h.__nut = { load: () => false };
  h._captureTierMs = () => FAST;
  h._nativeTierAllowed = () => true;
  h._notifyFileSaved = async () => {};
  h._detectLogicalScreen = async () => ({ width: 1440, height: 900, source: "stub" });
  h._resolveWindowRect = async () => null;
  Object.assign(h, overrides);
  return h;
}

// Two tests below pin a HUNG nut tier, so they need the tier to run at all. The
// nut tier is skipped on Linux without a display (it segfaults there — see
// a6-nut-capture-sites-headless-guard.test.js), and that is exactly what an
// ubuntu CI runner is. Say there is a display so the hang is reached everywhere.
const withDisplay = () => vi.stubEnv("DISPLAY", ":0");
afterEach(() => {
  vi.unstubAllEnvs();
});

const hang = () => new Promise(() => {});
const hungTier = (h, label) => {
  const orig = h._runCaptureTier;
  h._runCaptureTier = (l, ms, fn) => (l === label ? orig.call(h, l, 30, hang) : orig.call(h, l, ms, fn));
  return h;
};

describe("P3-161: capture tiers each get their own deadline", () => {
  it("a hung nut tier no longer eats the budget — the native tier still captures", async () => {
    withDisplay();
    let nativeCalled = 0;
    const h = mkHost({
      __nut: { load: () => true, screen: { config: {}, capture: hang } },
      _nativeScreenCapture: async (dest) => {
        nativeCalled += 1;
        return { success: true, path: dest, via: "screencapture", bytes: 4096 };
      },
    });
    const t0 = Date.now();
    const r = await h._captureFullNative(path.join(h.dataDir, "x.png"));
    const ms = Date.now() - t0;

    expect(r.success).toBe(true);
    expect(r.via).toBe("screencapture");
    expect(nativeCalled).toBe(1);
    // Bounded by the tier budgets, nowhere near the 10s guard.
    expect(ms).toBeLessThan(FAST.nut + FAST.electron + 500);
    const tiers = h._lastCaptureTiers.map((t) => t.tier);
    expect(tiers).toEqual(["nut", "desktopCapturer"]);
    expect(h._lastCaptureTiers[0].timedOut).toBe(true);
  });

  it("a hung desktopCapturer tier falls through to the native tier too", async () => {
    const h = hungTier(
      mkHost({
        _nativeScreenCapture: async (dest) => ({ success: true, path: dest, via: "screencapture" }),
      }),
      "desktopCapturer",
    );
    const r = await h._captureFullNative(path.join(h.dataDir, "y.png"));
    expect(r.success).toBe(true);
    expect(r.via).toBe("screencapture");
    const elec = h._lastCaptureTiers.find((t) => t.tier === "desktopCapturer");
    expect(elec.timedOut).toBe(true);
  });

  it("the native tier is handed its own budget, not the 8s default", async () => {
    let seen = null;
    const h = mkHost({
      _nativeScreenCapture: async (dest, ms) => {
        seen = ms;
        return { success: false, error: "`screencapture -x` exited 0 but left no usable frame" };
      },
    });
    const r = await h._captureFullNative(path.join(h.dataDir, "z.png"));
    expect(r.success).toBe(false);
    expect(seen).toBe(FAST.native);
  });

  it("when every tier fails the error carries the per-tier trail", async () => {
    withDisplay();
    const h = mkHost({
      __nut: { load: () => true, screen: { config: {}, capture: hang } },
      _nativeScreenCapture: async () => ({
        success: false,
        error: "`screencapture -x` exited 1 and produced no frame",
      }),
    });
    // Electron in vitest cannot be required, so pin the real-world shape
    // explicitly: the tier ran and returned an empty source list.
    const orig = h._runCaptureTier;
    h._runCaptureTier = (label, ms, fn) =>
      label === "desktopCapturer"
        ? orig.call(h, label, ms, async () => ({
            success: false,
            detail: "returned no screen sources",
          }))
        : orig.call(h, label, ms, fn);

    const r = await h._captureFullNative(path.join(h.dataDir, "w.png"));
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/tiers — /);
    expect(r.error).toMatch(/nut: no frame within \d+ms \(hung\)/);
    expect(r.error).toMatch(/desktopCapturer: returned no screen sources/);
    expect(r.error).toMatch(/screencapture: .*no frame/);
  });
});

describe("P3-161: the hang message stops asserting an unmeasured cause", () => {
  it("says do-not-retry and reports the tier trail instead of 'display is asleep'", async () => {
    const h = mkHost({
      _doTakeScreenshot: async () => {
        throw new Error("Screenshot unavailable in the current context.");
      },
      _lastCaptureTiers: [{ tier: "nut", budgetMs: 2500, timedOut: true }],
    });
    const msg = String((await h._takeScreenshot({})).error);

    expect(msg).toMatch(/HUNG for 10s/);
    expect(msg).toMatch(/Tiers attempted: nut: no frame within 2500ms \(hung\)/);
    expect(msg).toMatch(/do NOT retry/i);
    // The old, wrong advice: an unmeasured diagnosis plus a blind retry.
    expect(msg).not.toMatch(/caffeinate/);
    expect(msg).not.toMatch(/retry ONCE/i);
    // Still names what only the user can fix.
    expect(msg).toMatch(/Screen Recording/);
  });

  it("keeps the contract when no trail was recorded", async () => {
    const h = mkHost({
      _doTakeScreenshot: async () => {
        throw new Error("Screenshot unavailable in the current context.");
      },
    });
    h._lastCaptureTiers = undefined;
    const msg = String((await h._takeScreenshot({})).error);
    expect(msg).toMatch(/HUNG for 10s/);
    expect(msg).not.toMatch(/Tiers attempted/);
    expect(msg).toMatch(/Screen Recording/);
  });
});

describe("P3-161: budgets stay inside the tool's own guard", () => {
  it("nut + electron + native sum to less than the 10s hang guard", () => {
    const src = fs.readFileSync(SOURCE, "utf8") + "\n" + fs.readFileSync(SOURCE_ENGINE, "utf8");
    const m = src.match(/const CAPTURE_TIER_MS = \{ nut: (\d+), electron: (\d+), native: (\d+) \}/);
    expect(m).toBeTruthy();
    const sum = Number(m[1]) + Number(m[2]) + Number(m[3]);
    expect(sum).toBeLessThan(10000);
  });
});
