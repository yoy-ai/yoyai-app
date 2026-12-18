// W1110 pin — executor-tail-family silent-catch sentinels (5 sites -> 0 census)
// Lane: fix/executor-tail-silent-catch-w1110 · base 6632d94b4
// A1: real auditor census zero for this file (subprocess, not re-implemented)
// B*: unique sentinel phrases present (one table, one assert site)
// C1-C3: the swallow owner exists, is bounded, and every site routes through it
//   (C0 retired 2026-11-14 — it pinned the debt in place, see below)
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../../..");
const rel = "src/tool-handlers/executor-tail-family.js";
const code = readFileSync(join(root, rel), "utf8");

// One owner for "the fix's in-place sentence must survive": each arm is a silent
// catch the W1110 commit documented, and each is proven by the same assert site.
const SENTINELS = [
  {
    id: "B1",
    what: "pkg.json probe catch documents best-effort optional fallback (comment or bounded owner call)",
    // Widened 2026-11-15 after sanctioned #2811: the probe catch now carries the
    // documented comment PLUS the bounded _noteTailSwallowed("pkg-json-probe") call,
    // and prettier moved the comment off the `catch (_)` line. The phrase-only
    // anchor accepts both the original one-line shape and the new call shape;
    // B1x below keeps the guard's teeth against a bare re-swallow.
    re: /best-effort optional package\.json probe — unreadable pkg falls back to the framework heuristics below; safe to ignore/,
  },
  {
    id: "B2",
    what: "kill-tree process-group fallback is non-fatal",
    re: /best-effort process-group SIGTERM — non-fatal; fall back to direct child\.kill/,
  },
  { id: "B3", what: "kill-tree child-gone is expected", re: /child already gone — expected, safe to ignore/ },
  {
    id: "B4",
    what: "exec-tail partial capture keeps partial output on purpose",
    re: /best-effort partial capture — keep whatever the timed-out run produced; non-fatal/,
  },
  {
    id: "B5",
    what: "head-before keeps the UNKNOWN-vs-guess contract",
    re: /head-before unavailable — expected; the timeout message says UNKNOWN rather than guessing\. safe to ignore/,
  },
];

describe("W1110 executor-tail-family silent-catch sentinels", () => {
  it("A1: real auditor census — zero findings for executor-tail-family.js", () => {
    const out = execFileSync("node", ["scripts/audit-silent-catch.cjs"], {
      timeout: 120000,
      cwd: root,
      encoding: "utf8",
    });
    const hits = out.split("\n").filter((l) => l.includes("executor-tail-family.js"));
    expect(hits, `auditor still flags: ${hits.join(" | ")}`).toEqual([]);
  });

  for (const { id, what, re } of SENTINELS) {
    it(`${id}: ${what}`, () => {
      expect(code).toMatch(re);
    });
  }

  // B1x (added 2026-11-15 alongside the B1 widening for #2811): prove the widened
  // sentinel still rejects a bare empty probe catch — the guard keeps its teeth.
  it("B1x: a bare `catch (_) {}` probe swallow would NOT satisfy the B1 sentinel", () => {
    const b1 = SENTINELS.find((s) => s.id === "B1");
    expect("} catch (_) {}").not.toMatch(b1.re);
    expect(
      "} catch (_) { /* best-effort optional package.json probe — unreadable pkg falls back to the framework heuristics below; safe to ignore */ }",
    ).toMatch(b1.re);
    expect(code).toMatch(/_noteTailSwallowed\("pkg-json-probe", _\);/);
  });

  // C0 (retired 2026-11-14): the old arm pinned comment-stripped source to the
  // immutable pre-fix blob e5bf3f9c to prove "the W1110 fix added comments only".
  // That claim and the debt were the same thing: paying it requires real
  // statements in those five bodies, so the pin made the fix structurally
  // unpayable — the A108 instrument trap, one file over. It also shipped its own
  // second copy of the escape idiom (a 50-line stripper) purely to feed the pin.
  // Replaced by three contract assertions on the owner that now does the work;
  // A1 above remains the authoritative "no silent sink" census.
  it("C1: exactly one swallow owner is declared in this file", () => {
    const decls = [...code.matchAll(/function _noteTailSwallowed\(/g)];
    expect(decls).toHaveLength(1);
  });

  it("C2: that owner is bounded, on a non-console channel, and latches nothing", () => {
    const at = code.indexOf("function _noteTailSwallowed(");
    const owner = code.slice(at, code.indexOf("\n  }", at));
    expect(owner).toMatch(/slice\(0, SWALLOW_TRAIL_MAX\)/);
    expect(code).toMatch(/SWALLOW_TRAIL_MAX = 200;/);
    expect(owner).toMatch(/logger\.warn/);
    expect(owner).not.toMatch(/console\./);
    expect(owner).not.toMatch(/Warned|latch|throw /);
  });

  it("C3: all five documented sites route through that one owner", () => {
    const calls = [...code.matchAll(/_noteTailSwallowed\("([a-z0-9-]+)"/g)].map((m) => m[1]);
    expect(calls.sort()).toEqual([
      "git-head-before",
      "kill-tree-child-gone",
      "pkg-json-probe",
      "resolve-git-cwd-ancestor",
      "resolve-git-cwd-stat",
    ]);
  });
});
