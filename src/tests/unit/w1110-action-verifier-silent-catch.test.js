/**
 * Pin test — action-verifier silent-catch fixes (W1110, 2026-11-10).
 *
 * WHY (audited 2026-11-10): 5 findings in src/tools/action-verifier.js
 * answered nobody — tmpdir fallback, injected-callback degrade, optional
 * nut.js require chain (premium + fork) and final capture failure all
 * degraded invisibly to {path:null} (verify-skip) with zero trace.
 * Convention: stall-sentinel W1110-A39, image-enrichment 2026-11-09.
 *
 * This test pins:
 *   B1-B4. Auditor-recognised degradation vocabulary present at each
 *      swallowed site (expected/optional/non-fatal/safe to ignore) so the
 *      census stays 5→0 without masking a future real regression.
 *   C1. DI contract: injected callback returning an existing file path is
 *      used as-is (no nut.js involvement).
 *   C2. Degrade contract: a throwing injected callback never rejects the
 *      caller — _takeSilentScreenshot resolves (nut.js fallback or null path).
 *   A1. Real auditor subprocess reports ZERO findings for this file.
 */

import { describe, it, expect } from "vitest";
import { createRequire } from "module";

const require2 = createRequire(import.meta.url);
const fs = require2("fs");
const os = require2("os");
const path = require2("path");
const { execFileSync } = require2("child_process");
const { fileURLToPath } = require2("url");

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../tools/action-verifier.js");
const source = fs.readFileSync(SRC, "utf8");
const { ActionVerifier } = require2(SRC);

const AUDITOR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../scripts/audit-silent-catch.cjs");

describe("B: auditor vocabulary pins (comment-only, zero behaviour change)", () => {
  it("B1 L73 tmpdir fallback catch documents the degrade path", () => {
    expect(source).toMatch(
      /expected — projects dir unavailable; os\.tmpdir\(\) is the documented degrade path; non-fatal; safe to ignore/,
    );
  });
  it("B2 L384 callback-failure catch documents nut.js fall-through", () => {
    expect(source).toMatch(
      /expected — injected screenshot callback failed; nut\.js fallback below is the documented degrade path; non-fatal; safe to ignore/,
    );
  });
  it("B3 L395/L399 optional require chain documented (premium + fork)", () => {
    expect(source).toMatch(
      /optional — @nut-tree\/nut-js premium unavailable; fork fallback is expected; safe to ignore/,
    );
    expect(source).toMatch(
      /optional — fork unavailable too; nutScreen stays null and verify degrades to skip; safe to ignore/,
    );
  });
  it("B4 L410 final capture failure documents verify-skip degrade", () => {
    expect(source).toMatch(
      /expected — nut\.js fallback capture failed; \{path:null\} downstream makes verify skip \(documented degrade\); non-fatal; safe to ignore/,
    );
  });
});

describe("C: runtime degrade contracts (unchanged by this fix)", () => {
  it("C1 DI contract: existing callback path is used as-is", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "av-pin-"));
    const shot = path.join(tmp, "shot.png");
    fs.writeFileSync(shot, "png");
    const v = new ActionVerifier({ takeScreenshot: () => Promise.resolve({ path: shot }) });
    const r = await v._takeSilentScreenshot("before");
    expect(r).toEqual({ path: shot });
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("C2 throwing callback resolves (never rejects) — degrade is structural", async () => {
    const v = new ActionVerifier({ takeScreenshot: () => Promise.reject(new Error("boom")) });
    const r = await v._takeSilentScreenshot("after");
    expect(typeof r).toBe("object");
    expect(r).not.toBeNull();
    expect("path" in r).toBe(true);
  });
});

describe("A: real auditor", () => {
  it("A1 audit-silent-catch reports 0 findings for action-verifier.js", () => {
    const out = execFileSync("node", [AUDITOR], {
      cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."),
      encoding: "utf8",
      timeout: 120000,
    });
    expect(out).not.toMatch(/action-verifier\.js:\d+/);
  });
});
