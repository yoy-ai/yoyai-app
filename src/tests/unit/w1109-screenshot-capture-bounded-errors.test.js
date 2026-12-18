/**
 * W1109 §5 pin — screenshot-capture-engine.js failure trail.
 *
 * Pre-fix: six degradation points in the screenshot capture engine failed with an
 * EMPTY catch, so a "screenshot is black / wrong resolution / wrong region"
 * report had zero log evidence behind it:
 *   L17  logger bootstrap      -> console fallback, invisible
 *   L116 _detectLogicalScreen  -> Electron Display probe, invisible
 *   L153 _detectLogicalScreen  -> system_profiler probe, invisible
 *   L256 _captureFullNative    -> thumbnail scale probe, invisible (kept defaults)
 *   L394 _captureScreenFrameSilent -> frame dir create, invisible
 *   L414 _captureScreenFrameSilent -> nut temp file cleanup, invisible
 *
 * All six are EXPECTED-path failures (headless host, non-Electron process, dir
 * already exists, temp file gone). The fix is a bounded one-line-per-code trail:
 * identity only (`err.code || err.name`), never `err.message`, which can carry
 * the user's absolute paths — and never a throw, because a failing trail must
 * not break a capture that would otherwise succeed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";
import { createRequire } from "module";
import { countMatches } from "../helpers/source-pin.js";

const require_ = createRequire(import.meta.url);
const ROOT = process.cwd();
const REL = "src/tool-handlers/screenshot-capture-engine.js";
const SRC = fs.readFileSync(path.join(ROOT, REL), "utf8");

const CODES = [
  "electron_display_probe",
  "system_profiler_probe",
  "thumbnail_scale_probe",
  "frame_dir_create",
  "nut_tmp_cleanup",
];

function freshMixin() {
  const abs = path.join(ROOT, REL);
  delete require_.cache[abs];
  return require_(abs);
}

describe("screenshot-capture-engine — static wiring", () => {
  it("has zero empty catch blocks left in the file", () => {
    expect(countMatches(SRC, /catch\s*\([^)]*\)\s*\{\s*\}/g)).toBe(0);
  });

  it("notes every one of the 5 probe failure codes", () => {
    for (const code of CODES) {
      expect(SRC, `missing trail for ${code}`).toContain(`logError("${code}"`);
    }
    expect(countMatches(SRC, /logError\("/g)).toBe(CODES.length);
  });

  it("never puts err.message into the trail (path leak)", () => {
    const fn = SRC.slice(SRC.indexOf("function logError"), SRC.indexOf("function applyScreenshotCaptureEngineMixin"));
    expect(fn).not.toMatch(/\.message/);
    expect(fn).toMatch(/err\.code \|\| err\.name/);
  });

  it("bounds the trail (one line per code, hard cap)", () => {
    const fn = SRC.slice(SRC.indexOf("function logError"), SRC.indexOf("function applyScreenshotCaptureEngineMixin"));
    expect(fn).toMatch(/_SHOT_FAIL_SEEN\.has\(code\)/);
    expect(fn).toMatch(/_SHOT_FAIL_MAX/);
  });
});

describe("screenshot-capture-engine — runtime dedupe + redaction + never-throw", () => {
  let logger, warnSpy, ctx;

  function makeCtx(mixin) {
    class Fake {}
    mixin.applyScreenshotCaptureEngineMixin(Fake);
    const inst = new Fake();
    inst._nativeScreenCapture = async () => ({ success: false, error: "stub-native" });
    inst._describeEmptyScreenSources = async (e) => `no sources: ${e}`;
    return inst;
  }

  beforeEach(() => {
    logger = require_(path.join(ROOT, "src/runtime/logger.js"));
    warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
    ctx = makeCtx(freshMixin());
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it("trails the Electron display probe instead of swallowing it", async () => {
    const r = await ctx._detectLogicalScreen();
    expect(r === null || typeof r === "object").toBe(true);
    const lines = warnSpy.mock.calls.map((c) => String(c[0]));
    const hit = lines.find((l) => l.includes("electron_display_probe"));
    expect(hit, `no trail line; got: ${JSON.stringify(lines)}`).toBeTruthy();
    expect(hit).toMatch(/^\[screenshot_capture\] degraded: electron_display_probe \(.+\)$/);
    expect(hit).not.toContain("/Users/");
  });

  it("emits one line per code, not one per call", async () => {
    await ctx._detectLogicalScreen();
    await ctx._detectLogicalScreen();
    await ctx._detectLogicalScreen();
    const n = warnSpy.mock.calls.filter((c) => String(c[0]).includes("electron_display_probe")).length;
    expect(n).toBe(1);
  });

  it("does not leak the user's absolute path into the trail", async () => {
    const boom = () => {
      const e = new Error("SECRET /Users/boss/private/shot.png");
      e.code = "ENOENT";
      throw e;
    };
    const orig = fs.writeFileSync;
    fs.writeFileSync = boom;
    try {
      await ctx._captureScreenFrameSilent(path.join("/tmp", "w1109-shot-pin.png"));
    } finally {
      fs.writeFileSync = orig;
    }
    const all = warnSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(all).not.toContain("/Users/boss");
    expect(all).not.toContain("SECRET");
  });

  it("survives a logger that throws — the capture path never dies", async () => {
    warnSpy.mockImplementation(() => {
      throw new Error("logger exploded");
    });
    const c2 = makeCtx(freshMixin());
    let threw = null;
    try {
      await c2._detectLogicalScreen();
    } catch (e) {
      threw = e;
    }
    expect(threw).toBe(null);
  });

  it("keeps _captureScreenFrameSilent from throwing when the dir cannot be made", async () => {
    const origMkdir = fs.mkdirSync;
    fs.mkdirSync = () => {
      const e = new Error("SECRET /Users/boss/nope");
      e.code = "EACCES";
      throw e;
    };
    let res;
    try {
      res = await ctx._captureScreenFrameSilent(path.join("/tmp", "w1109-shot-dir.png"));
    } finally {
      fs.mkdirSync = origMkdir;
    }
    expect(res).toBeTruthy();
    expect(res.success).toBe(false);
    const lines = warnSpy.mock.calls.map((c) => String(c[0]));
    const hit = lines.find((l) => l.includes("frame_dir_create"));
    expect(hit, `expected frame_dir_create trail; got ${JSON.stringify(lines)}`).toBeTruthy();
    expect(hit).not.toContain("/Users/boss");
  });
});
