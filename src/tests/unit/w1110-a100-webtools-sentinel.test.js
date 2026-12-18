/**
 * W1110-A100 — web-tools silent-catch sentinels (pin test)
 * Locks: 3 catches (L11 top-level logger fallback, L651 social-reader
 * fall-through, L711 structured-extraction fallback) now carry audit-vocabulary
 * comments; catch behaviour unchanged (swallow + fallback semantics identical).
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const FILE = path.resolve(__dirname, "../../tool-handlers/web-tools.js");
const src = fs.readFileSync(FILE, "utf-8");
const lines = src.split("\n");

describe("W1110-A100 web-tools silent-catch sentinels", () => {
  it("A100-1: top-level logger fallback catch carries optional/intentional sentinel", () => {
    // Content-anchored (was lines.slice(7, 15) byte-pin): header edits above the
    // optional-logger try (e.g. abbf4a242 safe-json hoist) must not false-red this pin.
    const idx = lines.findIndex((x) => /optional: logger module may be absent/i.test(x));
    expect(idx).toBeGreaterThan(-1);
    const seg = lines.slice(idx - 2, idx + 2).join("\n");
    expect(seg).toMatch(/catch \(e\)/);
    expect(seg).toMatch(/optional:/i);
    expect(seg).toMatch(/intentional/i);
    expect(seg).toMatch(/logger = console/);
  });

  it("A100-2: social-reader catch carries expected + fall-through sentinel", () => {
    const idx = lines.findIndex((x) => /expected: social reader/i.test(x));
    expect(idx).toBeGreaterThan(-1);
    const seg = lines.slice(idx - 2, idx + 2).join("\n");
    expect(seg).toMatch(/catch \(_socialErr\)/);
    expect(seg).toMatch(/fall through to generic fetch/i);
  });

  it("A100-3: structured-extraction catch carries best-effort sentinel + markdown fallback", () => {
    const idx = lines.findIndex((x) => /best-effort: structured-data extraction is optional/i.test(x));
    expect(idx).toBeGreaterThan(-1);
    const seg = lines.slice(idx - 2, idx + 3).join("\n");
    expect(seg).toMatch(/catch \(_structErr\)/);
    expect(seg).toMatch(/extracted\.markdown/);
  });

  it("A100-4: anti-regression — comment-only catch bodies must carry sentinel vocabulary", () => {
    const SENTINEL =
      /rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore/i;
    const offenders = [];
    for (let i = 0; i < lines.length; i++) {
      if (/catch\s*\(/.test(lines[i])) {
        // look at the next 4 lines (catch body)
        const body = lines.slice(i, i + 5).join("\n");
        const hasCode =
          body
            .replace(/\/\/[^\n]*/g, "")
            .replace(/catch\s*\([^)]*\)\s*\{/, "")
            .replace(/\}/g, "")
            .trim().length > 0;
        if (!hasCode && !SENTINEL.test(body)) offenders.push(i + 1);
      }
    }
    expect(offenders, `comment-only catches without sentinel at lines: ${offenders.join(",")}`).toHaveLength(0);
  });

  it("A100-5: module surface lock — mixin export intact", () => {
    expect(src).toMatch(/module\.exports\s*=/);
    expect(src).toMatch(/applyWebMixin/);
  });
});
