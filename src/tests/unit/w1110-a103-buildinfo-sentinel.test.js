/**
 * W1110-A103 — build-info silent-catch sentinels (pin test)
 * Locks: 3 catches (L33 candidate push, L43 existsSync probe, L86 package.json
 * version fallback) now carry audit-vocabulary comments; catch behaviour
 * unchanged (swallow + fallback semantics identical — file is non-fatal by design).
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const FILE = path.resolve(__dirname, "../../runtime/build-info.js");
const src = fs.readFileSync(FILE, "utf-8");
const lines = src.split("\n");

describe("W1110-A103 build-info silent-catch sentinels", () => {
  it("A103-1: candidate-push catch carries best-effort sentinel", () => {
    const idx = lines.findIndex((x) => /best-effort: candidate push is optional/i.test(x));
    expect(idx).toBeGreaterThan(-1);
    const seg = lines.slice(Math.max(0, idx - 3), idx + 2).join("\n");
    expect(seg).toMatch(/catch\s*\(_e\)/);
    expect(seg).toMatch(/path\.resolve/);
  });

  it("A103-2: existsSync probe catch carries best-effort keep-trying sentinel", () => {
    const idx = lines.findIndex((x) => /best-effort probe — keep trying the next candidate/i.test(x));
    expect(idx).toBeGreaterThan(-1);
    const seg = lines.slice(Math.max(0, idx - 3), idx + 2).join("\n");
    expect(seg).toMatch(/catch\s*\(_e\)/);
    expect(seg).toMatch(/existsSync/);
  });

  it("A103-3: package.json version catch carries expected fallback sentinel", () => {
    const idx = lines.findIndex((x) => /expected fallback — keep default "unknown"/i.test(x));
    expect(idx).toBeGreaterThan(-1);
    const seg = lines.slice(Math.max(0, idx - 6), idx + 2).join("\n");
    expect(seg).toMatch(/catch\s*\(_e\)/);
    expect(seg).toMatch(/JSON\.parse/);
    expect(seg).toMatch(/readFileSync/);
  });

  it("A103-4: anti-regression — comment-only catch bodies must carry sentinel vocabulary", () => {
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

  it("A103-5: module surface lock — exports + cached identity semantics intact", () => {
    expect(src).toMatch(/module\.exports\s*=\s*\{/);
    for (const fn of ["getBuildInfo", "refresh", "formatBuildLine", "releaseTag", "resolveAppRoot"]) {
      expect(src, `export ${fn} present`).toMatch(new RegExp(fn));
    }
    // cached semantics: second call returns identical object (drift read is cheap, no network)
    const m = require(FILE);
    const a = m.getBuildInfo();
    const b = m.getBuildInfo();
    expect(b).toBe(a); // same cached object
    expect(a).toHaveProperty("version");
    expect(a).toHaveProperty("hash");
    expect(a).toHaveProperty("startedAt");
  });
});
