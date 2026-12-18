// p2-path-only-asset.test.js — a dropped file that was NEVER read in the renderer
// must still become a first-class asset and appear in the prompt manifest.
//
// WHY (2026-11-25): the renderer now admits any size by sending a PATH and no bytes
// (#4690). That only helps if the main-process side keeps the path: normalisation must
// not require a data: URL, the record must keep localPath + size, and the manifest the
// model sees must name the file and its size. Otherwise the "no size limit" fix just
// moves the rejection one layer deeper, which is the failure mode this repo keeps
// repeating.
//
// This test uses a REAL file on disk and the REAL normaliser + registry.

import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..", "..");
const { normalizeAttachments } = require_(path.join(ROOT, "src/ai/asset-normalizer.js"));
const { AttachmentRegistry, buildAttachmentManifest } = require_(
  path.join(ROOT, "src/chatroom/attachment-registry.js"),
);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-p2-"));
const BIG = path.join(TMP, "jack-and-job.csv");
const BIG_BYTES = 3 * 1024 * 1024;

describe("path-only attachment becomes a real asset (P2)", () => {
  beforeAll(() => {
    const row = "id,name,amount\n";
    const chunk = row.repeat(1000);
    const times = Math.ceil(BIG_BYTES / chunk.length);
    fs.writeFileSync(BIG, chunk.repeat(times));
  });

  it("normalisation keeps the path and the size when there is no data: URL", async () => {
    const assets = await normalizeAttachments(
      [
        {
          type: "file",
          name: "jack-and-job.csv",
          filename: "jack-and-job.csv",
          mimeType: "text/csv",
          size: BIG_BYTES, // renderer sends `size`
          localPath: BIG,
          originalPath: BIG,
          pathOnly: true,
          url: null,
        },
      ],
      { extractVideo: false },
    );

    expect(assets).toHaveLength(1);
    const a = assets[0];
    const transport = a.transport || {};
    expect(transport.localPath || a.localPath || a.path).toBe(BIG);
    expect(Number(transport.sizeBytes || a.sizeBytes || 0)).toBe(BIG_BYTES);
    expect(a.assetType).toBeTruthy();
  });

  it("the registry record survives and the manifest names the file and its size", async () => {
    const assets = await normalizeAttachments(
      [
        {
          type: "file",
          name: "jack-and-job.csv",
          mimeType: "text/csv",
          size: BIG_BYTES,
          localPath: BIG,
          pathOnly: true,
          url: null,
        },
      ],
      { extractVideo: false },
    );

    const reg = new AttachmentRegistry();
    reg.registerTurn(assets);
    expect(reg.size()).toBeGreaterThan(0);

    const manifest = buildAttachmentManifest(reg.list());
    const text = typeof manifest === "string" ? manifest : JSON.stringify(manifest);
    expect(text).toContain("jack-and-job.csv");
    // 3MB must be visible to the model, not "unknown size"
    expect(text).toMatch(/3(\.\d+)?\s?(MB|M\b|3048576|3145728)/i);
  });
});
