/**
 * W1109 §5 pin — creative-media-edit-family.js failure trail.
 *
 * Pre-fix (#1542): all 8 degradation points in `_editMedia` failed invisibly;
 * #2077 (W1113) then merged the four per-case probes into two single owners,
 * leaving 6 trail codes (see CODES below).
 *
 * These are expected-path failures (no libass, unpackaged resources dir), so the
 * fix is a bounded one-line-per-code trail — identity only, never err.message
 * (which can carry the user's absolute file paths).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import cp from "child_process";
import { createRequire } from "module";

const require_ = createRequire(import.meta.url);
const ROOT = process.cwd();
const REL = "src/tool-handlers/creative-media-edit-family.js";
const SRC = fs.readFileSync(path.join(ROOT, REL), "utf8");

// [2026-11-14 re-pin] #2077 (W1113) collapsed the four per-case probe
// copy-pastes into two single owners (ffmpegHasFilter/probeMedia), so the
// trail is now 6 codes. See r117 G1b/G8b re-pins for the same sanction.
const CODES = [
  "ffmpeg_probe",
  "ffmpeg_filter_probe",
  "media_probe",
  "whisper_resources_dir",
  "stt_language_mapper",
  "wav_cleanup",
];

describe("creative-media-edit-family — static wiring", () => {
  it("has zero empty catch blocks left in the file", () => {
    expect(SRC.match(/catch\s*\([^)]*\)\s*\{\s*\}/g) || []).toHaveLength(0);
  });

  it("notes every one of the 8 failure codes", () => {
    for (const code of CODES) {
      expect(SRC, `missing trail for ${code}`).toContain(`logError("${code}"`);
    }
    const calls = SRC.match(/logError\("/g) || [];
    expect(calls).toHaveLength(CODES.length);
  });

  it("never puts err.message into the trail (path/token leak)", () => {
    // slice ends at the first post-logError helper (#2077): probeMedia LEGITIMATELY
    // reads e.stderr||e.message (it returns probe output, not a log trail).
    const fn = SRC.slice(SRC.indexOf("function logError"), SRC.indexOf("const _FFMPEG_FILTERS"));
    expect(fn).not.toMatch(/\.message/);
    expect(fn).toMatch(/err\.code \|\| err\.name/);
  });
});

describe("creative-media-edit-family — runtime dedupe + redaction", () => {
  let logger, warnSpy, origExecSync, origExecFileSync, origExists;

  beforeEach(() => {
    vi.resetModules();
    logger = require_(path.join(ROOT, "src/runtime/logger.js"));
    warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
    origExecSync = cp.execSync;
    origExecFileSync = cp.execFileSync;
    origExists = fs.existsSync;
    const boom = () => {
      const e = new Error("SECRET /Users/boss/private/abs/path.mp4");
      e.code = "ENOENT";
      throw e;
    };
    cp.execSync = boom;
    cp.execFileSync = boom;
    fs.existsSync = (p) => (String(p).includes("fake-input") ? true : origExists(p));
  });

  afterEach(() => {
    cp.execSync = origExecSync;
    cp.execFileSync = origExecFileSync;
    fs.existsSync = origExists;
    warnSpy.mockRestore();
  });

  function makeExecutor() {
    const famPath = path.join(ROOT, REL);
    delete require_.cache[famPath];
    const { applyMediaEditFamily } = require_(famPath);
    function FakeExecutor() {}
    applyMediaEditFamily(FakeExecutor);
    const inst = new FakeExecutor();
    inst._outputDir = () => os.tmpdir();
    inst._notifyFileSaved = async () => {};
    return inst;
  }

  it("logs one deduped line per code and never leaks err.message", async () => {
    const inst = makeExecutor();
    for (let i = 0; i < 3; i += 1) {
      const r = await inst._editMedia({ operation: "fade", input_path: "/tmp/fake-input.mp4" });
      expect(r.success).toBe(false); // real ffmpeg failure still surfaces to caller
    }

    const lines = warnSpy.mock.calls.map((c) => String(c[0]));
    const ffmpegLines = lines.filter((l) => l.includes("ffmpeg_probe"));
    expect(ffmpegLines).toHaveLength(1); // 3 runs -> 1 line
    expect(lines.some((l) => l.includes("media_probe"))).toBe(true);
    for (const l of lines) {
      expect(l).not.toContain("SECRET");
      expect(l).not.toContain("/Users/boss");
    }
    expect(lines.every((l) => /\[edit_media\] degraded: [a-z_]+ \((ENOENT|Error|unknown)\)/.test(l))).toBe(true);
  });

  it("a throwing logger cannot kill the edit (honest counter path)", async () => {
    warnSpy.mockImplementation(() => {
      throw new Error("logger exploded");
    });
    const inst = makeExecutor();
    const r = await inst._editMedia({ operation: "fade", input_path: "/tmp/fake-input.mp4" });
    expect(r.success).toBe(false);
    expect(String(r.error)).toContain("edit_media error");
  });
});
