/**
 * edit_media trim dead-store regression — [TOOLHA-01b 2026-11-08]
 *
 * Bug class this guards against:
 *   creative-media-edit-family.js `case "trim"` contained the FIX(TOOLHA-01)
 *   ternary (convert -to → explicit -t duration, input-seek safe) IMMEDIATELY
 *   followed by an unconditional duplicate `cmd = ... -to ...` assignment that
 *   overwrote it. The fix was dead from day one: trim(10,20) kept cutting
 *   10s→30s (reset-timeline bug). Found during the 0%-success handler audit
 *   (edit_media 0/3 in telemetry-baselines-2026-11-08.md).
 *
 * Locks two layers:
 *   1. BEHAVIOUR — captured execSync cmd uses `-t <duration>` when both times
 *      parse and end > start; falls back to legacy `-to` otherwise.
 *   2. SOURCE — the standalone dead assignment line must not reappear.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import cp from "child_process";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const require2 = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FAMILY_PATH = path.join(__dirname, "..", "..", "tool-handlers", "creative-media-edit-family.js");

async function runTrim(args) {
  const cmds = [];
  const Fake = function () {};
  Fake.prototype._outputDir = () => os.tmpdir();
  Fake.prototype._notifyFileSaved = async () => {};
  const realExecSync = cp.execSync;
  cp.execSync = (cmd) => {
    cmds.push(cmd);
    if (/which ffmpeg|where ffmpeg/.test(cmd)) return "/usr/local/bin/ffmpeg\n";
    return "";
  };
  try {
    require2(FAMILY_PATH).applyMediaEditFamily(Fake);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trimfix-"));
    const input = path.join(dir, "clip.mp4");
    const output = path.join(dir, "clip_trimmed.mp4");
    fs.writeFileSync(input, "x");
    fs.writeFileSync(output, ""); // execSync mocked; pre-seed for existsSync
    const res = await new Fake()._editMedia({
      input_path: input,
      output_path: output,
      ...args,
    });
    const editCmd = cmds.filter((c) => !/which ffmpeg|where ffmpeg/.test(c)).pop();
    return { res, cmd: editCmd, dir };
  } finally {
    cp.execSync = realExecSync;
  }
}

describe("edit_media trim — TOOLHA-01b dead-store regression", () => {
  it("numeric times 10→20 uses explicit -t 10.000 duration, NOT buggy -to", async () => {
    const { res, cmd, dir } = await runTrim({ operation: "trim", start_time: "10", end_time: "20" });
    try {
      expect(res.success).toBe(true);
      expect(cmd).toBeTruthy();
      expect(cmd).toMatch(/-ss "10" -i .* -t 10\.000/);
      expect(cmd).not.toMatch(/-to "20"/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("HH:MM:SS times 00:00:10→00:00:20 also resolves to -t 10.000", async () => {
    const { res, cmd, dir } = await runTrim({
      operation: "trim",
      start_time: "00:00:10",
      end_time: "00:00:20",
    });
    try {
      expect(res.success).toBe(true);
      expect(cmd).toMatch(/-t 10\.000/);
      expect(cmd).not.toMatch(/-to "00:00:20"/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("unparseable end_time falls back to legacy -to variant (no crash)", async () => {
    const { res, cmd, dir } = await runTrim({ operation: "trim", start_time: "10", end_time: "abc" });
    try {
      expect(res.success).toBe(true);
      expect(cmd).toMatch(/-to "abc"/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("SOURCE GUARD: standalone dead `-to` assignment after the ternary must not reappear", () => {
    const src = fs.readFileSync(FAMILY_PATH, "utf8");
    const deadStore = src.match(/^\s*cmd = `.*-ss "\$\{start_time\}" -i "\$\{input_path\}" -to "\$\{end_time\}".*`;$/m);
    expect(deadStore).toBeNull();
  });
});
