/**
 * W1110-A106 pin: ai-engine-handlers.js silent-catch sentinel fix (L29/34/228)
 * 3 EMPTY catch -> 0, comment-only, on-vocabulary sentinels.
 *
 * PROVENANCE (re-anchored 2026-11-12, test-debt-71 C934):
 * - Born in 55dbee965 (#1698 W1110 silent-catch sweep) pinning L28/33/227 @252 lines.
 * - 9454c5e13 (#1763 p35 logger routing, 2026-11-11 20:03) prepended ONE line
 *   `const logger = require("../runtime/logger.js")` -> whole file shifted +1 line
 *   (253 lines, sentinels now L29/34/228). Catch bodies byte-identical, comment-only
 *   drift. Declared a forward amendment per the p35 precedent set for r72-window-init.
 * - STRENGTHENED vs original: new A106-6 pins the logger import itself, so any future
 *   un-routing or re-shift of the p35 line breaks loudly instead of silently drifting.
 * - RE-ANCHORED 2026-11-20 (debt row src::longfn::src/ipc/ai-engine-handlers.js::10):
 *   register() 241L split into 5 single-owner family registrars + 3 module helpers.
 *   Whole-file reflow 253 -> 281 lines; catch bodies byte-identical, comment-only
 *   drift (sentinels now L16/55/279). Declared forward amendment per the p35
 *   precedent and the same-PR re-point convention set by #4184.
 *
 *   [2026-11-25 19:45 re-anchor 281 -> 320 lines, sentinels 17/47/242 -> 16/55/279]
 *   Cause: #4692 (security) — the QR render path now reports `qrError` on its catch
 *   instead of silently answering success, which added the qr-source plumbing in this
 *   file. Content of every sentinel is unchanged; only their line positions moved, and
 *   biome put each `catch (_) {` and its comment on separate lines. The pins below now
 *   assert the CALL and the ACKNOWLEDGEMENT as a pair, so a formatter reflow can no
 *   longer masquerade as a semantic change — the same lesson the w1109 pin learned today.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const SRC = readFileSync(new URL("../../../src/ipc/ai-engine-handlers.js", import.meta.url), "utf8");
const LINES = SRC.split("\n");

describe("W1110-A106 ai-engine-handlers sentinel pins", () => {
  it("A106-0: file surface — 320 lines (post QR-source re-anchor), register() export intact", () => {
    expect(LINES.length).toBe(320);
    expect(SRC).toContain("module.exports = { register }");
  });

  it("A106-1: L16 kill-switch catch has on-vocab sentinel (optional + non-fatal)", () => {
    expect(LINES[15]).toMatch(/catch \(_\) \{/);
    expect(LINES[16]).toMatch(/optional.*non-fatal/);
  });

  it('A106-2: L55 removeHandler("set-ai-enabled") catch has expected-sentinel', () => {
    expect(LINES[53]).toMatch(/removeHandler\("set-ai-enabled"\)/);
    expect(LINES[54]).toMatch(/catch \(_\) \{/);
    expect(LINES[55]).toMatch(/expected/);
  });

  it('A106-3: L279 removeHandler("gateway-health") catch has expected-sentinel', () => {
    expect(LINES[277]).toMatch(/removeHandler\("gateway-health"\)/);
    expect(LINES[278]).toMatch(/catch \(_\) \{/);
    expect(LINES[279]).toMatch(/expected/);
  });

  it("A106-4: zero bare catch {} remains in file (regression guard)", () => {
    const bare = SRC.match(/catch\s*\(_?\)\s*\{\s*\}/g) || [];
    expect(bare.length).toBe(0);
  });

  it('A106-5: off-vocab sentinel "non-critical" never returns', () => {
    expect(SRC).not.toMatch(/non-critical(?!:)/);
  });

  it("A106-6: L1 p35 logger routing present (forward amendment guard)", () => {
    const line = LINES[0]; // 0-based index for line 1
    expect(line).toMatch(/require\("\.\.\/runtime\/logger(\.js)?"\)/);
  });
});
