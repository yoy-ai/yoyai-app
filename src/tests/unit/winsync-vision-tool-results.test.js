/**
 * [win-sync w1130d] A screenshot result that reaches the model as a file path is a lie of omission: the model
 * "reads" it from the name. When the run's model can see, the result must carry the actual image.
 *
 * The gates matter as much as the feature: a text-only model given an image part is a hard provider 400, and a
 * presentation bug must never break a run — so every failure path here returns null (SDK default text).
 */
import { describe, it, expect, afterEach } from "vitest";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require_ = createRequire(import.meta.url);
const V = require_(path.join(ROOT, "src/runtime/sdk/tool-result-vision.js"));

const TMP = mkdtempSync(path.join(os.tmpdir(), "yoy-vision-"));
afterEach(() => {
  delete process.env.YOY_VISION_TOOL_RESULT;
});

describe("gates", () => {
  it("a text-only model gets the toolset untouched (same object, no wrapper)", () => {
    const tools = { take_screenshot: { name: "take_screenshot" } };
    expect(V.applyVisionToolOutput({ tools, visionCapable: false })).toBe(tools);
  });

  it("the env kill switch disables it even for a vision model", () => {
    process.env.YOY_VISION_TOOL_RESULT = "0";
    const tools = { take_screenshot: {} };
    expect(V.applyVisionToolOutput({ tools, visionCapable: true })).toBe(tools);
    expect(V.visionToolResultEnabled()).toBe(false);
  });

  it("unset means enabled (default-open, matching the Windows behaviour)", () => {
    expect(V.visionToolResultEnabled()).toBe(true);
  });

  it("only screenshot tools are wrapped, and only once", () => {
    const tools = { take_screenshot: {}, web_screenshot: {}, read_file: {} };
    const out = V.applyVisionToolOutput({ tools, visionCapable: true });
    expect(typeof out.take_screenshot.toModelOutput).toBe("function");
    expect(typeof out.web_screenshot.toModelOutput).toBe("function");
    expect(out.read_file.toModelOutput).toBeUndefined();
    const twice = V.applyVisionToolOutput({ tools: out, visionCapable: true });
    expect(twice.take_screenshot.toModelOutput).toBe(out.take_screenshot.toModelOutput);
  });
});

describe("extraction is honest about what it found", () => {
  it("finds a path in any of the field names the lanes use", () => {
    expect(V.extractImageSource({ path: "/tmp/a.png" })).toMatchObject({ kind: "path" });
    expect(V.extractImageSource({ filePath: "/tmp/a.jpg" })).toMatchObject({ kind: "path" });
    expect(V.extractImageSource({ screenshotPath: "/tmp/a.webp" })).toMatchObject({ kind: "path" });
  });

  it("finds a data URL", () => {
    const src = V.extractImageSource({ image: "data:image/png;base64,AAAA" });
    expect(src).toMatchObject({ kind: "base64", mediaType: "image/png" });
  });

  it("refuses failed results and non-image paths", () => {
    expect(V.extractImageSource({ success: false, path: "/tmp/a.png" })).toBeNull();
    expect(V.extractImageSource({ path: "/tmp/notes.txt" })).toBeNull();
    expect(V.extractImageSource(null)).toBeNull();
  });
});

describe("the model-facing output never breaks a run", () => {
  it("a missing file yields null, not an exception", async () => {
    const out = await V.buildScreenshotModelOutput({ path: "/tmp/definitely-not-here-xyz.png" });
    expect(out).toBeNull();
  });

  it("a real png yields text + an image part", async () => {
    // 1x1 png
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    );
    const f = path.join(TMP, "shot.png");
    writeFileSync(f, png);
    const out = await V.buildScreenshotModelOutput({ path: f, message: "Captured" });
    expect(out && out.type).toBe("content");
    expect(out.value[0].type).toBe("text");
    expect(out.value[1].type).toBe("image-data");
    expect(out.value[1].data.length).toBeGreaterThan(0);
    rmSync(f, { force: true });
  });
});

describe("wiring", () => {
  const boot = readFileSync(path.join(ROOT, "src/runtime/sdk/toolset-bootstrap.js"), "utf8");
  const guard = readFileSync(path.join(ROOT, "src/runtime/sdk/pre-stream-guardrails.js"), "utf8");

  it("the guardrails hand the vision decision to the bootstrap", () => {
    expect(guard).toMatch(/visionCapable: _visionSupported === true/);
  });

  it("the bootstrap wraps the built set AND every later injection", () => {
    expect(boot).toMatch(/applyVisionToolOutput\(\{ tools, visionCapable: visionCapable === true \}\)/);
    expect(boot).toMatch(/for \(const name of injected\)/);
  });
});

// [w1219 2026-12-18] The AI SDK createToolModelOutput returns whatever
// toModelOutput gives it — null is NOT a "use the default" signal; the SDK
// then calls mapToolResultOutput(null) and throws
// `Cannot read properties of null (reading 'type')`, killing the turn
// (Fay on mini2, 2026-12-18 07:39-07:43: screenshot file missing → null →
// "That task didn't finish"). toModelOutput must always return a shaped output.
describe("[w1219] toModelOutput never returns null (AI SDK crash guard)", () => {
  it("a screenshot result with a missing file falls back to a json output", async () => {
    const tools = { take_screenshot: { name: "take_screenshot" } };
    const out = V.applyVisionToolOutput({ tools, visionCapable: true });
    const r = await out.take_screenshot.toModelOutput({
      toolCallId: "c1",
      input: {},
      output: { path: "/tmp/definitely-not-here-xyz.png", message: "Screenshot captured." },
    });
    expect(r).toBeTruthy();
    expect(["text", "json", "content"]).toContain(r.type);
    expect(r.type).not.toBe("content"); // no image → text/json fallback
  });

  it("a string result falls back to text (SDK default shape)", async () => {
    const tools = { take_screenshot: { name: "take_screenshot" } };
    const out = V.applyVisionToolOutput({ tools, visionCapable: true });
    const r = await out.take_screenshot.toModelOutput({ toolCallId: "c2", input: {}, output: "plain result" });
    expect(r).toEqual({ type: "text", value: "plain result" });
  });

  it("null / undefined output still yields a shaped object (never null)", async () => {
    const tools = { take_screenshot: { name: "take_screenshot" } };
    const out = V.applyVisionToolOutput({ tools, visionCapable: true });
    const r = await out.take_screenshot.toModelOutput({ toolCallId: "c3", input: {}, output: null });
    expect(r).toBeTruthy();
    expect(r.type).toBe("json");
  });
});
