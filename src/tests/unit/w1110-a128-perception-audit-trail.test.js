/**
 * W1110-A128 — perception-governor audit-write failure trail (pin test)
 *
 * The audit trail is the governor's only proof of what it decided. `audit()` is
 * contractually non-fatal, and the two catches that enforced that contract were
 * EMPTY — so a permanently unwritable trail (ENOSPC / EROFS / EACCES / EMFILE)
 * deleted every row with zero signal, while stats() kept reporting healthy
 * decision counters. `auditPath` staying empty had no explanation anywhere.
 *
 * This pin locks the fix:
 *   - a failing append is REPORTED (one line per site+code, capped) and COUNTED
 *     (stats().auditFailures), and audit() still never throws;
 *   - ENOENT is NOT reported — it is the expected first-write case, not a fault;
 *   - the failure never blocks or alters the decision/record it was measuring.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import * as governorNS from "../../tools/perception-governor.js";

const governor = governorNS.default || governorNS;

/** Seed one record so audit() is driven through the real public path. */
function seedRecord(key = "pinned") {
  return governor.record({ surface: "desktop", source: "a11y", key, payload: { seeded: true } });
}

let warnSpy;
let appendSpy;
let statSpy;

beforeEach(() => {
  governor.reset();
  governor._resetAuditTrail();
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("A128 — audit write failures are reported, never fatal", () => {
  it("A128-1: a failing append is counted + reported, and the decision is still served", () => {
    appendSpy = vi.spyOn(fs, "appendFileSync").mockImplementation(() => {
      const err = new Error("no space left on device");
      err.code = "ENOSPC";
      throw err;
    });

    const out = seedRecord("a128-1"); // must NOT throw
    expect(out.stored).toBe(true); // decision served despite a dead trail
    expect(governor.stats().auditFailures).toBe(1);

    const lines = warnSpy.mock.calls.map((c) => String(c[0]));
    expect(lines.some((l) => l.includes("[perception-audit] append failed (ENOSPC)"))).toBe(true);
    // Never leaks the error message (absolute paths / user names live there).
    expect(lines.some((l) => l.includes("no space left"))).toBe(false);
  });

  it("A128-2: repeated identical failures log ONCE but keep counting (no log storm)", () => {
    appendSpy = vi.spyOn(fs, "appendFileSync").mockImplementation(() => {
      const err = new Error("disk full");
      err.code = "ENOSPC";
      throw err;
    });

    seedRecord("a128-2a");
    seedRecord("a128-2b");
    seedRecord("a128-2c");

    expect(governor.stats().auditFailures).toBe(3); // rate stays measurable
    expect(warnSpy.mock.calls.length).toBe(1); // deduped, no storm
  });

  it("A128-3: ENOENT on stat is silent (expected first write, not a fault)", () => {
    statSpy = vi.spyOn(fs, "statSync").mockImplementation(() => {
      const err = new Error("no such file");
      err.code = "ENOENT";
      throw err;
    });
    appendSpy = vi.spyOn(fs, "appendFileSync").mockImplementation(() => {});

    seedRecord("a128-3");

    expect(appendSpy).toHaveBeenCalledTimes(1); // appending still creates the file
    expect(governor.stats().auditFailures).toBe(0);
    expect(warnSpy.mock.calls.length).toBe(0);
  });

  it("A128-4: a non-ENOENT stat failure reports the broken rotation", () => {
    statSpy = vi.spyOn(fs, "statSync").mockImplementation(() => {
      const err = new Error("permission denied");
      err.code = "EACCES";
      throw err;
    });
    appendSpy = vi.spyOn(fs, "appendFileSync").mockImplementation(() => {});

    seedRecord("a128-4");

    const lines = warnSpy.mock.calls.map((c) => String(c[0]));
    expect(lines.some((l) => l.includes("[perception-audit] rotate failed (EACCES)"))).toBe(true);
    expect(governor.stats().auditFailures).toBe(1);
    // Rotation failure must not stop the row from being appended.
    expect(appendSpy).toHaveBeenCalledTimes(1);
  });

  it("A128-5: trail line cap holds at 6 and the reporter can never throw", () => {
    let n = 0;
    appendSpy = vi.spyOn(fs, "appendFileSync").mockImplementation(() => {
      const err = new Error("boom");
      err.code = "E" + n++;
      throw err;
    });

    for (let i = 0; i < 12; i++) seedRecord("a128-5-" + i); // never throws

    expect(warnSpy.mock.calls.length).toBeLessThanOrEqual(6);
    expect(warnSpy.mock.calls.length).toBe(6); // distinct codes fill the cap
    expect(governor.stats().auditFailures).toBe(12);
  });

  it("A128-6: the helper cannot throw even when the error object is hostile", () => {
    const hostile = {
      get code() {
        throw new Error("getter exploded");
      },
    };
    appendSpy = vi.spyOn(fs, "appendFileSync").mockImplementation(() => {
      throw hostile;
    });

    expect(() => seedRecord("a128-6")).not.toThrow();
    expect(governor.stats().auditFailures).toBe(1);
  });

  it("A128-7: anti-regression — this file has no empty catch body left", () => {
    const src = fs.readFileSync(new URL("../../tools/perception-governor.js", import.meta.url), "utf8");
    const emptyCatch = /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/;
    expect(emptyCatch.test(src)).toBe(false);
    // Both sites are wired by name, and message is never logged.
    expect(src).toContain('_auditTrail("append"');
    expect(src).toContain('_auditTrail("rotate"');
    expect(src).not.toMatch(/_auditTrail\([^)]*err\.message/);
  });
});
