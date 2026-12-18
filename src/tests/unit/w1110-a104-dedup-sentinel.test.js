/**
 * W1110-A104 — executor-deliverable-dedup silent-catch sentinel (pin test)
 * Locks: L40 dedup pre-flight catch now carries audit-vocabulary comment;
 * catch behaviour unchanged (swallow + never-block semantics identical —
 * file contract says "manifest failures NEVER block creation").
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const FILE = path.resolve(__dirname, "../../tool-handlers/executor-deliverable-dedup.js");
const src = fs.readFileSync(FILE, "utf-8");
const lines = src.split("\n");

describe("W1110-A104 executor-deliverable-dedup silent-catch sentinel", () => {
  it("A104-1: dedup pre-flight catch carries non-fatal best-effort sentinel", () => {
    const idx = lines.findIndex((x) => /non-fatal: dedup pre-flight is best-effort/i.test(x));
    expect(idx).toBeGreaterThan(-1);
    const seg = lines.slice(Math.max(0, idx - 16), idx + 2).join("\n");
    expect(seg).toMatch(/catch\s*\(_\)/);
    expect(seg).toMatch(/_dedupCheck/);
  });

  it("A104-2: post-record catch keeps existing best-effort sentinel", () => {
    // [2026-11-11 re-anchor] was `i > 40` (absolute line index): any insertion
    // above the record() helper re-pointed the slice at the PRE-FLIGHT catch and
    // the pin went red for a change that never touched record(). Anchor on the
    // function instead — the guarantee (record() catch stays best-effort and
    // still calls _dedupRecord) is identical, the brittleness is gone.
    const recFn = lines.findIndex((x) => /function deliverableDedupRecord/.test(x));
    expect(recFn).toBeGreaterThan(-1);
    const tail = lines.slice(recFn).join("\n");
    expect(tail).toMatch(/catch\s*\(_\)/);
    expect(tail).toMatch(/_dedupRecord/);
  });

  it("A104-3: never-block contract comment survives at file header", () => {
    expect(src.slice(0, 1200)).toMatch(/manifest failures NEVER block creation/);
  });

  it("A104-4: anti-regression — comment-only catch bodies must carry sentinel vocabulary", () => {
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

  it("A104-5: module surface + dedup-gate semantics intact", () => {
    expect(src).toMatch(/module\.exports\s*=\s*\{\s*deliverableDedupCheck,\s*deliverableDedupRecord\s*\}/);
    // gate opts out entirely when dedup === false
    expect(src).toMatch(/args\?\.dedup\s*!==\s*false/);
    // reuse short-circuit returns the reuse-result object
    expect(src).toMatch(/success:\s*true,\s*\n?\s*deduped:\s*true,\s*\n?\s*reused:\s*true/);
    // record only lands for real successes that were not dedup hits
    expect(src).toMatch(/result\?\.success\s*&&\s*!result\.deduped\s*&&\s*result\.path/);
  });
});
