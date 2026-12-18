/**
 * [W1110-A125] Pin tests — app-control/harness-generator.js silent-catch fixes.
 *
 * Six swallow sites (fix/harness-generator-silent-catch-w1110), each tagged
 * W1110-A125 — the tag, not a drifted L-number, owns "this site leaves a trail":
 *   SILENT — PowerShell retry: bounded trail (logger.debug, attempt idx) + rethrow.
 *   EMPTY  — sdef probe miss → bounded reason.
 *   EMPTY  — man-page probe miss → bounded reason.
 *   EMPTY  — a11y probe miss → bounded reason.
 *   EMPTY  — probe-cache write → logger.warn (silent loss = next probe re-pays).
 *   EMPTY  — non-JSON CLI output → bounded reason, then raw fallback.
 *
 * Invariants that must NOT change:
 *   • Fail-open: probe() still returns probeResult on every degraded path.
 *   • Retry semantics: lastErr is still rethrown after 2 attempts.
 *   • Bounded trail: every log slice(0, 200) — no unbounded error dumps.
 *
 * Static-source pin (hermetic — no child_process, no fs writes, no network):
 * the module is not imported, only its text is asserted, so this test cannot
 * spawn powershell/osascript/man during CI.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { countMatches as countIn } from "../helpers/source-pin.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(here, "../../app-control/harness-generator.js");
const source = fs.readFileSync(SRC, "utf8");

// Single owner (src/tests/helpers/source-pin.js) guarantees occurrence counts.
const countMatches = (re) => countIn(source, re);

describe("W1110-A125 harness-generator silent-catch pins", () => {
  it("leaves zero empty catch blocks in the swarm's six fixed sites", () => {
    // Single owner for "a catch that swallows silently" — one pattern covering
    // every binding. Two hand-copied spellings used to miss `catch (e) {}`.
    expect(countMatches(/catch\s*(?:\(\s*[$_a-zA-Z][\w$]*\s*\))?\s*\{\s*\}/g)).toBe(0);
  });

  it("marks all six fixed sites with the W1110-A125 provenance tag", () => {
    const tags = countMatches(/W1110-A125/g);
    expect(tags).toBeGreaterThanOrEqual(6);
  });

  it("PowerShell retry loop keeps bounded trail AND rethrows the last error", () => {
    expect(source).toMatch(/powershell attempt \$\{attempt\}\/2 failed/);
    expect(source).toMatch(/if \(lastErr\) throw lastErr;/);
    // Retry window unchanged: 2 attempts, 1500ms settle.
    expect(source).toMatch(/attempt <= 2/);
    expect(source).toMatch(/setTimeout\(r, 1500\)/);
  });

  it("probe-cache write failure warns instead of dying silently (cache loss is visible)", () => {
    expect(source).toMatch(/probe cache write failed/);
    expect(source).toMatch(/logger\.warn\(/);
  });

  it("every new trail is bounded (slice(0, 200)) and fail-open is preserved", () => {
    const bounded = countMatches(/\.slice\(0,\s*200\)/g);
    expect(bounded).toBeGreaterThanOrEqual(5);
    // probe() still returns its result unconditionally — degraded paths never abort.
    expect(source).toMatch(/return probeResult;/);
    // Non-JSON CLI output still falls back to raw stdout rather than throwing.
    expect(source).toMatch(/let parsed = stdout;/);
  });
});
