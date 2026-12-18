/**
 * D08-F001 — vision-client._prepareImage must not blow provider limits or throw.
 *
 * FAIL-FIRST PROOF (regression for the defect fixed 2026-10-12):
 * _prepareImage blindly base64-encoded whatever it was given:
 *   • an oversized buffer/file produced a multi-MB base64 string that the vision
 *     API rejects (OpenAI/Gemini inline caps ~20MB) or that spikes memory;
 *   • an unreadable path (a directory, or a permission error) made the bare
 *     fs.readFileSync THROW, so findElement()/describeImage() crashed instead of
 *     returning {found:false,error} — the caller's null-contract was never reached.
 *
 * The fix adds a raw-byte size guard on all three input shapes and wraps the file
 * read in try/catch, returning null (the documented "could not process" signal).
 *
 * Uses Vitest globals (describe/it/expect).
 */
const path = require("path");
const os = require("os");
const fs = require("fs");
const { VisionClient } = require("../../tools/vision-client.js");

describe("D08-F001 — vision-client image prep guards", () => {
  it("rejects an oversized buffer instead of emitting a giant base64 payload", () => {
    const client = new VisionClient();
    const huge = Buffer.alloc(25 * 1024 * 1024, 1); // 25MB raw > 20MB cap
    expect(client._prepareImage(huge)).toBeNull();
  });

  it("does not throw on an unreadable path (directory) — returns null", () => {
    const client = new VisionClient();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "d08-"));
    // A directory exists but readFileSync(dir) throws EISDIR.
    expect(() => client._prepareImage(dir)).not.toThrow();
    expect(client._prepareImage(dir)).toBeNull();
    fs.rmdirSync(dir);
  });

  it("rejects an oversized base64 string", () => {
    const client = new VisionClient();
    const hugeB64 = "A".repeat(30 * 1024 * 1024); // ~22MB raw equivalent
    expect(client._prepareImage(hugeB64)).toBeNull();
  });

  it("still encodes a normal buffer correctly (no regression)", () => {
    const client = new VisionClient();
    const small = Buffer.from("hello-image", "utf8");
    expect(client._prepareImage(small)).toBe(small.toString("base64"));
  });

  it("still reads a real file of sane size and base64-encodes it", () => {
    const client = new VisionClient();
    const f = path.join(os.tmpdir(), `d08-img-${Date.now()}.bin`);
    const body = Buffer.from("PNGDATA-0123456789", "utf8");
    fs.writeFileSync(f, body);
    expect(client._prepareImage(f)).toBe(body.toString("base64"));
    fs.unlinkSync(f);
  });

  it("passes an already-base64 string through unchanged (no path match)", () => {
    const client = new VisionClient();
    const b64 = Buffer.from("somebytes").toString("base64");
    expect(client._prepareImage(b64)).toBe(b64);
  });
});
