// account-pw-strength-label.test.js — a score-0 password must not read "Very strong".
//
// WHY (2026-12-09, ledger A1 account:pw-strength-label): updatePasswordStrength
// scored 0..5 and wrote `texts[score] || "Very strong"`. texts[0] is "" (score 0
// has no grade word) and "" is falsy, so the `||` fallback fired for it. Measured
// on base 3a5d176c0 by running the real function: typing "a", "abc" or "abcdefg"
// (all score 0, bar 0/4) rendered the label "Very strong" in green.
//
// The label and the bar were ALREADY consistent for scores 1..5 (label grade ==
// score; bar = min(4, score), so score 5 shows "Very strong" over a full bar).
// That mapping is product behaviour, not a defect. G4 and G5 pin it so the fix for
// score 0 cannot quietly change it.
//
// HOW THIS TEST LOADS THE REAL FUNCTION
//   updatePasswordStrength is closure-scoped inside account.js (HTML reaches it
//   through oninput). Rather than re-implement the rules here (which would only pin
//   my copy, not the product), this test extracts the REAL function source and runs
//   it against a tiny fake DOM. If the product's rules change, this test follows.
//
// WHAT IT ASSERTS
//   G1  empty field            -> label "" , 0/4 bars
//   G2  score-0 typed password -> label is blank (the regression pin)
//   G3  label grade == rule score for every typed password
//   G4  bar == min(4, rule score), never more than the score
//   G5  a score-5 password still reads "Very strong" over a full bar
//
// RED-first provenance (run on pristine base 3a5d176c0 before the fix): G2 and G3
// fail; G1, G4, G5 pass. All five are green after the fix.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SRC = readFileSync(join(ROOT, "src/renderer/js/account.js"), "utf8");

// ---- extract the REAL function source ---------------------------------------
function extractFn(name) {
  const start = SRC.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`${name} not found in account.js`);
  // brace-match from the first "{" after the signature
  let i = SRC.indexOf("{", start);
  let depth = 0;
  let end = -1;
  for (let k = i; k < SRC.length; k++) {
    if (SRC[k] === "{") depth++;
    else if (SRC[k] === "}") {
      depth--;
      if (depth === 0) {
        end = k;
        break;
      }
    }
  }
  if (end < 0) throw new Error(`${name}: unbalanced braces`);
  return SRC.slice(start, end + 1);
}

// ---- minimal fake DOM: one label + 4 segments --------------------------------
function makeDom() {
  const el = () => ({ textContent: "", style: {} });
  const ids = ["acc-beta-pw-label", "acc-pw-s1", "acc-pw-s2", "acc-pw-s3", "acc-pw-s4"];
  const nodes = Object.fromEntries(ids.map((id) => [id, el()]));
  const document = { getElementById: (id) => nodes[id] || null };
  return { document, nodes };
}

// Load the real function once, bound to a fresh document per call.
const FN_SRC = extractFn("updatePasswordStrength");
const realUpdate = (val) => {
  const { document, nodes } = makeDom();
  // eslint-disable-next-line no-new-func
  const fn = new Function("document", `${FN_SRC}; return updatePasswordStrength;`)(document);
  fn(val);
  const label = nodes["acc-beta-pw-label"].textContent;
  const filled = [1, 2, 3, 4].filter((i) => nodes[`acc-pw-s${i}`].style.background !== "#e5e7eb").length;
  return { label, filled };
};

// The rules, stated once so the expected grade is derived, not hand-typed per case.
function scoreOf(v) {
  let s = 0;
  if (v.length >= 8) s++;
  if (v.length >= 12) s++;
  if (/[A-Z]/.test(v)) s++;
  if (/[0-9]/.test(v)) s++;
  if (/[^A-Za-z0-9]/.test(v)) s++;
  return s;
}
const GRADE_TEXT = ["", "Weak", "Fair", "Good", "Strong", "Very strong"];

// Covers every score 0..5.
const CASES = [
  "a",
  "abc",
  "abcdefg", // score 0
  "abcdefgh",
  "ab12", // score 1
  "abcdefghijkl", // score 2
  "Abcdefgh!", // score 3
  "Abcdefghijk1", // score 4
  "Str0ng!Passw0rd#X",
  "Abcdefghijk1!", // score 5
];

describe("updatePasswordStrength — label agrees with the field and the bar", () => {
  it("G1 empty field: label is empty and no bar is filled", () => {
    const r = realUpdate("");
    expect(r.label).toBe("");
    expect(r.filled).toBe(0);
  });

  it("G2 a score-0 password is never labelled (typing 'a' used to read 'Very strong')", () => {
    for (const v of ["a", "abc", "abcdefg"]) {
      expect(scoreOf(v), `case "${v}" must score 0`).toBe(0);
      const r = realUpdate(v);
      expect(r.label, `typed "${v}"`).toBe("");
      expect(r.filled, `bars for "${v}"`).toBe(0);
    }
  });

  it("G3 label grade equals the rule score for every typed password", () => {
    for (const v of CASES) {
      const r = realUpdate(v);
      expect(GRADE_TEXT.indexOf(r.label), `label for "${v}"`).toBe(scoreOf(v));
    }
  });

  it("G4 bar fills min(4, score) segments and never more than the score", () => {
    for (const v of CASES) {
      const r = realUpdate(v);
      expect(r.filled, `bars for "${v}"`).toBe(Math.min(4, scoreOf(v)));
      expect(r.filled, `bars for "${v}"`).toBeLessThanOrEqual(scoreOf(v));
    }
  });

  it("G5 a score-5 password still reads 'Very strong' over a full bar", () => {
    for (const v of ["Str0ng!Passw0rd#X", "Abcdefghijk1!"]) {
      expect(scoreOf(v), `case "${v}" must score 5`).toBe(5);
      const r = realUpdate(v);
      expect(r.label, `label for "${v}"`).toBe("Very strong");
      expect(r.filled, `bars for "${v}"`).toBe(4);
    }
  });
});
