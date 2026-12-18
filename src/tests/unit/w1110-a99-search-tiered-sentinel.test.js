/**
 * W1110-A99 — search-tiered-providers silent-catch sentinels (pin test)
 * Locks: 3 EMPTY catches (L53 telemetry, L522 DDG API fall-through, L556
 * uddg decode keep-rawHref) now carry audit-vocabulary comments; catch
 * behaviour unchanged (swallow + fallback semantics identical).
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const FILE = path.resolve(__dirname, "../../tools/search-tiered-providers.js");
const src = fs.readFileSync(FILE, "utf-8");
const lines = src.split("\n");

describe("W1110-A99 search-tiered silent-catch sentinels", () => {
  it("A99-1: telemetry catch carries best-effort sentinel", () => {
    const seg = lines.slice(49, 56).join("\n"); // L50-56
    expect(seg).toMatch(/catch \(e\)/);
    expect(seg).toMatch(/best-effort/i);
    expect(seg).toMatch(/telemetry/i);
  });

  it("A99-2: DDG API catch carries expected + fall-through sentinel", () => {
    const idx = lines.findIndex((x) => /fall through to HTML scrape/i.test(x));
    expect(idx).toBeGreaterThan(-1);
    expect(lines.slice(idx - 4, idx + 1).join("\n")).toMatch(/catch \(e\)/);
    expect(lines[idx]).toMatch(/expected:/i);
  });

  it("A99-3: uddg decode catch carries safe-to-ignore sentinel + keeps rawHref", () => {
    const idx = lines.findIndex((x) => /safe to ignore: uddg decode/i.test(x));
    expect(idx).toBeGreaterThan(-1);
    const seg = lines.slice(Math.max(0, idx - 3), idx + 2).join("\n");
    expect(seg).toMatch(/catch \(_\)/);
    expect(seg).toMatch(/rawHref/);
  });

  it("A99-4: anti-regression — comment-only catch bodies must carry sentinel vocabulary", () => {
    const SENTINEL =
      /rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore/i;
    const offenders = [];
    for (let i = 0; i < lines.length; i++) {
      if (/catch\s*(\(\s*\w*\s*\))?\s*\{/.test(lines[i])) {
        const body = lines
          .slice(i + 1, i + 3)
          .join(" ")
          .trim();
        const isCommentOnly =
          body.length > 0 && body.split("\n").every((x) => x.trim() === "" || /^\s*(\/\/|\/\*|\*)/.test(x));
        if (isCommentOnly && !SENTINEL.test(body)) offenders.push(i + 1);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("A99-5: module surface unchanged — tiered search exports intact", () => {
    expect(src).toMatch(/module\.exports\s*=/);
  });
});
