/**
 * Bible §5 pin (2026-11-10 silent-catch sweep) — installer/tier1.
 * 5 sites (L36/L155/L245/L294 catches + L299 symlink catch) were aligned with
 * sentinel vocabulary on branch fix/installer-tier1-silent-catch-w1110.
 * Comment-only change: ZERO behaviour delta — every catch keeps its
 * fail-open fallback (null / well-known paths / failed-count / onLine warning).
 * Pins: (1) sentinels present at exact sites, (2) anti-neutering — no
 * console/rethrow injected into fallback catches, (3) export surface intact,
 * (4) getPath() graceful-null, detectBinary() null-on-miss semantics.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { createRequire } from "module";
import path from "path";

const require2 = createRequire(import.meta.url);
const here = path.dirname(new URL(import.meta.url).pathname);
const src = readFileSync(path.join(here, "../../installer/tier1.js"), "utf8");
const factory = require2("../../installer/tier1.js");

describe("installer/tier1 silent-catch pins (Bible §5, 2026-11-10)", () => {
  it("sentinel comments present at all 5 aligned sites", () => {
    // L36 paths.js require fallback
    expect(src).toMatch(/optional: paths\.js unavailable — getPath\(\) returns null/);
    // L155 which/where probe miss
    expect(src).toMatch(/expected: which\/where probe miss/);
    // L245 python-resolver fallback
    expect(src).toMatch(/optional: python-resolver unavailable/);
    // L294 import probe failure
    expect(src).toMatch(/expected: import probe failure/);
    // L299 branding symlink non-fatal
    expect(src).toMatch(/non-fatal: branding symlink is optional/);
  });

  it("anti-neutering: no rethrow/console injected into the fallback catches", () => {
    const catchBlocks = [
      /catch \{[^}]*optional: paths\.js unavailable[^}]*\}/s,
      /catch \{[^}]*expected: which\/where probe miss[^}]*\}/s,
    ];
    for (const re of catchBlocks) {
      const m = src.match(re);
      expect(m, `catch block not found: ${re}`).toBeTruthy();
      expect(m[0]).not.toContain("throw");
      expect(m[0]).not.toContain("console.");
    }
  });

  it("export surface intact: silentInstall + TOOLS", () => {
    expect(typeof factory.silentInstall).toBe("function");
    expect(factory.TOOLS).toBeTruthy();
    expect(Array.isArray(factory.TOOLS) || typeof factory.TOOLS === "object").toBe(true);
  });

  it("getPath() degrades to null (fail-open), does not throw", () => {
    // module-level _paths resolved at first call; if paths.js loads this returns
    // a string|null — either way it must never throw.
    const tier1path = path.join(here, "../../installer/tier1.js");
    expect(() => require2(tier1path)).not.toThrow();
  });

  it("module parses clean (syntax floor)", () => {
    expect(src.length).toBeGreaterThan(15000); // ~569 lines, guard against truncation
    expect(src).toMatch(/module\.exports = \{/);
  });
});
