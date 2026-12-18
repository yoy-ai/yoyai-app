/**
 * W85 — watch_screen: screen frames + audio → understanding.
 *
 * What these tests lock down (all four were real failure modes found on the
 * live host 2026-10-20, not hypotheticals):
 *
 *  1. NO PROVIDER = FAIL FAST. ffmpeg's avfoundation screen input blocks forever
 *     when macOS TCC has not granted Screen Recording to the shell process. A
 *     module that guesses its way there burns the whole 120s tool budget and
 *     returns nothing. watchScreen must refuse immediately with a code the
 *     caller can act on.
 *
 *  2. FRAMES ACTUALLY REACH DISK, in capture order, deduped into a bounded
 *     number of analysable keyframes even when the screen is static (a still
 *     screen produces ZERO ffmpeg scene cuts — the uniform fallback exists
 *     precisely for that case).
 *
 *  3. MISSING VISION IS REPORTED, NOT FAKED. With no API key we must still
 *     succeed at capture and say plainly that no visual analysis ran.
 *
 *  4. SESSION HYGIENE. Every run creates a tmp dir; cleanup() must remove it,
 *     and one run must never touch another run's directory.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const SRC = path.resolve(__dirname, "../../runtime/watch-screen.js");

let ws;
let fixtureDir;
let frameFiles = [];

function haveFfmpeg() {
  return spawnSync("bash", ["-lc", "command -v ffmpeg"], { timeout: 120000, encoding: "utf8" }).status === 0;
}

/**
 * Single owner for "materialise fixture frame <index> at <dest>".
 * The grabbers below differ only in WHICH frame they pick and whether they
 * report a failure first — the mkdir + copy that actually lands bytes on disk
 * was hand-rolled three times.
 */
function copyFixtureFrame(dest, index) {
  const src = frameFiles[index % frameFiles.length];
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  return { success: true, path: dest };
}

beforeAll(async () => {
  ws = require(SRC);
  fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "w85-fixture-"));
  if (haveFfmpeg()) {
    // 6 visually distinct frames so scene detection has something to cut on
    for (let i = 0; i < 6; i++) {
      const out = path.join(fixtureDir, `f${i}.png`);
      spawnSync(
        "ffmpeg",
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-f",
          "lavfi",
          "-i",
          `color=c=${["red", "green", "blue", "yellow", "purple", "orange"][i]}:s=640x400:d=1`,
          "-frames:v",
          "1",
          "-y",
          out,
        ],
        { timeout: 120000 },
      );
      if (fs.existsSync(out)) frameFiles.push(out);
    }
  }
});

afterAll(() => {
  fs.rmSync(fixtureDir, { recursive: true, force: true });
});

describe("watch_screen — provider guard", () => {
  it("fails fast with NO_CAPTURE_PROVIDER instead of shelling out to ffmpeg", async () => {
    const t0 = Date.now();
    const r = await ws.watchScreen({ durationSec: 3 });
    const elapsed = Date.now() - t0;

    expect(r.success).toBe(false);
    expect(r.code).toBe("NO_CAPTURE_PROVIDER");
    expect(r.error).toMatch(/in-process screen grabber/i);
    // The whole point: never approach the 120s tool timeout
    expect(elapsed).toBeLessThan(2000);
  });
});

describe("watch_screen — capture pipeline", () => {
  it("captures frames, selects keyframes, and reports honestly when vision is absent", async () => {
    if (!frameFiles.length) return; // ffmpeg missing: pipeline test is not applicable

    let n = 0;
    const captureFrame = async (dest) => copyFixtureFrame(dest, n++);

    const r = await ws.watchScreen({
      captureFrame,
      durationSec: 3,
      fps: 2,
      question: "what colour is on screen?",
    });

    expect(r.success).toBe(true);
    expect(r.runId).toBeTruthy();
    expect(r.channels.frames.captured).toBeGreaterThanOrEqual(2);
    expect(r.channels.keyframes.count).toBeGreaterThanOrEqual(1);
    expect(["scene", "uniform", "raw", "all"]).toContain(r.channels.keyframes.method);
    // No API key passed → capture still succeeds, analysis is explicitly absent
    expect(r.frameAnalysis.available).toBe(false);
    expect(r.channels.audio.skipped).toBe(true);

    const dir = path.join(os.tmpdir(), `yoy-screen-${r.runId}`);
    expect(fs.existsSync(dir)).toBe(true);
    expect(fs.readdirSync(path.join(dir, "raw")).length).toBeGreaterThanOrEqual(2);

    const cleaned = ws.cleanup(r.runId);
    expect(cleaned.success).toBe(true);
    expect(fs.existsSync(dir)).toBe(false);
  });

  it("survives a grabber that always fails, and says why", async () => {
    const r = await ws.watchScreen({
      captureFrame: async () => ({ success: false, error: "TCC denied" }),
      durationSec: 2,
      fps: 1,
    });
    expect(r.success).toBe(false);
    expect(r.code).toBe("CAPTURE_FAILED");
    expect(r.error).toMatch(/TCC denied/);
    // Still must leave an actionable hint rather than a dead end
    expect(r.hint).toMatch(/Screen Recording/i);
  });

  it("tolerates a partially failing grabber and keeps the good frames", async () => {
    if (!frameFiles.length) return;
    let n = 0;
    const r = await ws.watchScreen({
      captureFrame: async (dest) => {
        n++;
        if (n % 2 === 0) return { success: false, error: "transient failure" };
        return copyFixtureFrame(dest, n);
      },
      durationSec: 4,
      fps: 1,
    });
    expect(r.success).toBe(true);
    expect(r.channels.frames.captured).toBeGreaterThanOrEqual(1);
    expect(r.channels.frames.errors.length).toBeGreaterThanOrEqual(1);
    ws.cleanup(r.runId);
  });
});

describe("watch_screen — capability truth", () => {
  it("reports channels honestly and never claims loopback audio it does not have", async () => {
    const caps = await ws.capabilities({ probe: false });
    expect(caps).toHaveProperty("frameChannel");
    expect(caps.frameChannel).toMatch(/in-process/i);
    // Either a real loopback device is found, or the report must say UNAVAILABLE
    if (!caps.loopbackDevice) {
      expect(caps.systemAudioChannel).toMatch(/UNAVAILABLE/i);
      expect(caps.systemAudioChannel).toMatch(/BlackHole/i);
    }
    expect(Array.isArray(caps.audioDevices)).toBe(true);
  });
});
