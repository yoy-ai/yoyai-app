/**
 * [Fleet 2026-10-24] Self-heal for corrupt model caches.
 * Root cause: interrupted downloads leave truncated .onnx files that
 * transformers.js never re-validates — every load fails forever.
 * See src/memory/local-embedder-child.js [Fleet 2026-10-24] block.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { isCorruptModelError, purgeModelWeights } = require("../../memory/local-embedder-child");

describe("isCorruptModelError", () => {
  it("matches truncated-model signatures from real fleet logs", () => {
    expect(isCorruptModelError("Load model from /x/model_quantized.onnx failed:Protobuf parsing failed.")).toBe(true);
    expect(
      isCorruptModelError(
        "Deserialize tensor encoder.layer.23.intermediate.dense.bias failed … offset 1058832384 … given file_length: 130553782 are out of bounds",
      ),
    ).toBe(true);
    expect(isCorruptModelError("onnxruntime invalid protobuf stream")).toBe(true);
  });

  it("does NOT match network/permission errors (no purge on flaky network)", () => {
    expect(isCorruptModelError("fetch failed")).toBe(false);
    expect(isCorruptModelError("EACCES: permission denied")).toBe(false);
    expect(isCorruptModelError("connect ETIMEDOUT 1.2.3.4:443")).toBe(false);
    expect(isCorruptModelError(null)).toBe(false);
    expect(isCorruptModelError(undefined)).toBe(false);
    expect(isCorruptModelError("")).toBe(false);
  });
});

describe("purgeModelWeights", () => {
  it("removes the onnx/ weights dir but keeps tokenizer/config JSONs", () => {
    const cache = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-purge-"));
    const modelDir = path.join(cache, "Xenova", "bge-m3");
    const onnxDir = path.join(modelDir, "onnx");
    fs.mkdirSync(onnxDir, { recursive: true });
    fs.writeFileSync(path.join(onnxDir, "model_quantized.onnx"), "truncated junk");
    fs.writeFileSync(path.join(modelDir, "tokenizer.json"), "{}");
    fs.writeFileSync(path.join(modelDir, "config.json"), "{}");

    expect(purgeModelWeights(cache, "Xenova/bge-m3")).toBe(true);
    expect(fs.existsSync(onnxDir)).toBe(false);
    expect(fs.existsSync(path.join(modelDir, "tokenizer.json"))).toBe(true);
    expect(fs.existsSync(path.join(modelDir, "config.json"))).toBe(true);
    fs.rmSync(cache, { recursive: true, force: true });
  });

  it("is a no-op success when there is nothing to purge (fresh install)", () => {
    const cache = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-purge-empty-"));
    expect(purgeModelWeights(cache, "Xenova/bge-m3")).toBe(true); // rmSync force
    expect(fs.existsSync(path.join(cache, "Xenova"))).toBe(false);
    fs.rmSync(cache, { recursive: true, force: true });
  });
});
