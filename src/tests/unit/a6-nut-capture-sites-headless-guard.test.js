/**
 * Regression test — the three remaining nut.js screen-capture call sites never
 * capture without a display.
 *
 * WHY (same fault class as #5092 / ledger row 187, root-caused 2026-12-12 on
 * ci/bisect-shard2): on Linux with no display server (no DISPLAY, no
 * WAYLAND_DISPLAY — a headless CI runner) `nutScreen.capture()` dies with
 * SIGSEGV. A signal is not catchable, so the try/catch around the call does not
 * help and the vitest worker goes down ("Worker exited unexpectedly").
 * #5092 guarded the one call in src/tools/action-verifier.js. A repo-wide
 * census on 2026-12-12 (every `await nutScreen.capture(` under src/, tests
 * excluded) found exactly three more, all in the screenshot engine:
 *
 *   S1  screenshot-entry-band.js      _doTakeScreenshot          tier 1 of the take_screenshot tool
 *   S2  screenshot-capture-engine.js  _captureFullNative         tier 1 of the region / zoom path
 *   S3  screenshot-capture-engine.js  _captureScreenFrameSilent  tier 1 of the watch_screen frame provider
 *
 * In all three, nut.js is the FIRST tier and Electron / the OS `screencapture`
 * binary follow. So the guard is "skip the nut tier and fall through", never
 * "give up": the later tiers are what actually restore the capability (P3-140).
 *
 * The installed nut.js package is NEVER loaded by this file on any platform.
 * `this.__nut` is supplied directly by each test host, and the platform is set
 * through the configurable `process.platform` property. Loading is not the
 * fault; the capture call is. So the guard is pinned as "capture is never
 * called" and, on every headless case, "the later tiers still ran".
 *
 * Contract pinned:
 *   C1-C3    linux, no display: S1 / S2 / S3 skip nut, capture is never called, later tiers run
 *   C4-C7    S1 with a display (DISPLAY, Wayland, macOS, Windows): nut captures first, unchanged
 *   C8-C11   S2 with a display: nut captures first, unchanged
 *   C12-C15  S3 with a display: nut captures first, unchanged
 *   C16      S2 headless: the tier trail says why the nut tier did not run (the trail is the diagnosis)
 *   C17      S3 headless: a frame from a later tier is still returned
 *   C18      census: the four product call sites, and every file that has one carries the guard
 */

import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require2 = createRequire(import.meta.url);
const ROOT = process.cwd();
const { applyScreenshotDevMixin } = require2(path.join(ROOT, "src/tool-handlers/screenshot-dev-tools.js"));

const PLATFORM = Object.getOwnPropertyDescriptor(process, "platform");
const DISPLAY_KEYS = ["DISPLAY", "WAYLAND_DISPLAY"];
const GUARDED_FILES = [
  "src/tool-handlers/screenshot-capture-engine.js",
  "src/tool-handlers/screenshot-entry-band.js",
  "src/tools/action-verifier.js",
];

let tmpRoot;
let nutFrame;
let captureCalls;
let electronCalls;
let nativeCalls;
let restored;

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "nut-headless-"));
  nutFrame = path.join(tmpRoot, "nut-frame.png");
  captureCalls = 0;
  electronCalls = 0;
  nativeCalls = 0;
  restored = [];
});

afterEach(() => {
  for (const fn of restored) fn();
});

// A real-enough Electron stub: desktopCapturer returns no screen sources, like
// the broken capture path P3-140 was written for, and every resolve is counted
// so "the Electron tier ran" is a fact and not an assumption.
function stubElectron() {
  const Module = require2("node:module");
  const orig = Module._load;
  Module._load = function (request, ...rest) {
    if (request === "electron") {
      electronCalls += 1;
      return {
        desktopCapturer: { getSources: async () => [] },
        screen: { getPrimaryDisplay: () => ({ size: { width: 1710, height: 1107 }, scaleFactor: 2 }) },
      };
    }
    return orig.call(this, request, ...rest);
  };
  restored.push(() => {
    Module._load = orig;
  });
}

// Stands in for the loaded nut.js binding. Its capture writes the file it
// returns, exactly like a real capture would.
function nutStub() {
  const screen = {
    config: {},
    capture: async () => {
      captureCalls += 1;
      fs.writeFileSync(nutFrame, "png");
      return nutFrame;
    },
  };
  return { load: () => true, screen };
}

function makeHost(overrides = {}) {
  class Host {}
  applyScreenshotDevMixin(Host);
  const h = new Host();
  h.dataDir = path.join(tmpRoot, "data");
  h.notifications = [];
  h._notifyFileSaved = async (p) => {
    h.notifications.push(p);
  };
  h._nativeTierAllowed = () => true;
  h._nativeScreenCapture = async () => {
    nativeCalls += 1;
    return { success: false, error: "stub-native: no frame" };
  };
  h._describeEmptyScreenSources = async (e) => `no sources: ${e}`;
  Object.assign(h, overrides);
  return h;
}

// Runs `fn` as if the process were `platform` with exactly the display
// variables in `env` (every other one is unset). Restores both, whatever happens.
async function asDisplay(platform, env, fn) {
  const saved = {};
  for (const key of DISPLAY_KEYS) {
    saved[key] = process.env[key];
    if (key in env) process.env[key] = env[key];
    else delete process.env[key];
  }
  Object.defineProperty(process, "platform", { ...PLATFORM, value: platform });
  try {
    return await fn();
  } finally {
    Object.defineProperty(process, "platform", PLATFORM);
    for (const key of DISPLAY_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

const HEADLESS = ["linux", {}];
const WITH_DISPLAY = [
  ["DISPLAY set", "linux", { DISPLAY: ":0" }],
  ["WAYLAND_DISPLAY only (Wayland counts as a display)", "linux", { WAYLAND_DISPLAY: "wayland-0" }],
  ["macOS, no display variables (unchanged)", "darwin", {}],
  ["Windows, no display variables (unchanged)", "win32", {}],
];
const FAST = { nut: 40, electron: 40, native: 400 };

// ── S1: _doTakeScreenshot (the take_screenshot tool) ─────────────────────
describe("S1 _doTakeScreenshot: no display, no nut capture", () => {
  it("C1 linux headless: skips nut, never calls capture, falls through to the later tiers", async () => {
    stubElectron();
    const h = makeHost({ __nut: nutStub() });
    const r = await asDisplay(...HEADLESS, () => h._doTakeScreenshot({}));
    expect(captureCalls).toBe(0);
    expect(electronCalls).toBeGreaterThan(0);
    expect(nativeCalls).toBe(1);
    expect(r.success).toBe(false);
  });

  for (const [label, platform, env] of WITH_DISPLAY) {
    it(`S1 ${label}: nut captures first, unchanged`, async () => {
      const h = makeHost({ __nut: nutStub() });
      const r = await asDisplay(platform, env, () => h._doTakeScreenshot({}));
      expect(captureCalls).toBe(1);
      expect(r.success).toBe(true);
      // The band moves a nut.js file that landed outside worksDir into it.
      expect(path.basename(r.path)).toBe("nut-frame.png");
      expect(fs.existsSync(r.path)).toBe(true);
    });
  }
});

// ── S2: _captureFullNative (the region / zoom path) ──────────────────────
describe("S2 _captureFullNative: no display, no nut capture", () => {
  it("C2 linux headless: skips nut, never calls capture, still runs the later tiers", async () => {
    stubElectron();
    const h = makeHost({ __nut: nutStub(), _captureTierMs: () => FAST });
    const dest = path.join(tmpRoot, "full.png");
    const r = await asDisplay(...HEADLESS, () => h._captureFullNative(dest));
    expect(captureCalls).toBe(0);
    expect(electronCalls).toBeGreaterThan(0);
    expect(nativeCalls).toBe(1);
    expect(r.success).toBe(false);
  });

  it("C16 linux headless: the tier trail records WHY the nut tier did not run", async () => {
    stubElectron();
    const h = makeHost({ __nut: nutStub(), _captureTierMs: () => FAST });
    await asDisplay(...HEADLESS, () => h._captureFullNative(path.join(tmpRoot, "trail.png")));
    const nut = h._lastCaptureTiers.find((t) => t.tier === "nut");
    expect(nut).toBeDefined();
    expect(nut.detail).toBe("no display to capture from");
  });

  for (const [label, platform, env] of WITH_DISPLAY) {
    it(`S2 ${label}: nut captures first, unchanged`, async () => {
      const h = makeHost({ __nut: nutStub(), _captureTierMs: () => FAST });
      const dest = path.join(tmpRoot, "with-display.png");
      const r = await asDisplay(platform, env, () => h._captureFullNative(dest));
      expect(captureCalls).toBe(1);
      expect(r.success).toBe(true);
      expect(r.via).toBe("nut");
      expect(r.path).toBe(dest);
    });
  }
});

// ── S3: _captureScreenFrameSilent (the watch_screen frame provider) ──────
describe("S3 _captureScreenFrameSilent: no display, no nut capture", () => {
  it("C3 linux headless: skips nut, never calls capture, still runs the later tiers", async () => {
    stubElectron();
    const h = makeHost({ __nut: nutStub() });
    const r = await asDisplay(...HEADLESS, () => h._captureScreenFrameSilent(path.join(tmpRoot, "frame.png")));
    expect(captureCalls).toBe(0);
    expect(electronCalls).toBeGreaterThan(0);
    expect(nativeCalls).toBe(1);
    expect(r.success).toBe(false);
  });

  it("C17 linux headless: a frame from a later tier is still returned", async () => {
    stubElectron();
    const frame = path.join(tmpRoot, "native-frame.png");
    const h = makeHost({
      __nut: nutStub(),
      _nativeScreenCapture: async (dest) => {
        nativeCalls += 1;
        fs.writeFileSync(dest, "png");
        return { success: true, path: dest, via: "screencapture" };
      },
    });
    const r = await asDisplay(...HEADLESS, () => h._captureScreenFrameSilent(frame));
    expect(captureCalls).toBe(0);
    expect(nativeCalls).toBe(1);
    expect(r).toEqual({ success: true, path: frame, via: "screencapture" });
  });

  for (const [label, platform, env] of WITH_DISPLAY) {
    it(`S3 ${label}: nut captures first, unchanged`, async () => {
      const h = makeHost({ __nut: nutStub() });
      const dest = path.join(tmpRoot, "silent-with-display.png");
      const r = await asDisplay(platform, env, () => h._captureScreenFrameSilent(dest));
      expect(captureCalls).toBe(1);
      expect(r).toEqual({ success: true, path: dest, via: "nut" });
    });
  }
});

// ── census ───────────────────────────────────────────────────────────────
describe("census: every nutScreen.capture() in product code sits behind the guard", () => {
  it("C18 exactly four call sites, and every file that has one carries the display guard", () => {
    const walk = (dir) =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
        const p = path.join(dir, d.name);
        if (d.isDirectory()) return d.name === "tests" ? [] : walk(p);
        return d.name.endsWith(".js") ? [p] : [];
      });
    const perFile = {};
    for (const file of walk(path.join(ROOT, "src"))) {
      const rel = path.relative(ROOT, file);
      fs.readFileSync(file, "utf8")
        .split("\n")
        .forEach((line) => {
          // A real call, not a comment that mentions it.
          if (/await\s+nutScreen\.capture\(/.test(line) && !/^\s*(\/\/|\*)/.test(line)) {
            perFile[rel] = (perFile[rel] || 0) + 1;
          }
        });
    }
    expect(perFile).toEqual({
      "src/tool-handlers/screenshot-capture-engine.js": 2,
      "src/tool-handlers/screenshot-entry-band.js": 1,
      "src/tools/action-verifier.js": 1,
    });
    for (const rel of GUARDED_FILES) {
      expect(fs.readFileSync(path.join(ROOT, rel), "utf8"), `${rel} has no display guard`).toMatch(
        /hasDisplayToCapture\(/,
      );
    }
  });
});
