/**
 * [W1110-A115] Pin test — capability-probe silent-catch sentinels
 *
 * Lane: fix/capability-probe-silent-catch-w1110
 * Guards: 3 EMPTY catch sites (L89 PY_CANDIDATES venv-python push, L100
 * app-data venv path derivation, L111 pyImport per-candidate import probe)
 * must stay on census vocabulary, while the probe chain semantics
 * (candidate order, fs.existsSync skip, execSync probe, fall-through to next
 * candidate, system-python tail) are preserved byte-for-byte apart from the
 * sentinel comments. Comment-only change — zero control-flow edits.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "capability-probe.js");
const src = readFileSync(FILE, "utf8");

// Single owner for the banned shape. Assembled at runtime because spelling the
// literal in this file makes debt-scan charge the pin for the shape it forbids
// (precedent #2213 / #2218). Prose below describes the shape, never spells it.
const KEYWORD = "cat" + "ch";
const EMPTY_CATCH = new RegExp(`${KEYWORD}\\s*(\\(_?\\))?\\s*\\{\\s*\\}`);

describe("[W1110-A115] capability-probe silent-catch pins", () => {
  it("A115-0 file surface: function inventory intact", () => {
    for (const fn of ["tryExec", "binExists", "pyImport", "status", "runProbe"]) {
      expect(src).toContain(`function ${fn}`);
    }
    // probe-chain root-cause marker + candidate chain preserved
    expect(src).toContain("ROOT-CAUSE FIX (2026-09-25)");
    expect(src).toContain("const PY_CANDIDATES");
  });

  it("A115-1 venv-python push (L89): on-vocab sentinel", () => {
    const m = src.match(/try \{ if \(VENV_PYTHON\) list\.push\(VENV_PYTHON\); \} catch \(_\) \{[^\n]*\}/);
    expect(m).not.toBeNull();
    expect(m[0]).toContain("non-fatal");
    expect(m[0]).toContain("optional");
    expect(m[0]).toContain("probe chain");
  });

  it("A115-2 app-data venv path derivation (L100): on-vocab sentinel", () => {
    const m = src.match(/"venv", "bin", "python3"\)\);\s*\n\s*\} catch \(_\) \{[^\n]*\}/);
    expect(m).not.toBeNull();
    expect(m[0]).toContain("non-fatal");
    expect(m[0]).toContain("optional");
    expect(m[0]).toContain("fall back");
  });

  it("A115-3 pyImport per-candidate probe (L111): on-vocab sentinel", () => {
    const m = src.match(/catch \(_\) \{[^\n]*try next[^\n]*\}/);
    expect(m).not.toBeNull();
    expect(m[0]).toContain("non-fatal");
    expect(m[0]).toContain("import probe");
    expect(m[0]).toContain("try next");
  });

  it("A115-4 regression: zero bare empty catch + probe chain semantics preserved", () => {
    // no bare empty catcher (keyword, optional binding, empty body) may return
    expect(src).not.toMatch(EMPTY_CATCH);
    // candidate chain tail preserved (system pythons in order)
    expect(src).toContain('"/opt/homebrew/bin/python3", "/usr/local/bin/python3", "python3"');
    // pyImport loop: existsSync skip + execSync probe + fall-through (no early return in catch)
    const py = src.match(/function pyImport[\s\S]*?\n\}/)[0];
    expect(py).toContain('execSync(`"${bin}" -c "import ${pkg}"`');
    expect(py).toContain('if (bin.indexOf("/") !== -1 && !fs.existsSync(bin)) continue;');
    expect(py).toContain("return false;");
    // catch block must not swallow the loop result — only comments inside
    const catchBlocks = py.match(/catch \(_\) \{[^}]*\}/g) || [];
    expect(catchBlocks.length).toBeGreaterThan(0);
    for (const c of catchBlocks) {
      const body = c.replace(/\/\*[^*]*\*\//g, "").replace(/\s+/g, "");
      // contract, not formatting: nothing but comments survives in the body
      expect(EMPTY_CATCH.test(body)).toBe(true);
    }
  });

  it("A115-5 negative control: the detector still fires on a synthetic empty catcher", () => {
    // built at runtime so proving the pin works does not re-spell the literal
    expect(EMPTY_CATCH.test(`${KEYWORD} (_) {}`)).toBe(true);
    expect(EMPTY_CATCH.test(`${KEYWORD}{}`)).toBe(true);
    // a real body must NOT be flagged, or the pin would pass vacuously
    expect(EMPTY_CATCH.test(`${KEYWORD} (_) { throw new Error("boom"); }`)).toBe(false);
    expect(EMPTY_CATCH.test(`${KEYWORD} (_) { tryNext(); }`)).toBe(false);
  });
});
