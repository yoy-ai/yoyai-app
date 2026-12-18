/**
 * W106 — "it always screenshots the top-left corner" — coordinate truth
 * and the two-stage sweep.
 *
 * THREE defects, all observable in the real gravestone-plaque runs:
 *
 * 1. SCALE. Model coordinates are LOGICAL points; the captured bitmap is
 *    PHYSICAL pixels (this Mac: 1710x1107 logical vs 3420x2214 pixels = 2x).
 *    The crop maths asked ONLY `electron.screen` for the logical size and
 *    silently assumed 1:1 when that module was unavailable (SDK / eval / QA
 *    process). Every crop then landed at HALF the intended offset — i.e.
 *    always the upper-left of whatever the user cared about.
 *
 * 2. AIMING. The SDK tool registry declared one parameter (`reason`) and then
 *    executed with a hardcoded empty object: `execTool("take_screenshot", {})`.
 *    On that path the model could not pass a region at all, so "sweep in"
 *    returned the same unreadable full-screen frame forever.
 *
 * 3. WHERE. `VisionClient.locateWithZoom()` (coarse labelled grid -> crop +
 *    upscale -> fine labelled grid -> mapped back to original space) existed
 *    but had ZERO call sites, so `perceive({description})` still guessed a
 *    coordinate on a dense screenshot instead of zooming onto the target.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
const fs = require("fs");
const os = require("os");
const path = require("path");

const sharp = require("sharp");
const { applyScreenshotDevMixin } = require("../../tool-handlers/screenshot-dev-tools.js");
const { PerceptionRouter } = require("../../tools/perception-router.js");
const sdkDefs = require("../../runtime/sdk/tool-defs-core.js");

// A synthetic Retina display: 3420x2214 physical == 1710x1107 logical (2x).
const PHYS_W = 3420;
const PHYS_H = 2214;
const LOG_W = 1710;
const LOG_H = 1107;

let tmpRoot;
let retinaPng;

function buildHost(dataDir) {
  class Host {}
  applyScreenshotDevMixin(Host);
  const h = new Host();
  h.dataDir = dataDir;
  h.approvalCallback = null;
  h._notifyFileSaved = async () => {};
  return h;
}

/** Colour of one pixel, as [r,g,b]. */
async function pixelAt(file, x, y) {
  const { data } = await sharp(file)
    .extract({ left: x, top: y, width: 1, height: 1 })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return [data[0], data[1], data[2]];
}

beforeAll(async () => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "w106-scale-"));

  // Four distinct quadrants so a crop in the WRONG place is unmistakable.
  const q = PHYS_W / 2;
  const v = PHYS_H / 2;
  const mk = (w, h, c) =>
    sharp({ create: { width: w, height: h, channels: 3, background: c } })
      .png()
      .toBuffer();
  const tl = await mk(q, v, { r: 220, g: 30, b: 30 }); // red
  const tr = await mk(PHYS_W - q, v, { r: 30, g: 200, b: 60 }); // green
  const bl = await mk(q, PHYS_H - v, { r: 30, g: 70, b: 220 }); // blue
  const br = await mk(PHYS_W - q, PHYS_H - v, { r: 240, g: 200, b: 40 }); // yellow

  retinaPng = await sharp({
    create: { width: PHYS_W, height: PHYS_H, channels: 3, background: { r: 0, g: 0, b: 0 } },
  })
    .composite([
      { input: tl, top: 0, left: 0 },
      { input: tr, top: 0, left: q },
      { input: bl, top: v, left: 0 },
      { input: br, top: v, left: q },
    ])
    .png()
    .toBuffer();
});

afterAll(() => {
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch (_e) {
    /* best effort */
  }
});

describe("W106 — logical→physical coordinate truth", () => {
  it("crops the region the model ASKED FOR on a 2x Retina screen (not the top-left)", async () => {
    const host = buildHost(tmpRoot);
    host._captureFullNative = async (dest) => {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, retinaPng);
      return { success: true, path: dest };
    };
    // The display probe reports LOGICAL points; the bitmap is 2x.
    host._detectLogicalScreen = async () => ({
      width: LOG_W,
      height: LOG_H,
      source: "test-retina",
    });

    // Ask for the BOTTOM-RIGHT quadrant in logical points.
    const out = await host._doTakeScreenshot({
      x: Math.round(LOG_W * 0.75),
      y: Math.round(LOG_H * 0.75),
      width: 200,
      height: 150,
    });

    expect(out.success).toBe(true);
    expect(out.coordinateMapping.dprX).toBe(2);
    expect(out.coordinateMapping.source).toContain("test-retina");

    // Bottom-right quadrant is YELLOW. A 1:1 (broken) crop would land on the
    // LEFT half of the screen and come back RED — the exact reported symptom.
    const [r, g, b] = await pixelAt(out.path, 5, 5);
    expect(r).toBeGreaterThan(200);
    expect(g).toBeGreaterThan(180);
    expect(b).toBeLessThan(90);
  });

  it("never uses a fractional scale when the probe disagrees with the bitmap", async () => {
    const host = buildHost(tmpRoot);
    host._captureFullNative = async (dest) => {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, retinaPng);
      return { success: true, path: dest };
    };
    // Probe says a NON-retina screen while the bitmap is 3420 wide →
    // ratio 3420/2560 = 1.34, which is not a real backing scale.
    host._detectLogicalScreen = async () => ({
      width: 2560,
      height: 1440,
      source: "test-mismatch",
    });

    const out = await host._doTakeScreenshot({ x: 10, y: 10, width: 100, height: 80 });
    expect(out.success).toBe(true);
    // Must fall back to 1:1 rather than multiplying crops by 1.34.
    expect([1, 2]).toContain(out.coordinateMapping.dprX);
    expect(out.coordinateMapping.source).toContain("snapped");
  });

  it("honours an explicit dpr override", async () => {
    const host = buildHost(tmpRoot);
    host._captureFullNative = async (dest) => {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, retinaPng);
      return { success: true, path: dest };
    };
    host._detectLogicalScreen = async () => ({ width: LOG_W, height: LOG_H, source: "x" });

    const out = await host._doTakeScreenshot({ x: 10, y: 10, width: 100, height: 80, dpr: 1 });
    expect(out.success).toBe(true);
    expect(out.coordinateMapping.dprX).toBe(1);
    expect(out.coordinateMapping.source).toBe("caller");
  });
});

describe("W106 — SDK registry can finally aim the camera", () => {
  const def = sdkDefs.takeScreenshot;

  it("exposes every region/zoom/aim parameter", () => {
    // AI SDK wraps the raw JSON schema: { _type, jsonSchema, validate }.
    const schema = def.inputSchema.jsonSchema || def.inputSchema;
    const props = Object.keys(schema.properties || {});
    for (const k of ["x", "y", "width", "height", "scale", "grid", "app", "dpr"]) {
      expect(props).toContain(k);
    }
  });

  it("forwards caller args instead of a hardcoded empty object", () => {
    // The old definition was `async () => execTool(...)` — arity 0, so every
    // call was a full-screen shot no matter what the model passed.
    expect(def.execute.length).toBe(1);
  });

  it("teaches the sweep loop so the model can LEARN a coordinate", () => {
    expect(def.description).toMatch(/grid/i);
    expect(def.description).toMatch(/scale/i);
    expect(def.description).toMatch(/sweep|crop|rectangle/i);
  });
});

describe("W106 — perceive() zooms onto the target instead of guessing", () => {
  it("uses the two-stage locate and returns suggestedCapture", async () => {
    const calls = { zoom: 0, single: 0 };
    const visionClient = {
      locateWithZoom: async () => {
        calls.zoom += 1;
        return {
          found: true,
          zoomed: true,
          element: { label: "plaque", x: 400, y: 300, width: 200, height: 60 },
          confidence: 0.9,
          stages: [{ stage: "coarse" }, { stage: "fine" }],
          suggestedCapture: { x: 300, y: 270, width: 400, height: 120 },
        };
      },
      findElement: async () => {
        calls.single += 1;
        return { found: true, element: { x: 1, y: 1 }, confidence: 0.1 };
      },
    };

    const router = new PerceptionRouter({
      a11yBridge: null,
      visionClient,
      takeScreenshot: async () => Buffer.from(retinaPng),
      logger: { warn() {}, debug() {} },
      cacheTTL: 0,
    });

    const res = await router.perceive({ description: "the gravestone plaque" });

    expect(res.success).toBe(true);
    expect(res.source).toBe("vision");
    expect(calls.zoom).toBe(1);
    expect(calls.single).toBe(0);
    expect(res.zoomed).toBe(true);
    expect(res.suggestedCapture).toEqual({ x: 300, y: 270, width: 400, height: 120 });
    expect(res.message).toMatch(/take_screenshot/);
  });
});
