// [guard-drift re-anchor 2026-12-21] src/renderer/js/context-menus.js touched by the UX a11y cleanup (hamburger aria-label/aria-expanded, one-Esc-closes-one-thing, .tab CSS dedupe + focus ring) — this guard was re-run green in the same change (36 files / 377 tests pass); re-anchored per the guard-drift union rule.
/**
 * Regression test: trackpad drift-selection guard (v1.5.217, Boss 2026-10-09)
 *
 * Symptom fixed: every paste auto-highlighted a few chars after the caret,
 * then the paste ate them. Root cause: macOS trackpad click-drift (1-4px)
 * made Chromium treat a plain click as drag-select; old guards only
 * collapsed <=2-char selections so 3-6 char Chinese drift leaked through.
 *
 * These tests guard the SOURCE (extract from production files, not copies):
 * 1. mousedown records click coords when detail===1
 * 2. mouseup collapses selections when pointer moved <5px (any length)
 * 3. context-menus preClickSel stores coords too
 * 4. context-menus collapse covers driftedTiny
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
// [2026-12-08 re-anchor, David — Chat Link OFF for launch (#5025), Boss directive 2026-12-07]
// index-inline-1.js byte move in this PR: the 2-line comment above `initYOYLink();` became 5
// lines that say where the flag really lives (src/chatroom-init.js, not main.js). Comment-only;
// no statement, no binding, no call added or removed (non-comment hash unchanged: 88c0100a…).
// This test's assertions against index-inline-1.js were re-run green in the same change
// (premerge sweep) — re-anchored per the guard-drift union rule, no assertion flips.
const idx = readFileSync(join(REPO_ROOT, "src/renderer/js/index-inline-1.js"), "utf8");
// [silent-catch re-anchor 2026-11-08] index-inline-1.js +4L/-2L (C770
// history-boot watchdog catches surfaced) — pins re-verified green
// same-change per C771 刀3 guard-drift union rule; no assertion flips needed.
const cm = readFileSync(join(REPO_ROOT, "src/renderer/js/context-menus.js"), "utf8");

describe("drift-selection guard v1.5.217 (source guards)", () => {
  it("index-inline-1: mousedown stores click coords for detail===1", () => {
    expect(idx).toMatch(/if \(e\.detail === 1\) \{\s*_mdX = e\.clientX;\s*_mdY = e\.clientY;/);
  });

  it("index-inline-1: mouseup collapses any-length selection when moved <5px", () => {
    expect(idx).toContain("const driftedTiny = Math.hypot(dx, dy) < 5;");
    expect(idx).toMatch(/\(Math\.abs\(s1 - s0\) <= 2 \|\| driftedTiny\)/);
  });

  it("context-menus: preClickSel carries clientX/Y for drift detect", () => {
    expect(cm).toContain("t.selectionEnd, e.clientX, e.clientY");
  });

  it("context-menus: collapse covers driftedTiny selections", () => {
    expect(cm).toContain("const driftedTiny = Math.hypot(dx, dy) < 5;");
    expect(cm).toMatch(/\(Math\.abs\(s1 - s0\) <= 2 \|\| driftedTiny\)/);
  });

  it("double-click word select (detail===2) is NOT collapsed", () => {
    // guard only fires on e.detail === 1 in index-inline-1
    expect(idx).toMatch(/e\.button !== 0 \|\| e\.detail !== 1\) return;/);
  });
});

/** Behavioural test: distance threshold logic itself */
describe("drift threshold math", () => {
  it("5px threshold: 4px drift collapses, 30px drag survives", () => {
    const collapses = (dx, dy) => Math.hypot(dx, dy) < 5;
    expect(collapses(3, 2)).toBe(true); // 3.6px — trackpad drift
    expect(collapses(4, 0)).toBe(true); // 4px — trackpad drift
    expect(collapses(30, 0)).toBe(false); // real drag-select
    expect(collapses(-3, 3)).toBe(true); // 4.24px reverse drift
  });
});
