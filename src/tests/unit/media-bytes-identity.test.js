// media-bytes-identity.test.js — attaching a file must not change its bytes.
//
// WHY (Charles, 2026-11-23 00:20). A4 `files:image-roundtrip-integrity` stays FAIL on live evidence: a 51,625 B PNG became a
// 95,824 B data-url blob in history (+85%), with mediaId/localPath/fileUrl all null and the sha different. +85% is almost
// exactly base64 applied twice ((n*4/3)*4/3 ≈ 1.78n), so the suspicion is a double encode somewhere between the renderer's
// File and the media store.
//
// This pins the half that is checkable without a live keyed bed: the store must write the ORIGINAL bytes and must hand back
// the ORIGINAL data URI. If this is green and the live blob is still bigger, the double encode is in the renderer path and
// the row belongs to the renderer, not to media-store.
//
// The 1×1 PNG below is a fixed byte string, not a generated image: a test that regenerates its fixture cannot notice a
// store that re-encodes.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { normalizeIncomingDataUri } = require("../../media/media-normalizer.js");

// 1×1 opaque PNG, 68 bytes — fixed fixture.
const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const PNG_BUF = Buffer.from(PNG_B64, "base64");
const PNG_SHA = crypto.createHash("sha256").update(PNG_BUF).digest("hex");

function tmpDataDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "yoy-media-"));
}

describe("media store — byte identity", () => {
  it("writes exactly the bytes that were in the data URI", () => {
    const dataDir = tmpDataDir();
    const media = normalizeIncomingDataUri({
      dataDir,
      source: "paste",
      dataUri: `data:image/png;base64,${PNG_B64}`,
      name: "probe.png",
      mimeType: "image/png",
    });

    const written = fs.readFileSync(media.storage.filePath);
    expect(written.length).toBe(PNG_BUF.length);
    expect(crypto.createHash("sha256").update(written).digest("hex")).toBe(PNG_SHA);
  });

  it("hands back the original data URI untouched — no re-encode, no second base64", () => {
    const dataDir = tmpDataDir();
    const original = `data:image/png;base64,${PNG_B64}`;
    const media = normalizeIncomingDataUri({
      dataDir,
      source: "paste",
      dataUri: original,
      name: "probe.png",
      mimeType: "image/png",
    });
    expect(media.storage.dataUri).toBe(original);
    // the +85% shape would show up here as a longer string containing a nested "data:" prefix
    expect(media.storage.dataUri.length).toBe(original.length);
    expect(media.storage.dataUri.split("data:image").length - 1).toBe(1);
  });

  it("returns a real media id and a readable file path, not nulls", () => {
    const dataDir = tmpDataDir();
    const media = normalizeIncomingDataUri({
      dataDir,
      source: "paste",
      dataUri: `data:image/png;base64,${PNG_B64}`,
      name: "probe.png",
      mimeType: "image/png",
    });
    expect(typeof media.id).toBe("string");
    expect(media.id.length).toBeGreaterThan(8);
    expect(fs.existsSync(media.storage.filePath)).toBe(true);
    expect(media.storage.fileUrl.startsWith("file://")).toBe(true);
    // file:////Users (4 slashes) is the historical bug this asserts against
    expect(media.storage.fileUrl).not.toMatch(/^file:\/\/\/\//);
  });

  it("refuses a non-data-URI instead of writing a corrupt file", () => {
    const dataDir = tmpDataDir();
    expect(() =>
      normalizeIncomingDataUri({ dataDir, source: "paste", dataUri: "not-a-data-uri", name: "x.png" }),
    ).toThrow(/Invalid data URI/);
  });
});
