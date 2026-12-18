/**
 * W96 — take_screenshot REGION / ZOOM / GRID capture.
 *
 * FAIL-FIRST PROOF (regression for the defect fixed 2026-10-18):
 * `_takeScreenshot()` used to take ZERO parameters. The model could only ever
 * receive a whole-screen image — and on the Electron path that image was
 * downscaled to 1920x1080 up front. Consequence observed in real GAIA/WebArena
 * runs: the agent tried to read a small sign / a gravestone plaque / one label
 * in a photo, asked for a "zoom", and got THE SAME full-screen downscale back
 * every single time. Small text was a few pixels tall, so it was never legible;
 * the agent looped, re-requesting the same useless frame. It also had no way to
 * learn WHERE a target sits, so every "zoom in" was a blind re-capture.
 *
 * The fix adds the missing primitives on the same tool:
 *   x / y / width / height → LOGICAL screen coords (identical space to
 *                            perceive / a11y_find / mouse_click)
 *   scale                  → 1-6x upscale so tiny text becomes readable
 *   grid                   → labelled coordinate overlay, so positions can be
 *                            READ OFF the image instead of guessed
 *   app                    → capture just that window's bounds
 * and — critically — capture now happens at NATIVE resolution FIRST and is
 * cropped afterwards, so detail is never destroyed before the crop.
 *
 * These tests stub the capture step (a headless test runner has no
 * desktopCapturer) and assert the deterministic part: the crop maths, the
 * upscale, the grid, the clamping and the temp-file hygiene. If the "always
 * top-left" class of bug ever returns, the distinct-regions test below fails.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
const fs = require("fs");
const os = require("os");
const path = require("path");

const sharp = require("sharp");
const { applyScreenshotDevMixin } = require("../../tool-handlers/screenshot-dev-tools.js");

// Synthetic "screen": 2560x1440 native (retina-class), four distinct colour
// quadrants so that different crops MUST produce different pixels.
const SCREEN_W = 2560;
const SCREEN_H = 1440;

let tmpRoot;
let host;
let screenPng;

// The synthetic screen below is a 1:1 bitmap (physical === logical). Every REGION
// call goes through shot() to pin dpr:1, because _detectLogicalScreen() cannot
// probe a real display on a headless runner — the code then falls back to the
// retina-inference heuristic (imgW >= 2400 → 2x) and every crop came out exactly
// 2x too large on Ubuntu while passing on a Mac that has a real display. dpr is a
// documented caller override ("dpr" is in _regionKeys) and the synthetic screen is
// the ground truth here, so pinning it is the honest fix, not a workaround.
let shot;

function buildHost(dataDir) {
  class Host {}
  applyScreenshotDevMixin(Host);
  const h = new Host();
  h.dataDir = dataDir;
  h.approvalCallback = null; // auto-approve, no banner in tests
  h._notifyFileSaved = async () => {};
  return h;
}

const screenshotDir = () => {
  // Mirrors _getPath("projects", dataDir) + "/screenshots" for a bare dataDir.
  const projects = path.join(tmpRoot, "projects");
  return path.join(projects, "screenshots");
};

function listShots() {
  const dir = screenshotDir();
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
}

beforeAll(async () => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "w96-region-"));

  // Compose the synthetic screen once, in memory.
  const q = Math.floor(SCREEN_W / 2);
  const v = Math.floor(SCREEN_H / 2);
  const red = await sharp({
    create: { width: q, height: v, channels: 3, background: { r: 220, g: 40, b: 40 } },
  })
    .png()
    .toBuffer();
  const green = await sharp({
    create: { width: SCREEN_W - q, height: v, channels: 3, background: { r: 40, g: 200, b: 60 } },
  })
    .png()
    .toBuffer();
  const blue = await sharp({
    create: { width: q, height: SCREEN_H - v, channels: 3, background: { r: 40, g: 70, b: 220 } },
  })
    .png()
    .toBuffer();
  const yellow = await sharp({
    create: {
      width: SCREEN_W - q,
      height: SCREEN_H - v,
      channels: 3,
      background: { r: 240, g: 200, b: 40 },
    },
  })
    .png()
    .toBuffer();

  screenPng = await sharp({
    create: {
      width: SCREEN_W,
      height: SCREEN_H,
      channels: 3,
      background: { r: 0, g: 0, b: 0 },
    },
  })
    .composite([
      { input: red, top: 0, left: 0 },
      { input: green, top: 0, left: q },
      { input: blue, top: v, left: 0 },
      { input: yellow, top: v, left: q },
    ])
    .png()
    .toBuffer();

  host = buildHost(tmpRoot);
  shot = (args) => host._doTakeScreenshot({ dpr: 1, ...args });
  // Stub the native capture: writes the synthetic "screen" to the requested path.
  host._captureFullNative = async (destPath) => {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.writeFileSync(destPath, screenPng);
    return { success: true, path: destPath, native: `${SCREEN_W}x${SCREEN_H}` };
  };
  // Determinism: the synthetic screen is 1:1 with logical space. Without this
  // stub a headless Linux runner (no Electron `screen`, no system_profiler)
  // falls into the "inferred-2x" Retina branch and doubles every crop — the
  // suite then fails on CI while passing on a real macOS desktop.
  host._detectLogicalScreen = async () => ({
    width: SCREEN_W,
    height: SCREEN_H,
    scaleFactor: 1,
    source: "stub-1to1",
  });
});

afterAll(() => {
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch (_e) {
    /* best effort */
  }
});

describe("W96 region capture — crop + zoom + grid", () => {
  it("no-arg path stays on the legacy full-screen branch (not the region branch)", async () => {
    // A headless runner has no desktopCapturer, so the legacy branch cannot
    // succeed here — what matters is that it FAILS HONESTLY (never throws) and
    // never silently pretends a region was captured.
    const out = await host._doTakeScreenshot({});
    expect(out).toBeDefined();
    expect(typeof out.success).toBe("boolean");
    if (!out.success) {
      expect(typeof out.error).toBe("string");
      expect(out.region).toBeUndefined();
    }
  });

  it("crops to the exact requested rectangle at native resolution", async () => {
    const out = await shot({ x: 100, y: 100, width: 300, height: 200 });
    expect(out.success).toBe(true);
    expect(fs.existsSync(out.path)).toBe(true);

    const meta = await sharp(out.path).metadata();
    // ±1px tolerance for odd/even rounding at region edges.
    expect(Math.abs(meta.width - 300)).toBeLessThanOrEqual(1);
    expect(Math.abs(meta.height - 200)).toBeLessThanOrEqual(1);
  });

  it("upscales the crop by `scale` so tiny text becomes legible", async () => {
    const out = await shot({
      x: 100,
      y: 100,
      width: 300,
      height: 200,
      scale: 3,
    });
    expect(out.success).toBe(true);

    const meta = await sharp(out.path).metadata();
    expect(Math.abs(meta.width - 900)).toBeLessThanOrEqual(3);
    expect(Math.abs(meta.height - 600)).toBeLessThanOrEqual(3);
  });

  it("clamps scale to the documented 1-6 range instead of exploding memory", async () => {
    const out = await shot({
      x: 0,
      y: 0,
      width: 200,
      height: 100,
      scale: 99,
    });
    expect(out.success).toBe(true);

    const meta = await sharp(out.path).metadata();
    // Must be capped at 6x, never 99x.
    expect(meta.width).toBeLessThanOrEqual(200 * 6 + 3);
  });

  it("draws the coordinate grid when grid:true and keeps the crop size", async () => {
    const plain = await shot({ x: 100, y: 100, width: 300, height: 200 });
    const grid = await shot({
      x: 100,
      y: 100,
      width: 300,
      height: 200,
      grid: true,
    });
    expect(plain.success).toBe(true);
    expect(grid.success).toBe(true);

    const gridMeta = await sharp(grid.path).metadata();
    expect(Math.abs(gridMeta.width - 300)).toBeLessThanOrEqual(1);
    expect(Math.abs(gridMeta.height - 200)).toBeLessThanOrEqual(1);

    // Grid must actually change pixels — otherwise it is a no-op lie.
    const a = fs.readFileSync(plain.path);
    const b = fs.readFileSync(grid.path);
    expect(Buffer.compare(a, b)).not.toBe(0);
  });

  it("REGRESSION: different coordinates produce different pixels (never stuck top-left)", async () => {
    const topLeft = await shot({ x: 0, y: 0, width: 200, height: 150 });
    const bottomRight = await shot({
      x: 1300,
      y: 800,
      width: 200,
      height: 150,
    });
    expect(topLeft.success).toBe(true);
    expect(bottomRight.success).toBe(true);

    // The old defect: every "zoom" returned the same full-screen downscale.
    // If these buffers ever match, the region args are being ignored.
    const a = fs.readFileSync(topLeft.path);
    const b = fs.readFileSync(bottomRight.path);
    expect(Buffer.compare(a, b)).not.toBe(0);

    // And the pixels must be the colours of those quadrants (red vs yellow),
    // proving the crop origin is honoured, not just the width/height.
    const px = async (p) => {
      const { data, info } = await sharp(p).resize(1, 1, { fit: "fill" }).raw().toBuffer({ resolveWithObject: true });
      return { r: data[0], g: data[1], b: data[2], channels: info.channels };
    };
    const tl = await px(topLeft.path); // quadrant 1 = red-dominant
    const br = await px(bottomRight.path); // quadrant 4 = yellow-dominant
    expect(tl.r).toBeGreaterThan(tl.b); // red > blue
    expect(br.g + br.r).toBeGreaterThan(br.b); // warm, not blue
  });

  it("clamps an out-of-bounds region instead of crashing", async () => {
    const out = await shot({
      x: SCREEN_W + 5000,
      y: SCREEN_H + 5000,
      width: 300,
      height: 300,
    });
    // Contract: never throw. Either a graceful failure or a clamped crop.
    expect(out).toBeDefined();
    if (out.success) {
      const meta = await sharp(out.path).metadata();
      expect(meta.width).toBeGreaterThan(0);
      expect(meta.height).toBeGreaterThan(0);
    } else {
      expect(typeof out.error).toBe("string");
    }
  });

  it("leaves no temp .full_* artefacts behind", async () => {
    const leftovers = listShots().filter((f) => f.startsWith(".full_"));
    expect(leftovers).toEqual([]);
  });

  it("rejects a region wider than the screen without producing a hollow image", async () => {
    const out = await shot({
      x: 0,
      y: 0,
      width: SCREEN_W * 3,
      height: SCREEN_H * 3,
    });
    expect(out).toBeDefined();
    if (out.success) {
      const meta = await sharp(out.path).metadata();
      expect(meta.width).toBeLessThanOrEqual(SCREEN_W);
      expect(meta.height).toBeLessThanOrEqual(SCREEN_H);
    }
  });
});
