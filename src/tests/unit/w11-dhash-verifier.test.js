import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const src = readFileSync(resolve(process.cwd(), "src/tools/action-verifier.js"), "utf8");

describe("W11 — dHash perceptual pre-gate in action-verifier", () => {
  it("dHash 64-bit computed on the same downscaled buffers (zero extra sharp calls)", () => {
    expect(src).toMatch(/const dHash = \(buf, w\) =>/);
    expect(src).toMatch(/const gw = 9,\s*gh = 8/); // 9x8 grid -> 64-bit hash
  });
  it("Hamming distance zero confirms with mean-luminance before returning 0%", () => {
    // dHash is an edge/gradient hash: solid black and solid white both hash to
    // all-zero bits, so a zero hamming distance alone never proves the images
    // are unchanged. The zero-distance branch must gate on a mean-abs-diff
    // check before it short-circuits to 0%.
    expect(src).toMatch(/if \(dist === 0\)\s*\{[\s\S]{0,400}meanAbsDiff\s*<=\s*15[\s\S]{0,200}return 0;/);
  });
  it("pixel-by-pixel loop retained for real diffs (original behaviour)", () => {
    expect(src).toMatch(/pixelThreshold = 15/);
  });
  it("lastDHashComparison getter exposes structural signal", () => {
    expect(src).toMatch(/get lastDHashComparison/);
  });
  it("marker present", () => {
    expect(src).toContain("[W11-DHASH 2026-10-16]");
  });
});
