/**
 * P3-71 — perceive() must send REAL image bytes to the vision model.
 *
 * FAIL-FIRST PROOF (defect observed fleet-wide, Brian 2026-10-29):
 *   PerceptionRouter's constructor documents `takeScreenshot: () => Promise<Buffer>`,
 *   but tool-executor wires it to `ToolExecutor._takeScreenshot`, which resolves a
 *   RESULT OBJECT: `{success:true, path, message}` / `{success:false, error}`.
 *   The router then did `String(screenshot)` for the locateWithZoom call, so the
 *   provider received the literal string "[object Object]" as base64 and answered
 *
 *       HTTP 400 … "You uploaded an unsupported image"
 *
 *   twice, 8s apart (02:13:51Z / 02:13:59Z). The error named the provider, not the
 *   capture layer, so the agent retried the same perception blind. The object is
 *   also truthy, so `screenshot: !!screenshot` claimed a capture that never
 *   produced a pixel.
 *
 * Fix under test: `_captureToBuffer()` normalises every known capture shape into a
 * Buffer, `_resolveCapture()` adds an image-kind sniff so a non-image is named
 * (with the offending magic bytes) instead of bouncing back as a provider 400, and
 * the vision branch now returns an actionable reason when the capture failed.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { PerceptionRouter } = require("../../tools/perception-router.js");

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(24, 0x42)]);

function tmpPng(bytes = PNG) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p3-70-"));
  const file = path.join(dir, "shot.png");
  fs.writeFileSync(file, bytes);
  return file;
}

/** Vision client stub that records exactly what base64 reached the API. */
function stubVision(overrides = {}) {
  const calls = { zoom: [], find: [], analyze: [] };
  const client = {
    locateWithZoom: async (b64, desc) => {
      calls.zoom.push({ b64, desc });
      return { found: true, element: { x: 1, y: 2 }, elements: [], confidence: 0.9 };
    },
    findElement: async (img, desc) => {
      calls.find.push({ img, desc });
      return { found: true, element: { x: 1, y: 2 }, elements: [] };
    },
    analyzeScreenshot: async (img) => {
      calls.analyze.push({ img });
      return { description: "screen", elements: [] };
    },
    ...overrides,
  };
  return { client, calls };
}

const silent = { warn() {}, debug() {}, log() {}, error() {} };

describe("P3-71 — capture result normalisation", () => {
  it("turns a {success,path} capture object into the file's real bytes", async () => {
    const file = tmpPng();
    const router = new PerceptionRouter({ logger: silent });
    const { buffer, reason } = router._captureToBuffer({ success: true, path: file, message: "ok" });

    expect(reason).toBeNull();
    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.equals(PNG)).toBe(true);
  });

  it("accepts the {filepath} alias used by the region/zoom capture path", () => {
    const file = tmpPng();
    const router = new PerceptionRouter({ logger: silent });
    expect(router._captureToBuffer({ success: true, filepath: file }).buffer.equals(PNG)).toBe(true);
  });

  it("returns the failure reason from a {success:false} capture instead of a truthy object", () => {
    const router = new PerceptionRouter({ logger: silent });
    const out = router._captureToBuffer({ success: false, error: "No screen sources found" });
    expect(out.buffer).toBeNull();
    expect(out.reason).toContain("No screen sources found");
  });

  it("rejects a 0-byte capture (the classic 'unsupported image' source)", () => {
    const file = tmpPng(Buffer.alloc(0));
    const router = new PerceptionRouter({ logger: silent });
    const out = router._captureToBuffer({ success: true, path: file });
    expect(out.buffer).toBeNull();
    expect(out.reason).toMatch(/0-byte|no bytes/);
  });

  it("reports a missing capture path instead of passing the path text as base64", () => {
    const router = new PerceptionRouter({ logger: silent });
    const out = router._captureToBuffer({ success: true, path: "/tmp/definitely-not-here-3170.png" });
    expect(out.buffer).toBeNull();
    expect(out.reason).toContain("does not exist");
  });

  it("passes a plain Buffer through untouched and decodes a data: URL", () => {
    const router = new PerceptionRouter({ logger: silent });
    expect(router._captureToBuffer(PNG).buffer.equals(PNG)).toBe(true);
    const dataUrl = `data:image/png;base64,${PNG.toString("base64")}`;
    expect(router._captureToBuffer(dataUrl).buffer.equals(PNG)).toBe(true);
  });
});

describe("P3-71 — perceive() never hands garbage to the vision API", () => {
  it("sends real base64 from a capture object (regression: was '[object Object]')", async () => {
    const file = tmpPng();
    const { client, calls } = stubVision();
    const router = new PerceptionRouter({
      takeScreenshot: async () => ({ success: true, path: file, message: "Screenshot saved" }),
      visionClient: client,
      logger: silent,
    });

    const out = await router.perceive({ description: "the Save button" });

    expect(out.success).toBe(true);
    expect(calls.zoom).toHaveLength(1);
    const sent = calls.zoom[0].b64;
    expect(sent).not.toBe("[object Object]");
    expect(Buffer.from(sent, "base64").equals(PNG)).toBe(true);
  });

  it("returns an actionable reason (not a provider 400) when the capture failed", async () => {
    const { client, calls } = stubVision();
    const router = new PerceptionRouter({
      takeScreenshot: async () => ({ success: false, error: "No screen sources found" }),
      visionClient: client,
      logger: silent,
    });

    const out = await router.perceive({ description: "anything" });

    expect(out.success).toBe(false);
    expect(out.error).toContain("No screen sources found");
    expect(out.error).toMatch(/Fix the capture/);
    expect(calls.zoom).toHaveLength(0); // no API call with an unusable payload
  });

  it("names a non-image file by its magic bytes instead of calling the model", async () => {
    const file = tmpPng(Buffer.from("not an image at all, just text", "utf8"));
    const { client, calls } = stubVision();
    const router = new PerceptionRouter({
      takeScreenshot: async () => ({ success: true, path: file }),
      visionClient: client,
      logger: silent,
    });

    const out = await router.perceive({});

    expect(out.success).toBe(false);
    expect(out.error).toMatch(/not a PNG\/JPEG\/GIF\/WEBP/);
    expect(out.error).toContain("6e6f7420616e"); // "not an"
    expect(out.error).toMatch(/re-capture/);
    expect(calls.analyze).toHaveLength(0);
  });
});
