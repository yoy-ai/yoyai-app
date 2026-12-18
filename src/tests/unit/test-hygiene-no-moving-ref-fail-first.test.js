"use strict";

/**
 * P3-90 — guard: a test may not prove a fix by reading a MOVING ref.
 *
 * Twice today a "fail-first" assertion read the *remote* branch instead of
 * history:
 *   - P3-85 G6: `git show HEAD:agent.js`            → red the moment main moved
 *   - P3-89 G7: `git show origin/main:local-embedder.js` → red the moment the
 *     fix itself merged (the assertion said "the OLD handshake is still in
 *     main", which the merge falsified by definition)
 *
 * Both turned `origin/main` permanently red, and the team rule is "only push
 * when the suite is green" — so one self-defeating test blocks every agent.
 *
 * The correct shape is to pin the commit that INTRODUCED the fix and assert
 * its parent (immutable), e.g.
 *
 *   const intro = git(["log", "-S", "<new token>", "--format=%H", "--", "<file>"]).pop();
 *   const old = git(["show", `${intro}^:<file>`]);
 *   expect(old).toContain("<old token>");
 *
 * This guard scans the test tree for `git show origin/<branch>` and fails with
 * the offending file:line. It deliberately allows `git show HEAD:<file>` for
 * pinned-zone contracts (a split guard must hold at *any* HEAD), which is why
 * only remote-tracking refs are banned.
 */

const fs = require("fs");
const path = require("path");

const TESTS_ROOT = path.join(__dirname, "..");
const SELF = path.basename(__filename);

// Built from parts so this file does not match its own scan.
// P3-90b: two layers, both measured necessary.
//   1. NEEDLE allows anything (non-newline) between `git` and `show`, closing
//      flag interposition:  'git -C ' + JSON.stringify(WT) + ' show origin/<b>:<f>'
//   2. normalize() de-quotes the line, closing quote/array-syntax dodges.
// The legacy needle is kept only so the regression test can prove the hole.
const LEGACY_PARTS = ["git", "show", "origin/"];
const LEGACY_NEEDLE = new RegExp(LEGACY_PARTS.join("\\s+"));

// Built from parts so this file does not match its own scan.
const NEEDLE = new RegExp("git\\b[^\\n]*\\bshow\\s+origin/");

// Quotes, commas and grouping punctuation are syntax, not intent: strip them so
// a ref hidden behind call shape still reads as `git show origin/<branch>`.
function normalize(line) {
  return line.replace(/["'`,()[\]{};]/g, " ").replace(/\s+/g, " ");
}

function walk(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      walk(full, out);
    } else if (entry.name.endsWith(".js")) {
      out.push(full);
    }
  }
  return out;
}

describe("P3-90 — test hygiene: fail-first proofs must not read a moving ref", () => {
  test("the scan actually sees the test tree (not a vacuous pass)", () => {
    const files = walk(TESTS_ROOT, []);
    expect(files.length).toBeGreaterThan(100);
    expect(files.some((f) => f.endsWith("p3-89-embedder-coldload-race.test.js"))).toBe(true);
  });

  test("no test asserts against a remote-tracking branch", () => {
    const offenders = [];
    for (const file of walk(TESTS_ROOT, [])) {
      if (path.basename(file) === SELF) continue;
      const text = fs.readFileSync(file, "utf8");
      const lines = text.split("\n");
      for (let i = 0; i < lines.length; i++) {
        const code = lines[i].trim();
        // Comment lines are prose (post-mortems cite the old shape); only code counts.
        if (code.startsWith("//") || code.startsWith("*") || code.startsWith("/*")) continue;
        if (NEEDLE.test(normalize(lines[i]))) {
          offenders.push(`${path.relative(TESTS_ROOT, file)}:${i + 1}: ${lines[i].trim()}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  test("the ban message tells the author what to do instead", () => {
    const src = fs.readFileSync(__filename, "utf8");
    expect(src).toContain("git log");
    expect(src).toContain("intro}^:");
  });
  test("the hardened needle catches the shapes that beat the old one (P3-90b regression)", () => {
    const ref = ["origin", "main:x.js"].join("/");
    // Shape A — flag interposition via concatenation. The real hole: r207 /
    // r209 / r210 all used it and none was caught automatically.
    const shapeA = [
      ["  const out = execSync('git -C ' + JSON", "ify(WT) + ' "].join(""),
      ["show", " "].join(""),
      ref + "');",
    ].join("");
    expect(LEGACY_NEEDLE.test(normalize(shapeA))).toBe(false); // the hole, proven
    expect(NEEDLE.test(normalize(shapeA))).toBe(true); // the fix, proven
    // Shape B — array-call syntax: de-quoting alone already closes it.
    const shapeB = ["git([", JSON.stringify("show"), ", ", JSON.stringify(ref), "])"].join("");
    expect(NEEDLE.test(normalize(shapeB))).toBe(true);
    // Plain shape must stay caught by both needles.
    const plain = ["git", JSON.stringify("show"), ref].join(" ");
    expect(LEGACY_NEEDLE.test(normalize(plain))).toBe(true);
    expect(NEEDLE.test(normalize(plain))).toBe(true);
  });
});
