/**
 * [W1109-STT 2026-11-09] Pin test — stt-local-transcribe.js silent-catch trail.
 *
 * Why this exists: Boss-reported recurring "voice input just stops working"
 * with NOTHING in the log. That module swallowed 24 errors silently. This pin
 * makes the trail impossible to regress without a red test:
 *   1. the audit census must stay at ZERO findings for this file
 *   2. every degraded path must call reportError(<code>, err) with a real code
 *   3. logging can never throw into a transcribe run (_sttWarn is guarded)
 *   4. temp-file cleanup is centralised (_sttUnlink) — one audited catch
 *   5. the trail is BOUNDED (once per code, hard cap) and never logs err.message
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const SRC = path.join(ROOT, "src/ipc/stt-local-transcribe.js");
const src = fs.readFileSync(SRC, "utf8");

// The 8 genuine degradations that used to be invisible.
const REQUIRED_CODES = [
  "resolver_ondisk_probe",
  "noengine_diag",
  "model_path_probe",
  "model_progress_send",
  "lang_mapper",
  "lang_mapper_alt",
  "cpu_count",
  "whisper_flag_probe",
];

describe("W1109-STT stt-local-transcribe silent-catch trail", () => {
  it("audit census reports ZERO findings for this file", () => {
    const out = execFileSync("node", [path.join(ROOT, "scripts/audit-silent-catch.cjs")], {
      timeout: 120000,
      cwd: ROOT,
      encoding: "utf8",
    });
    const hits = out.split("\n").filter((l) => l.includes("stt-local-transcribe.js"));
    expect(hits).toEqual([]);
  });

  it("defines the three trail primitives exactly once each", () => {
    expect(src.match(/function _sttWarn\(/g) || []).toHaveLength(1);
    expect(src.match(/function reportError\(/g) || []).toHaveLength(1);
    expect(src.match(/function _sttUnlink\(/g) || []).toHaveLength(1);
  });

  it("every degraded path calls reportError with a stable code", () => {
    for (const code of REQUIRED_CODES) {
      // [debt beat 2026-11-16] PR #3203 folded the duplicated mapper catches into one
      // owner — _mapLangCode(lang, tag) reports with the tag AS the stable code.
      // Pin moved with the mechanism; codes and the bounded trail are unchanged.
      expect(src, `missing degrade trail for: ${code}`).toContain(`"${code}"`);
    }
    expect(src, "parametrised mapper trail owner must exist").toContain("function _mapLangCode(");
    expect(src.match(/reportError\(tag, _e\)/g) || []).toHaveLength(1); // ONE bounded trail call
  });

  it("logging can never throw into a transcribe run", () => {
    // exactly ONE raw logger.warn call site, and it lives inside _sttWarn's guard
    expect(src.match(/require\("\.\.\/runtime\/logger"\)\.warn\(/g) || []).toHaveLength(1);
    const started = src.indexOf("function _sttWarn(");
    const body = src.slice(started, src.indexOf("function reportError("));
    expect(body).toContain('require("../runtime/logger").warn(text)');
    expect(body).toMatch(/catch \(_l\) \{/);
  });

  it("temp-file cleanup is centralised — one audited catch, not five", () => {
    // [re-pin #3516 2026-11-17] the unlink owner moved fs.unlinkSync -> boundary.remove inside
    // _fsUnlink (same-PR re-pin doctrine, cf. #3538/#3550). Invariant unchanged: ONE unlink
    // mechanism (the boundary owner), zero raw fs calls, all tmp paths funnel through _sttUnlink.
    expect(src.match(/unlinkSync\(/g) || []).toHaveLength(0);
    expect(src.match(/boundary\.remove\(/g) || []).toHaveLength(1);
    expect(src).toContain("_fsUnlink(p)");
    for (const p of ["txtPath", "inputPath", "wavPath"]) {
      expect(src).toContain(`_sttUnlink(${p})`);
    }
  });

  it("the trail is BOUNDED and never leaks err.message", () => {
    const started = src.indexOf("function reportError(");
    const body = src.slice(started, src.indexOf("function _sttUnlink("));
    // once-per-code + hard process cap
    expect(body).toContain("_sttDegradedCodes.has(code)");
    expect(body).toContain("STT_DEGRADE_CODE_CAP");
    expect(src).toMatch(/const STT_DEGRADE_CODE_CAP = 12;/);
    // redaction: only code/name, never message (message carries recording paths)
    expect(body).toContain("err.code || err.name");
    expect(body).not.toMatch(/err\.message|\?\.message/);
  });

  it("refuses to regress to an empty catch in this file", () => {
    expect(src).not.toMatch(/catch\s*\([^)]*\)\s*\{\s*\}/);
  });
});
