/**
 * [W1110-A70] pin — probeGitCommitState() index-lock probe catch leaves a
 * bounded trail (silent-catch sweep; census src/runtime/git-commit-timeout-state.js:111).
 *
 * The existsSync probe catch was `catch (_e) { state.indexLock = null; }` — a
 * probe failure (non-string dir, fs error) downgraded the "index.lock exists =>
 * a git process still holds the repo" diagnostic to null with zero trail, in
 * the exact message the agent reads mid-timeout (P3-188). Pins: named catch +
 * bounded warn, null semantics unchanged, no silent catch left in the file,
 * and the probe still never throws.
 */
const fs = require("fs");
const path = require("path");

describe("W1110-A70 git-commit-timeout-state probe trail", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "..", "runtime", "git-commit-timeout-state.js"), "utf8");

  test("A70-1: index-lock catch is named, carries the sentinel and a bounded console.warn", () => {
    const m = src.match(/catch \(e\) \{[\s\S]*?\/\/ \[W1110-A70\][\s\S]*?state\.indexLock = null;\s*console\.warn\(/m);
    expect(m).toBeTruthy();
    expect(src).toContain('"[git-commit-state] index-lock probe failed:"');
    const warnBlock = src.slice(src.indexOf("[git-commit-state] index-lock probe failed:"));
    expect(warnBlock).toContain(".slice(0, 200)");
    expect(warnBlock).toContain(".slice(0, 120)");
  });

  test("A70-2: null semantics unchanged — indexLock=null stays BEFORE the warn, catch never rethrows", () => {
    const m = src.match(/catch \(e\) \{[\s\S]*?state\.indexLock = null;\s*console\.warn\(/m);
    expect(m).toBeTruthy();
    const catchBody = src.match(/} catch \(e\) \{([\s\S]*?)\n  \}/);
    expect(catchBody).toBeTruthy();
    expect(catchBody[1]).not.toMatch(/\bthrow\b/);
  });

  test("A70-3: anti-regression — no silent catch remains anywhere in the file", () => {
    const silent = src.match(/catch\s*\((?:_|)\)\s*\{\s*\}/g);
    expect(silent).toBeNull();
  });

  test("A70-4: functional — a failing existsSync probe still never throws and warns once", () => {
    const { probeGitCommitState } = require("../../runtime/git-commit-timeout-state");
    const warns = [];
    const origWarn = console.warn;
    console.warn = (...a) => warns.push(a.join(" "));
    try {
      // path.join(null, ...) throws TypeError inside the existsSync probe —
      // previously swallowed to null silently; now must warn and return state.
      const s = probeGitCommitState(null);
      expect(s).toBeTruthy();
      expect(s.indexLock).toBe(null);
    } finally {
      console.warn = origWarn;
    }
    expect(warns.length).toBe(1);
    expect(warns[0]).toContain("[git-commit-state] index-lock probe failed:");
  });
});
