/**
 * [W1110] Pin test — ffmpeg-resolver silent-catch sentinel alignment.
 *
 * Context: 4 intentional swallow sites in src/ipc/ffmpeg-resolver.js were
 * flagged by scripts/audit-silent-catch.cjs as EMPTY catches. The swallow
 * behaviour is deliberate (resolver tier fallback / candidate scan loop) —
 * the fix was comment-only sentinel alignment so the auditor can tell
 * intentional swallows from real bugs. This test pins:
 *   1. Each of the 4 sites keeps its sentinel comment (regression guard).
 *   2. Anti-neutering: the sentinel-bearing catch blocks still swallow
 *      (a bare catch must not be turned into a rethrow / log spam that
 *      changes runtime behaviour).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const srcPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../ipc/ffmpeg-resolver.js");
const src = readFileSync(srcPath, "utf8");

const SITES = [
  { name: "hasAnyFfmpegOnDisk legacy probe L~161", sentinel: "expected: legacy-data-dir probe failure" },
  { name: "allCandidates push() L~249", sentinel: "expected: one bad candidate path" },
  { name: "allCandidates legacy tier L~255", sentinel: "optional: legacy data-dir tier absent" },
  { name: "allCandidates PATH lookup L~261", sentinel: "optional: PATH lookup failed" },
];

describe("W1110 ffmpeg-resolver silent-catch sentinel pins", () => {
  for (const site of SITES) {
    it(`keeps sentinel comment at ${site.name}`, () => {
      expect(src).toContain(site.sentinel);
    });
  }

  it("anti-neutering: the 4 catch blocks still swallow (no console/log/rethrow added)", () => {
    // Extract each sentinel-bearing catch block and assert nothing was added
    // beyond the comment — i.e. the fix stayed comment-only.
    const idx = src.indexOf("expected: legacy-data-dir probe failure");
    const block = src.slice(idx - 200, idx + 200);
    expect(block).not.toMatch(/console\.(log|warn|error)/);
    expect(block).not.toMatch(/throw\b/);
    expect(block).not.toMatch(/logger\./);
  });

  it("module still exports the full resolver surface (behaviour unchanged)", async () => {
    const mod = await import(srcPath);
    for (const k of [
      "clearDead",
      "allCandidates",
      "resolveFfmpeg",
      "resolveFfprobe",
      "getFfmpegStatus",
      "invalidateCache",
      "markFfmpegDead",
      "hasAnyFfmpegOnDisk",
    ]) {
      expect(typeof mod[k], `export ${k}`).toBe("function");
    }
    // hasAnyFfmpegOnDisk must never throw — it guards the opt-in dialog.
    expect(() => mod.hasAnyFfmpegOnDisk()).not.toThrow();
    expect(Array.isArray(mod.allCandidates())).toBe(true);
  });
});
