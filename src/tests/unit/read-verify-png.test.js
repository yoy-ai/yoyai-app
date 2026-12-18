/**
 * read-verify-png — ledger row 217 (A4)
 *
 * Failing-first proof that the chat-attachment read path can return the TEXT LAYER
 * that a PNG actually carries (tEXt/iTXt chunks), and that the registry record
 * faithfully carries assetId + mimeType + bytes for the same file.
 *
 * Owner under test: src/chatroom/attachment-registry.js
 *   - AttachmentRegistry.prototype.registerTurn  (record building)
 *   - readAttachment(registry, target)           (image branch, the read path)
 *
 * Every assertion reads the RETURNED VALUE. Nothing here depends on model output.
 */
"use strict";

const fs = require("fs");
const path = require("path");

const { AttachmentRegistry, readAttachment } = require("../../chatroom/attachment-registry");

const FIXTURE = path.join(__dirname, "..", "fixtures", "grace-png-text-217.png");
const EMBEDDED = "GRACE-PNG-PROOF-217"; // literal tEXt payload baked into the fixture
const ASSET_ID = "asset_png_217";

function fixtureSize() {
  return fs.statSync(FIXTURE).size;
}

function registerPng(registry, overrides = {}) {
  const [record] = registry.registerTurn([
    {
      id: ASSET_ID,
      assetType: "image",
      mimeType: "image/png",
      name: "grace-png-text-217.png",
      transport: { localPath: FIXTURE, sizeBytes: fixtureSize() },
      ...overrides,
    },
  ]);
  return record;
}

describe("read-verify-png (row 217)", () => {
  it("the checked-in fixture really is a PNG carrying the known string", () => {
    const raw = fs.readFileSync(FIXTURE);
    expect(raw.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(raw.includes(Buffer.from(EMBEDDED, "latin1"))).toBe(true);
  });

  it("registry record carries assetId + mimeType + bytes matching the fixture file size", () => {
    const registry = new AttachmentRegistry();
    const record = registerPng(registry);

    expect(record.assetId).toBe(ASSET_ID);
    expect(record.mimeType).toBe("image/png");
    expect(record.bytes).toBe(fixtureSize());
    expect(record.bytes).toBe(fs.statSync(FIXTURE).size);
  });

  it("readAttachment returns status ready AND the exact embedded string for a PNG", async () => {
    const registry = new AttachmentRegistry();
    registerPng(registry);

    const out = await readAttachment(registry, ASSET_ID);

    expect(out.success).toBe(true);
    expect(out.status).toBe("ready");

    const haystack = `${out.text || ""}\n${JSON.stringify(out.meta || {})}`;
    expect(haystack).toContain(EMBEDDED);
  });

  it("a non-PNG image keeps the actionable pointer (no fake text layer)", async () => {
    // A .jpg on disk — the png branch must not claim it, and no text may be invented.
    const os = require("os");
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "r217-jpg-"));
    const jpgPath = path.join(tmp, "photo.jpg");
    fs.writeFileSync(jpgPath, fs.readFileSync(FIXTURE)); // same bytes, non-.png extension
    const jpgBytes = fs.statSync(jpgPath).size;

    const registry = new AttachmentRegistry();
    const [record] = registry.registerTurn([
      {
        id: "asset_jpg_217",
        assetType: "image",
        mimeType: "image/jpeg",
        name: "photo.jpg",
        transport: { localPath: jpgPath, sizeBytes: jpgBytes },
      },
    ]);
    expect(record.bytes).toBe(jpgBytes);

    const out = await readAttachment(registry, "asset_jpg_217");

    expect(out.success).toBe(true);
    expect(typeof out.text).toBe("string");
    expect(out.text.length).toBeGreaterThan(0);
    expect(out.text).not.toContain(EMBEDDED);
    fs.unlinkSync(jpgPath);
    fs.rmdirSync(tmp);
  });
});
