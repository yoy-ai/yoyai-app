/**
 * D11-F001 — verifier must not mistake a `//` inside a string for a line comment.
 *
 * FAIL-FIRST PROOF (regression for the defect fixed 2026-10-12):
 * verifyJavaScriptSyntax stripped single-line comments (`//…`) BEFORE stripping
 * string literals. Any URL/string containing `//` therefore deleted the REST of the
 * line — including real braces — producing a spurious "Unbalanced {} — off by 1"
 * (severity HIGH). verify() then sets passed=false, so the refine loop fired an
 * unnecessary refinement pass on an already-valid response (wasted tokens + latency).
 *
 * The fix strips string literals (and template literals) BEFORE comments.
 *
 * Uses Vitest globals (describe/it/expect).
 */
const { verifyJavaScriptSyntax } = require("../../runtime/loop-engine/verifier.js");

describe("D11-F001 — verifier string/comment stripping order", () => {
  it("accepts a balanced block whose URL string contains //", () => {
    const code = 'const go = (url) => { window.location = "https://yoyai.io/path"; };\nexport { go };';
    const r = verifyJavaScriptSyntax(code);
    expect(r.issues).toEqual([]);
    expect(r.valid).toBe(true);
  });

  it("accepts a single-line arrow with a URL string and a trailing brace", () => {
    const code = 'const handler = (e) => { fetch("https://api.example.com/v1"); };';
    const r = verifyJavaScriptSyntax(code);
    expect(r.valid).toBe(true);
  });

  it("still catches a genuinely unbalanced brace", () => {
    const code = "function f() { return { a: 1 };";
    const r = verifyJavaScriptSyntax(code);
    expect(r.valid).toBe(false);
    expect(r.issues.some((i) => /Unbalanced/.test(i.detail))).toBe(true);
  });
});
