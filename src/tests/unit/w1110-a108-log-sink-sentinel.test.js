import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const SRC = path.join(__dirname, "../../main/log-sink.js");
const body = fs.readFileSync(SRC, "utf8");
const lines = body.split("\n");

// Mirrors scripts/audit-silent-catch.cjs L187 — the authoritative census vocabulary.
const VOCAB = /rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore/i;

describe("W1110-A108 log-sink silent-catch sentinels -> single owner contract", () => {
  // A108-0 was an exact line-count pin (split('\n').length === 196). That made the
  // debt UNPAYABLE: any fix adds or removes a line, so the suite reds the moment the
  // swallow sites are repaired. A106's "off by one" lesson is preserved by asserting
  // file integrity (trailing newline) instead of a frozen surface, and the debt shape
  // itself is now forbidden outright below.
  it("A108-0: file integrity kept (trailing newline), surface NOT line-pinned", () => {
    expect(lines[lines.length - 1]).toBe("");
    expect(lines.length).toBeGreaterThan(1);
  });

  it("A108-1b: no comment-only catch may exist anywhere (debt shape forbidden)", () => {
    expect(body).not.toMatch(/catch\s*\([^)]*\)\s*\{\s*\/\*[^*]*\*\/\s*\}/);
    expect(body).not.toMatch(/catch\s*\{\s*\/\*[^*]*\*\/\s*\}/);
  });

  it("A108-1c: exactly one _sinkTrail owner, bounded, on a non-console channel", () => {
    expect((body.match(/function _sinkTrail\s*\(/g) || []).length).toBe(1);
    expect(body).toContain("SINK_TRAIL_MAX = 200");
    expect(body).toContain("slice(0, SINK_TRAIL_MAX)");
    // Recursion contract: this module OWNS console (it wraps log/error/warn), so the
    // owner must never report through console.* — that re-enters write() on the same
    // failed stream and would recurse without bound. stderr + a re-entrancy flag only.
    expect(body).toMatch(/process\.stderr\.write/);
    const owner = body.slice(body.indexOf("function _sinkTrail"));
    const ownerBody = owner.slice(0, owner.indexOf("\n}\n") + 3);
    expect(ownerBody).not.toMatch(/console\./);
    // no latch/flag/probe may be added: stderr is unreachable from this module
    expect(body).not.toContain("_trailBusy");
  });

  it("A108-1d: all six repaired sites route through the single owner, one key each", () => {
    expect((body.match(/_sinkTrail\(\s*"/g) || []).length).toBe(6);
  });

  it("A108-1e: public surface unchanged", () => {
    for (const m of [
      "init(dataDir)",
      "_openStream()",
      "_closeStream()",
      "_rotateIfNeeded()",
      "write(level, args)",
      "shutdown()",
      "getState()",
    ]) {
      expect(body).toContain(m);
    }
    expect(body).toContain("module.exports = instance;");
  });

  it("A108-1: all seven sentinel comments present and on census vocabulary", () => {
    const sentinels = [
      "best-effort: sink init is optional — logging must never break boot",
      "cleanup: stream already gone — nothing to end",
      "best-effort: rotation is optional housekeeping — next boot rotates again",
      "optional: a failed write must never crash the logger",
      "optional: stdout pipe gone — console must not throw",
    ];
    for (const s of sentinels) {
      expect(body).toContain(s);
      expect(VOCAB.test(s), `sentinel off-vocabulary: ${s}`).toBe(true);
    }
    // two distinct process listeners share one phrasing — pin BOTH occurrences
    expect((body.match(/cleanup: listener already gone/g) || []).length).toBe(2);
  });

  it("A108-2: no bare `catch {}` regression (log-sink must stay fully intentional)", () => {
    expect(body).not.toMatch(/catch\s*\([^)]*\)\s*\{\s*\}/);
    expect(body).not.toMatch(/catch\s*\{\s*\}/);
  });

  it("A108-3: off-vocabulary phrasings that produced the census hits are gone", () => {
    // these exact strings were the 7 findings before A108 — none may return
    expect(body).not.toContain("/* already gone */");
    expect(body).not.toContain("/* best effort */");
    expect(body).not.toContain("/* never crash */");
    expect(body).not.toContain("/* pipe gone */");
    expect(body).not.toContain("/* gone */");
    expect(body).not.toContain("// silent —");
  });
});
