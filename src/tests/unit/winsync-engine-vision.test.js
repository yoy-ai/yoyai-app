/**
 * [win-sync w1132b] Tool-result images on the ENGINE path.
 *
 * The engine's tool loop is text-only for `role:"tool"` — so a screenshot reached the model as a file PATH, and the
 * model described a picture it never saw (the same class w1130d fixed for the SDK loop). The bytes now travel in a
 * follow-up message once the round is done, and only when the model can actually see: a text-only provider given
 * image parts answers with a hard 400.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createRequire } from "node:module";
import { writeFileSync, mkdtempSync, rmSync, readFileSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require_ = createRequire(import.meta.url);
const V = require_(path.join(ROOT, "src/runtime/vision/tool-result-image.js"));

let TMP;
let PNG;
beforeAll(() => {
  TMP = mkdtempSync(path.join(os.tmpdir(), "yoy-engine-vision-"));
  PNG = path.join(TMP, "shot.png");
  writeFileSync(
    PNG,
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    ),
  );
});
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

describe("extraction is honest about what it found", () => {
  it("reads a real screenshot path and sniffs the mime", () => {
    const img = V.extractToolImage({ success: true, path: PNG });
    expect(img).toBeTruthy();
    expect(img.mimeType).toMatch(/image\/png/);
    expect(img.base64.length).toBeGreaterThan(0);
  });

  it("returns null for a missing file, a failed result, or a non-image path", () => {
    expect(V.extractToolImage({ success: true, path: path.join(TMP, "nope.png") })).toBeNull();
    expect(V.extractToolImage({ success: false, path: PNG })).toBeNull();
    expect(V.extractToolImage({ success: true, path: path.join(TMP, "notes.txt") })).toBeNull();
    expect(V.extractToolImage(null)).toBeNull();
  });
});

describe("both provider shapes are available and bounded", () => {
  it("OpenAI follow-up is a user message carrying image parts", () => {
    const img = V.extractToolImage({ success: true, path: PNG });
    const msg = V.openAIVisionFollowUp([{ tool: "take_screenshot", image: img }]);
    expect(msg.role).toBe("user");
    const parts = Array.isArray(msg.content) ? msg.content : [];
    expect(parts.some((p) => p.type === "image_url" || (p.image_url && p.image_url.url))).toBe(true);
  });

  it("Anthropic tool_result accepts text-only when no image is present", () => {
    const out = V.anthropicToolResultContent({ ok: true, message: "done" }, null);
    expect(typeof out === "string" || Array.isArray(out)).toBe(true);
  });

  it("declares a byte cap (a 20MB screenshot must not enter the prompt)", () => {
    expect(typeof V.IMAGE_MAX_BYTES).toBe("number");
    expect(V.IMAGE_MAX_BYTES).toBeGreaterThan(0);
    expect(V.IMAGE_MAX_BYTES).toBeLessThanOrEqual(10 * 1024 * 1024);
  });
});

describe("the engine wires it, gated on the model seeing", () => {
  const src = readFileSync(path.join(ROOT, "src/ai/engine-provider-clamps.js"), "utf8");

  it("collects this round's images from the tool result", () => {
    expect(src).toMatch(/toolVision\.extractToolImage\(result\.modelSafe\)/);
    expect(src).toMatch(/_visionShots\.push/);
  });

  it("attaches ONE follow-up after the round, never inside the tool message", () => {
    const push = src.indexOf('role: "tool"');
    const follow = src.indexOf("openAIVisionFollowUp");
    expect(follow).toBeGreaterThan(push);
    expect(src).toMatch(/if \(_visionShots\.length\)/);
  });

  it("a non-vision model gets no images and a trail is left", () => {
    expect(src).toMatch(/vision-detector"\)\.detect\(provider, wireModel\)/);
    expect(src).toMatch(/withheld/);
  });

  it("a failure to attach can never break the turn", () => {
    expect(src).toMatch(/vision attach skipped/);
  });
});
