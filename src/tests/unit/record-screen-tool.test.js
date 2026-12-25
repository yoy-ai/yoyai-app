// [guard-drift re-anchor 2026-12-22] src/tool-executor.js + src/tool-handlers/executor-prelude-family.js + src/tool-handlers/tool-enabled-set.js touched by situation_record tool (user-situation registry write side) — this guard re-run green in the same change.
// additive only (one new tool registration alongside web_agent_extract; no existing
// behaviour changed). Pin re-verified green after the touch.
// [re-anchor 2026-12-19 w1223] web_agent_extract (w1223) touched tool-enabled-set.js — additive only
// (one new tool; no existing behaviour changed). Pins re-verified green.
/**
 * record_screen — real MP4 screen recording (2026-11-11)
 *
 * What these tests lock down (each one is a failure mode that would silently
 * produce a broken deliverable, not a hypothetical):
 *
 *  1. A START THAT DIES MUST NOT REPORT SUCCESS. ffmpeg rejects a bad device
 *     or a missing TCC permission within ~300ms. Without the early-death
 *     probe the caller gets run_id + path for a recording that never existed.
 *
 *  2. ONE RECORDING AT A TIME. Two concurrent ffmpeg children write the same
 *     class of file, fight for CPU, and leave an orphan nobody can stop.
 *
 *  3. STOP MUST FINALIZE THE FILE. ffmpeg has to receive "q"/SIGINT so it
 *     writes the MP4 moov atom; a SIGKILL'd file is unplayable. stop() must
 *     report real bytes and a real duration from ffprobe, not a wall-clock guess.
 *
 *  4. CAPABILITIES NEVER CAPTURE and never throw — it is the "is this even
 *     possible on this machine" probe that runs before asking the user.
 *
 *  5. REGION MATH IS VALIDATED. An odd/zero width silently produces a broken
 *     yuv420p encode or an ignored -vf; we refuse instead.
 */

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const sr = require("../../runtime/screen-recorder.js");

const isMac = process.platform === "darwin";
const tmpOut = () => path.join(os.tmpdir(), `yoy-rec-test-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.mp4`);

describe("record_screen — capabilities", () => {
  it("reports the platform truthfully and never throws", async () => {
    const caps = await sr.capabilities();
    expect(caps).toBeDefined();
    if (isMac) {
      expect(caps.platform).toBe("darwin");
      expect(typeof caps.available).toBe("boolean");
      expect(Array.isArray(caps.screen_devices)).toBe(true);
      expect(typeof caps.ffmpeg).toBe("string");
      // device detection must be a real parse, not a hard-coded index
      if (caps.screen_devices.length) {
        expect(caps.screen_devices[0]).toHaveProperty("index");
        expect(caps.screen_devices[0].label).toMatch(/capture screen/i);
      }
    } else {
      expect(caps.success).toBe(false);
      expect(String(caps.note || "")).toMatch(/macOS/i);
    }
  }, 30000);

  it("declares the region unit so callers cannot mis-crop silently", async () => {
    const caps = await sr.capabilities();
    if (caps.success && isMac) {
      expect(caps.region_unit).toContain("pixels");
      expect(caps.max_seconds_cap).toBe(1800);
    }
  }, 20000);
});

describe("record_screen — guards before any capture", () => {
  it("refuses an invalid region instead of ignoring the filter", async () => {
    // 2026-11-14: without a capture device the tool fails EARLIER with "no screen
    // capture device", so this guard is unreachable — skip rather than assert on
    // the wrong error. (Same reasoning as the system_audio test below.)
    const caps = await sr.capabilities();
    if (!caps.success || !caps.available) return;
    const r = await sr.start({ output_path: tmpOut(), region: { x: 0, y: 0, width: 0, height: 0 } });
    expect(r.success).toBe(false);
    expect(String(r.error)).toMatch(/region/i);
  }, 20000);

  it("refuses system_audio when no loopback device exists", async () => {
    if (!isMac) return;
    const caps = await sr.capabilities();
    if (!caps.success || !caps.available) return; // no capture device: the guard is unreachable
    if (caps.system_audio_supported) return; // machine may have BlackHole
    const r = await sr.start({ output_path: tmpOut(), system_audio: true });
    expect(r.success).toBe(false);
    expect(String(r.error)).toMatch(/BlackHole|loopback/i);
  }, 30000);

  it("status on a clean process is honest (running:false, no throw)", async () => {
    const s = await sr.status();
    expect(s.success).toBe(true);
    expect(s.running).toBe(false);
  }, 10000);

  it("stop with nothing running fails loudly rather than faking a file", async () => {
    const r = await sr.stop();
    expect(r.success).toBe(false);
    expect(String(r.error)).toMatch(/no recording/i);
  }, 10000);
});

describe("record_screen — real capture (macOS with Screen Recording permission)", () => {
  it("records a real MP4, refuses a second concurrent start, then finalizes", async () => {
    if (!isMac) return;
    const caps = await sr.capabilities();
    // Honest skip: no screen device means TCC permission is missing on this box.
    if (!caps.success || !caps.available) {
      expect(caps.permission_note).toBeTruthy();
      return;
    }

    const out1 = tmpOut();
    const start1 = await sr.start({ output_path: out1, max_seconds: 6, fps: 15 });
    expect(start1.success).toBe(true);
    expect(start1.run_id).toBeTruthy();

    // (2) single-flight guard
    const start2 = await sr.start({ output_path: tmpOut(), max_seconds: 6 });
    expect(start2.success).toBe(false);
    expect(String(start2.error)).toMatch(/already running/i);

    // status while recording
    const st = await sr.status({ run_id: start1.run_id });
    expect(st.running).toBe(true);

    await new Promise((r) => setTimeout(r, 1800));

    // (3) stop must finalize a playable file with real measurements
    const stop = await sr.stop({ run_id: start1.run_id });
    expect(stop.success).toBe(true);
    expect(stop.path).toBe(out1);
    expect(fs.existsSync(out1)).toBe(true);
    expect(stop.bytes).toBeGreaterThan(1024);
    expect(Number(stop.duration_sec)).toBeGreaterThan(0.5);

    // (1) cleanup — no orphan run left registered
    const after = await sr.status();
    expect(after.running).toBe(false);

    try {
      fs.unlinkSync(out1);
    } catch {
      /* non-fatal: temp cleanup */
    }
  }, 60000);

  it("auto-stops at max_seconds so a forgotten recording cannot fill the disk", async () => {
    if (!isMac) return;
    const caps = await sr.capabilities();
    if (!caps.success || !caps.available) return;

    const out = tmpOut();
    const started = await sr.start({ output_path: out, max_seconds: 1, fps: 10 });
    expect(started.success).toBe(true);
    // max_seconds + 1.5s guard timer, allow generous slack for encode finalize
    await new Promise((r) => setTimeout(r, 5000));
    const after = await sr.status();
    expect(after.running).toBe(false);
    expect(fs.existsSync(out)).toBe(true);
    try {
      fs.unlinkSync(out);
    } catch {
      /* non-fatal: temp cleanup */
    }
  }, 40000);
});

describe("record_screen — registry wiring", () => {
  it("is declared in the tool catalog with an action enum", () => {
    const { getToolDefinitions } = require("../../tool-handlers/tool-definitions.js");
    const def = getToolDefinitions().find((t) => t.function?.name === "record_screen");
    expect(def).toBeTruthy();
    const props = def.function.parameters.properties;
    expect(props.action.enum).toEqual(["start", "stop", "status", "capabilities"]);
    expect(props.max_seconds).toBeTruthy();
  });

  it("is enabled by default alongside watch_screen", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/tool-handlers/tool-enabled-set.js"), "utf8");
    expect(src).toMatch(/"record_screen"/);
  });
});

// [guard-drift re-anchor 2026-12-19] src/tool-handlers/tool-enabled-set.js touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.
