/**
 * W1110-A102 — code-intel family sentinel vocabulary (audit pin)
 *
 * Companion to w1110-a102-execcodeintel-sentinel.test.js, which pins "no no-op
 * catch + single _opt owner". This one pins the family-wide invariant: every
 * failure path here either REPORTS (optional step, bounded) or RETURNS an error
 * object (tool arm) — nothing is swallowed, nothing escapes into a bare stack.
 *
 * DEBT BEAT 2026-11-13: the previous version window-searched for literal
 * comment text ("best-effort: …") beside each catch. That was comment
 * archaeology — it proved a comment was written, not that a failure was
 * observable, and it went red when the file got STRICTLY SAFER. Mechanism now.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const FILE = path.resolve(__dirname, "../../tool-handlers/executor-code-intel-family.js");
const src = fs.readFileSync(FILE, "utf-8");

describe("W1110-A102 code-intel family sentinel vocabulary", () => {
  it("A102-1..3: each optional step reports under its own label", () => {
    expect(src).toContain('_opt("read-original", () => (original = _fsRead(');
    expect(src).toMatch(/_opt\("syntax-check"[\s\S]{0,160}checkSyntax/);
    expect(src).toMatch(/_opt\("change-log"[\s\S]{0,600}_fsAppend/);
  });

  it("A102-4: anti-regression — a no-op catch anywhere is a hard failure", () => {
    const bare = /\bcatch\s*\([^)]*\)\s*\{\s*(?:\/\/[^\n]*\s*|\/\*[\s\S]*?\*\/\s*)*\}/g;
    const offenders = [];
    let m;
    while ((m = bare.exec(src)) !== null) offenders.push(m[0].replace(/\s+/g, " ").slice(0, 60));
    expect(offenders, `bare catches (swallowed errors): ${offenders.join(" | ")}`).toEqual([]);
  });

  it("A102-5: arm failures stay error objects with stable operator-facing labels", () => {
    // one owner, original wording preserved: "<tool> failed: <msg>"
    expect(src).toContain('label + " failed: " + e.message');
    for (const l of ["analyze_project", "query_project", "impact_analysis", "search_code", "check_syntax"]) {
      expect(src).toContain(`_piCall("${l}"`);
    }
  });

  it("A102-6: module surface lock", () => {
    expect(src.trim().endsWith("module.exports = { applyCodeIntelFamily };")).toBe(true);
  });
});
