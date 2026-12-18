// att-video-manifest-e2e.test.js — REAL end-to-end video → manifest proof.
//
// Row: "影片路徑未有用真片端到端證明過". This is the honest proof:
//   1. ffmpeg makes a REAL 2-second clipsrc video on disk (not a mock)
//   2. extractVideoAsset() samples it into real JPEG frames (no stub)
//   3. AttachmentRegistry.registerTurn() ingests the normalized asset
//   4. buildAttachmentManifest() must show the filename AND the frame count
//
// Before the fix, step 4 showed the filename but DROPPED the frame count
// (extractVideoAsset returned meta.frameCount=6, but _buildRecord discarded
// frames/frameCount and buildAttachmentManifest never rendered it) — so the
// model never learned a clip had been decomposed into real frames.
//
// ffmpeg absent → skip (a machine without ffmpeg cannot sample video; that is
// a missing prerequisite, not a product defect — the full suite must stay green).

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

function ffmpegAvailable() {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: ["ignore", "ignore", "ignore"], timeout: 10000 });
    return true;
  } catch (_e) {
    return false;
  }
}

const HAS_FFMPEG = ffmpegAvailable();

describe.skipIf(!HAS_FFMPEG)("attachment manifest — REAL video end-to-end", () => {
  let tmp;
  let videoPath;
  let extractVideoAsset;
  let AttachmentRegistry;
  let buildAttachmentManifest;

  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "att-video-e2e-"));
    videoPath = path.join(tmp, "clip-2s.mp4");
    // A genuine 2-second, 320x240, 15fps clip — real bytes, real container.
    execFileSync(
      "ffmpeg",
      ["-y", "-f", "lavfi", "-i", "testsrc=duration=2:size=320x240:rate=15", "-pix_fmt", "yuv420p", videoPath],
      { stdio: ["ignore", "ignore", "pipe"], timeout: 30000 },
    );
    ({ extractVideoAsset } = require("../../ai/video-extractor"));
    ({ AttachmentRegistry, buildAttachmentManifest } = require("../../chatroom/attachment-registry"));
  }, 40000);

  afterAll(() => {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("ffmpeg really produced a video file", () => {
    expect(fs.existsSync(videoPath)).toBe(true);
    expect(fs.statSync(videoPath).size).toBeGreaterThan(0);
  });

  it("registerTurn carries a real frame count into the manifest (filename + frames)", async () => {
    const bytes = fs.statSync(videoPath).size;
    const extraction = await extractVideoAsset(
      {
        id: "asset_vid",
        assetType: "video",
        name: "clip-2s.mp4",
        mimeType: "video/mp4",
        transport: { localPath: videoPath, sizeBytes: bytes },
      },
      { frameCount: 6, outputDir: path.join(tmp, "frames") },
    );

    // Real sampling actually happened: ready status + on-disk frames.
    expect(extraction.status).toBe("ready");
    expect(Array.isArray(extraction.frames)).toBe(true);
    expect(extraction.frames.length).toBeGreaterThanOrEqual(1);

    const reg = new AttachmentRegistry();
    reg.registerTurn(
      [
        {
          id: "asset_vid",
          assetType: "video",
          name: "clip-2s.mp4",
          mimeType: "video/mp4",
          transport: { localPath: videoPath, sizeBytes: bytes },
          extraction,
        },
      ],
      null,
    );
    reg.assignDisplayIds();

    const record = reg.list()[0];
    expect(record.frameCount).toBe(extraction.frames.length);

    const manifest = buildAttachmentManifest(reg.list());
    expect(manifest).toBeTruthy();
    const videoLine = manifest.lines.find((l) => l.includes("clip-2s.mp4"));
    // Filename present.
    expect(manifest.text).toContain("clip-2s.mp4");
    // Frame count present and correct — the whole point of this row.
    expect(videoLine).toMatch(new RegExp(`${extraction.frames.length}\\s*frames`, "i"));
    expect(manifest.text).toMatch(/frames/i);
  }, 40000);
});
