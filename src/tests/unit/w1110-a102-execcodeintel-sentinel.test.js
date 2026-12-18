/**
 * W1110-A102 — executor-code-intel-family silent-catch sentinels (audit pin)
 *
 * ORIGINAL INTENT: the three comment-only catches here should carry audit
 * vocabulary so a deliberate swallow reads differently from a forgotten one.
 *
 * DEBT BEAT 2026-11-13 — that pin locked the SHAPE of the debt, not the
 * mechanism: A102-5 asserted `catch (_)` appeared >= 3 times, i.e. the suite
 * REQUIRED three silent catches to keep existing, so the debt was unreleasable
 * without "fixing" the guard. Now pins the mechanism, and is strictly stronger:
 * zero no-op catches are tolerated (the old asserts tolerated three).
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const FILE = path.resolve(__dirname, "../../tool-handlers/executor-code-intel-family.js");
const src = fs.readFileSync(FILE, "utf-8");

// empty / whitespace / comments-only body = the debt shape
const BARE = /\bcatch\s*\([^)]*\)\s*\{\s*(?:\/\/[^\n]*\s*|\/\*[\s\S]*?\*\/\s*)*\}/g;

describe("W1110-A102 executor-code-intel-family silent-catch sentinels", () => {
  it("A102-4: anti-regression — NO no-op catch may exist in this file", () => {
    const offenders = [];
    let m;
    while ((m = BARE.exec(src)) !== null) offenders.push(m[0].replace(/\s+/g, " ").slice(0, 70));
    expect(offenders, `no-op catches reintroduced (route via _opt): ${offenders.join(" | ")}`).toEqual(
      [],
    );
  });

  it("A102-1..3: the four optional steps are reported through one _opt owner", () => {
    for (const label of ["read-original", "syntax-check", "change-log", "path-suggest"]) {
      expect(src).toContain(`_opt("${label}"`);
    }
    expect((src.match(/const _opt = \(label, fn\) =>/g) || []).length).toBe(1);
  });

  it("A102-5: _opt reports AND returns — reports bounded, never rethrows", () => {
    expect(src).toMatch(/console\.warn\("\[edit_file\] " \+ label \+ " skipped:"/);
    expect(src).toMatch(/\.slice\(0, 100\)/);
    expect(src).toMatch(/\? v\.catch\(note\) : v/); // promise rejections noted, not lost
  });

  it("A102-6: module surface lock — export + shrink guard intact", () => {
    expect(src).toMatch(/module\.exports\s*=/);
    expect(src).toMatch(/Shrink guard/);
  });
});
