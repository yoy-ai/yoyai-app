/**
 * Regression guard: create_diagram / Mermaid temp-PNG lifecycle.
 *
 * The bug this pins down (introduced 2026-09-25 in 35b7af49, "temp-file hygiene"):
 *   writeTempAndRun() deleted its tmpOut PNG inside a `finally` block. `finally`
 *   runs BEFORE the caller receives the return value, so the caller's
 *   fs.copyFileSync(result.outputPath, ...) always hit ENOENT.
 *
 *   Net effect: create_diagram failed 100% of the time with a "temp PNG gone"
 *   style error, even though mmdc had rendered a perfectly good PNG and
 *   result.outputBase64 was fully populated.
 *
 * Two independent guards:
 *   1. STATIC  - the source must never re-introduce an unlink of tmpOut.
 *   2. RUNTIME - the returned outputPath must STILL EXIST after return,
 *                and the caller-side copy contract must succeed.
 */

import { describe, it, expect } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../..");
const APPCTRL_SRC = path.join(repoRoot, "src/yoy-app-control/index.js");

const MMDC = ["/opt/homebrew/bin/mmdc", "/usr/local/bin/mmdc"].find((p) => fs.existsSync(p));

describe("create_diagram temp PNG lifecycle", () => {
  it("STATIC: writeTempAndRun must not unlink tmpOut (caller owns cleanup)", () => {
    const src = fs.readFileSync(APPCTRL_SRC, "utf8");
    expect(src).not.toMatch(/unlinkSync\(\s*tmpOut\s*\)/);
  });

  it.runIf(MMDC)(
    "RUNTIME: outputPath still exists after writeTempAndRun returns",
    { timeout: 60000 }, // [2026-11-07 flake-hardening] mmdc = headless chromium; cold launch under parallel-suite load exceeds the default 15s
    async () => {
      const mod = await import("../../yoy-app-control/index.js");
      const writeTempAndRun = mod.writeTempAndRun || (mod.default && mod.default.writeTempAndRun);
      expect(typeof writeTempAndRun).toBe("function");

      const outFile = path.join(os.tmpdir(), `guard_${Date.now()}.png`);
      const res = await writeTempAndRun(
        "graph LR\n  A[Block] --> B[Leak]\n",
        "mmd",
        MMDC,
        "-i {IN} -o {OUT} -w 1400 --scale 1.5 --backgroundColor white",
        30000,
      );

      try {
        expect(res.ok).toBe(true);
        expect(res.outputPath).toBeTruthy();
        // THE regression assertion: the temp PNG must survive the return.
        expect(fs.existsSync(res.outputPath)).toBe(true);
        // And the caller-side contract (_createDiagram) must work.
        fs.copyFileSync(res.outputPath, outFile);
        expect(fs.existsSync(outFile)).toBe(true);
        expect(fs.statSync(outFile).size).toBeGreaterThan(500);
      } finally {
        // ONE owner for temp cleanup. These were two separate bare `catch {}`
        // blocks — two mechanisms for one job, and a non-ENOENT failure
        // (EACCES/EBUSY) would vanish silently. Logged once, bounded: no
        // retry, no probe.
        for (const f of [outFile, res.outputPath]) {
          try {
            fs.unlinkSync(f);
          } catch (e) {
            if (e?.code !== "ENOENT") {
              console.warn(`[mermaid-tempout-guard] cleanup failed (${e?.code}) ${path.basename(f)}`);
            }
          }
        }
      }
    },
  );
});
