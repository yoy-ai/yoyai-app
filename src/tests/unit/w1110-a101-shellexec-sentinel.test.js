/**
 * W1110-A101 — shell-exec-engine-family silent-catch sentinels (pin test)
 * Locks: 3 catches (L437 runtime/paths require fallback, L465 statSync race
 * skip, L522 spill fallback) now carry audit-vocabulary comments; catch
 * behaviour unchanged (swallow + fallback semantics identical).
 */

import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";

const FILE = path.resolve(__dirname, "../../tool-handlers/shell-exec-engine-family.js");
const src = fs.readFileSync(FILE, "utf-8");
const lines = src.split("\n");

describe("W1110-A101 shell-exec-engine-family silent-catch sentinels", () => {
  it("A101-1: scan-roots catch routes through the _logCatch owner (#2429 re-pin)", () => {
    const idx = lines.findIndex((x) => /_wsProjects && _wsProjects !== desktopPath/.test(x));
    expect(idx).toBeGreaterThan(-1);
    // [re-pin 2026-11-19] the site moved INSIDE _diagSafe("scan-roots", ...) — the owner that exists so a site cannot
    // forget the catch. Pin the owner call here, and the owner's body below, so "logs the site" is still proven.
    const seg = lines.slice(Math.max(0, idx - 8), idx + 4).join("\n");
    expect(seg).toMatch(/_diagSafe\("scan-roots",\s*\(\) => \{/);
    const ownerAt = src.indexOf("function _diagSafe(site, fn) {");
    expect(ownerAt).toBeGreaterThan(-1);
    const ownerBody = src.slice(ownerAt, ownerAt + 200);
    expect(ownerBody).toMatch(/catch \(e\) \{[\s\S]{0,80}?_logCatch\(site, e\)/);
  });

  it("A101-2: statSync race catch carries expected + skip-intentional sentinel", () => {
    const idx = lines.findIndex((x) => /expected: file may vanish between readdir and stat/i.test(x));
    expect(idx).toBeGreaterThan(-1);
    const seg = lines.slice(idx - 3, idx + 3).join("\n");
    expect(seg).toMatch(/statSync/);
    expect(seg).toMatch(/continue;/);
  });

  it("A101-3: spill-fallback catch carries best-effort sentinel + 2000-char cap", () => {
    const idx = lines.findIndex((x) => /best-effort: spill must never break/i.test(x));
    expect(idx).toBeGreaterThan(-1);
    const seg = lines.slice(idx - 2, idx + 3).join("\n");
    expect(seg).toMatch(/catch\s*\(_spillErr\)/);
    expect(seg).toMatch(/substring\(0,\s*2000\)/);
  });

  it("A101-4: anti-regression — comment-only catch bodies must carry sentinel vocabulary", () => {
    const SENTINEL =
      /rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore/i;
    const offenders = [];
    for (let i = 0; i < lines.length; i++) {
      if (/catch\s*\(/.test(lines[i])) {
        const body = lines.slice(i, i + 5).join("\n");
        const hasCode =
          body
            .replace(/\/\/[^\n]*/g, "")
            .replace(/\/\*[^*]*\*\//g, "")
            .replace(/catch\s*\([^)]*\)\s*\{/, "")
            .replace(/\}/g, "")
            .trim().length > 0;
        if (!hasCode && !SENTINEL.test(body)) offenders.push(i + 1);
      }
    }
    expect(offenders, `comment-only catches without sentinel at lines: ${offenders.join(",")}`).toHaveLength(0);
  });

  it("A101-5: module surface lock — mixin export intact", () => {
    expect(src).toMatch(/module\.exports\s*=/);
    expect(src).toMatch(/applyShellRunMixin/);
  });
});
