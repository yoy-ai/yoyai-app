/**
 * W1110-A107 pin: creative-media-av-family.js silent-catch sentinel fix (L10/31-32/411-412; re-pinned 2026-11-16 after download band moved into _avDownloadToLocal helper)
 * 3 findings (1 SILENT + 1 SILENT + 1 EMPTY) -> 0, comment-only, on-vocabulary sentinels.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const SRC = readFileSync(new URL("../../../src/tool-handlers/creative-media-av-family.js", import.meta.url), "utf8");
const LINES = SRC.split("\n");

describe("W1110-A107 creative-media-av-family sentinel pins", () => {
  it("A107-0: file surface — 479-line split (478 newline-terminated), applyCreativeMediaAvFamily export intact", () => {
    expect(LINES.length).toBe(478); // wc -l = 477, split('\n') = 478 with trailing newline
    expect(SRC).toContain("module.exports = { applyCreativeMediaAvFamily }");
  });

  it("A107-1: L10 logger require catch has on-vocab sentinel (optional + best-effort)", () => {
    const line = LINES[9]; // 0-based index for line 10
    expect(line).toMatch(/catch\(e\) \{ \/\*/);
    expect(line).toMatch(/optional|best-effort/);
  });

  it("A107-2: L31-32 _avDownloadToLocal catch has best-effort sentinel (re-pinned 2026-11-16: band moved into helper)", () => {
    const catchLine = LINES[30]; // line 31
    const commentLine = LINES[31]; // line 32
    expect(catchLine).toMatch(/catch \((?:e|dlErr)\)/);
    expect(commentLine).toMatch(/best-effort/);
    expect(commentLine).toMatch(/localPath = null|optional/);
  });

  it("A107-3: L411 markFailed catch has cleanup + non-fatal sentinel", () => {
    const line = LINES[411]; // 0-based index for line 412 (re-pinned 2026-11-16: +1 after helper header)
    expect(LINES[410]).toMatch(/markFailed\(_mgKey/); // line 411
    expect(line).toMatch(/catch \(_\) \{ \/\*/);
    expect(line).toMatch(/cleanup|non-fatal/);
  });

  it("A107-4: zero bare catch {} remains in file (regression guard)", () => {
    const bare = SRC.match(/catch\s*\(_?\w*\)\s*\{\s*\}/g) || [];
    expect(bare.length).toBe(0);
  });

  it('A107-5: off-vocab sentinel "non-critical" never returns', () => {
    expect(SRC).not.toMatch(/non-critical(?!:)/);
  });
});
