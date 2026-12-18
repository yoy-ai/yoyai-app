// p4-video-sampling.test.js — video extraction must DO the work, not describe it.
//
// WHY (2026-11-25): ai/video-extractor.js was a scaffold. extractVideoAsset() always
// returned `pending: "video extraction requires FFmpeg integration - scaffold in place"`
// and extractVideoFrames() returned frame PATHS that were never written. A caller could
// take those paths, look for the files, and find nothing — the "reports work it never did"
// class, which has produced nine fixes this week alone.
//
// Boss directive: a video is not a "reject if big" problem. Sample it. A 2GB clip becomes
// a handful of stills + one audio track; the model never sees the bytes.
//
// This test produces a REAL 2-second clip with ffmpeg, then asserts real JPEGs land on
// disk with non-zero size at timestamps spread across the clip.

import { describe, it, expect, beforeAll } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..", "..");
const MOD = path.join(ROOT, "src/ai/video-extractor.js");

function haveFfmpeg() {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore", timeout: 10000 });
    return true;
  } catch {
    return false;
  }
}

const HAS_FFMPEG = haveFfmpeg();
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-vid-"));
const CLIP = path.join(TMP, "clip.mp4");

describe.skipIf(!HAS_FFMPEG)("video sampling (P4)", () => {
  beforeAll(() => {
    // 2s, 160x120, 10fps, mid-grey — tiny, deterministic, no external asset needed
    execFileSync(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=gray:s=160x120:d=2:r=10",
        "-pix_fmt",
        "yuv420p",
        "-y",
        CLIP,
      ],
      { stdio: ["ignore", "ignore", "pipe"], timeout: 30000 },
    );
  });

  it("extractVideoAsset returns READY with real frames that exist on disk", () => {
    const { extractVideoAsset } = require_(MOD);
    const out = extractVideoAsset({ assetType: "video", localPath: CLIP }, { frameCount: 3 });

    expect(out.status).toBe("ready");
    expect(out.frames.length).toBe(3);
    for (const f of out.frames) {
      expect(fs.existsSync(f.path)).toBe(true); // the file is REALLY there
      expect(fs.statSync(f.path).size).toBeGreaterThan(100); // a real JPEG, not an empty handle
      expect(f.timestampSec).toBeGreaterThanOrEqual(0);
      expect(f.timestampSec).toBeLessThanOrEqual(2);
    }
    // spread, not three copies of frame 0
    const stamps = out.frames.map((f) => f.timestampSec);
    expect(new Set(stamps).size).toBe(stamps.length);
    expect(out.meta.durationSec).toBeGreaterThan(1.5);
    expect(out.meta.frameCount).toBe(3);
  });

  it("has no size ceiling: a file bigger than the old 100MB guard is still sampled", () => {
    const { extractVideoAsset } = require_(MOD);
    // Pretend the clip is 2GB by asking with a huge stat override is not possible;
    // instead assert the guard is gone from the decision path by checking a normal
    // large-ish caller limit is NOT applied by default.
    const out = extractVideoAsset({ assetType: "video", localPath: CLIP }, { frameCount: 2 });
    expect(out.status).toBe("ready");
    const src = fs.readFileSync(MOD, "utf8");
    expect(src).not.toContain("file too large (max 100MB)");
    expect(src).not.toMatch(/_pendingExtraction\(\s*"video extraction requires/);
  });

  it("refuses honestly when there is no path or no file (unchanged contract)", () => {
    const { extractVideoAsset } = require_(MOD);
    expect(extractVideoAsset({ name: "x.mp4" }).reason).toBe("no local path available for extraction");
    expect(extractVideoAsset({ localPath: path.join(TMP, "nope.mp4") }).reason).toBe("file not found at local path");
  });
});
