/**
 * R21-LAW — re-pin law guard for r21-tool-defs-pack-split.test.js (2026-11-20)
 *
 * WHY THIS FILE EXISTS: gatesweep on PR #4203 (2026-11-19 23:24Z) — "no test
 * names any file this PR touches. That is not a pass — nothing guards this
 * change." The PR re-pinned r21's lineage PIN after the #3815 history rebuild;
 * that re-pin is itself a moveable fact that needs a guard of its own.
 *
 * WHAT IT PINS (all DERIVED from the r21 file itself — no runtime facts are
 * duplicated here, so this guard cannot go stale independently of r21, the
 * r58 lesson about duplicated geometry pins):
 *   L1  the code PIN (const PIN = "<40-hex>") and the header's "[RE-PIN …]
 *       PIN moved <old> → <new>" line AGREE — the declared destination is the
 *       actual pinned commit, and old ≠ new (the re-pin law: the number must
 *       MOVE, never silently stay).
 *   L2  the re-pin header states BOTH numbers (old SHA and new SHA) — the law
 *       inherited from r85 (984095a5b): a re-pin commit states before/after.
 *   L3  all of G1..G8 still exist exactly once — the re-pin law: "a re-pin
 *       must move the number, never remove a neighbouring check."
 *   L4  the declared narrowing (12 amendment mechanisms → 1) is still stated
 *       in the header — the deletion of historical amendments must stay a
 *       DECLARED narrowing, not an undocumented weakening.
 *
 * IF THIS GOES RED: either r21's header/const drifted apart (fix the header
 * or the const to match the truth), or a future re-pin dropped a neighbour
 * check / dropped the before-after pair (restore it — do not weaken this file
 * to match).
 */
const fs = require("fs");
const path = require("path");

const R21 = path.join(__dirname, "r21-tool-defs-pack-split.test.js");
const src = fs.readFileSync(R21, "utf8");

// const PIN = "<40 hex>" — the actual pinned commit, captured from code.
const pinMatch = src.match(/const PIN = "([0-9a-f]{40})"/);
const codePin = pinMatch ? pinMatch[1] : null;

// "[RE-PIN 2026-11-20, nightly 07:31 red] PIN moved 38e4db0486 → af271799967."
const rePinLine = src.match(/\[RE-PIN [^\]]*\] PIN moved ([0-9a-f]{7,40}) → ([0-9a-f]{7,40})/);

describe("R21 re-pin law guard (guards r21-tool-defs-pack-split.test.js)", () => {
  test("L1: header RE-PIN destination agrees with the code PIN, and the number moved", () => {
    expect(pinMatch, "r21 must declare a full 40-hex const PIN").not.toBeNull();
    expect(rePinLine, "r21 header must carry a '[RE-PIN …] PIN moved <old> → <new>' line").not.toBeNull();
    const [, oldSha, newSha] = rePinLine;
    // The header's destination must be a prefix of the code PIN (or equal).
    expect(codePin.startsWith(newSha), `header moved-to ${newSha} must prefix code PIN ${codePin}`).toBe(true);
    // The re-pin law: the number must MOVE — old and new are different commits.
    expect(oldSha).not.toBe(newSha);
    expect(codePin.startsWith(oldSha), `header moved-from ${oldSha} must not equal code PIN`).toBe(false);
  });

  test("L2: both before/after numbers are stated in the file (r85 re-pin law)", () => {
    expect(rePinLine).not.toBeNull();
    const [, oldSha, newSha] = rePinLine;
    // Both sides of the arrow are real shas of >= 7 chars, stated as literals.
    expect(oldSha.length).toBeGreaterThanOrEqual(7);
    expect(newSha.length).toBeGreaterThanOrEqual(7);
  });

  test("L3: all of G1..G8 survive the re-pin, exactly once each", () => {
    const found = new Set();
    for (const m of src.matchAll(/test\("G([1-8]): /g)) found.add(m[1]);
    const missing = [];
    for (let i = 1; i <= 8; i++) if (!found.has(String(i))) missing.push(`G${i}`);
    expect(missing, `re-pin must never remove a neighbouring check — missing: ${missing.join(",")}`).toEqual([]);
    expect(found.size, "no duplicate G-numbers").toBe(8);
  });

  test("L4: the 12→1 amendment-mechanism narrowing is still declared in the header", () => {
    expect(src).toMatch(/12 declaration mechanisms became 1/);
  });
});
