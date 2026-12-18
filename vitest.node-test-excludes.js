// vitest.node-test-excludes.js — ROOT-CAUSE FIX for the "two test runners share one glob root" defect.
//
// WHY (Charles, 2026-11-23 12:4x, ledger row OPS/test-runner-coupling-handled-by-growing-exclude-list).
// vitest.config.js used a hand-maintained exclude list of test FILE names. Every new file written with
// require("node:test") that landed under src/tests/unit/** was collected by the vitest glob, found no vitest
// suite inside, and reported "No test suite found in file …" — a red file that tested nothing. The fix each
// time was "add one more exact line", which is a per-format special case, not a fix: the class is runner
// mismatch and the next author pays the same tax.
//
// The correct shape recorded in the ledger is "gate the glob on a runner marker". This module is that gate:
// vitest asks it which files under src/tests/unit are node:test-only and excludes exactly those. No wildcard,
// no hand-maintained name list, and a 4th/5th/50th node:test file needs no config edit.
//
// Detection rules (must stay identical to what runner-coupling-guard.test.js asserts):
//   - file imports node:test IN CODE - comments are stripped before the markers are matched
//     (require("node:test") or from "node:test")
//   - and does NOT import vitest              -> dual-import files keep running under vitest
//   - and does NOT use the dual-runner shim   -> `typeof globalThis.test === "function" ? … : require("node:test")`
//     works under both runners, so excluding it would silently drop real vitest coverage.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// [2026-12-18 mac-dark-1218, port of window 3c5445c3a] PLATFORM-CORRECT PATH DECODE.
// new URL(".", import.meta.url).pathname is "/C:/Users/…/" on Windows (and percent-encoded wherever
// the checkout path carries a space or other special character). path.join() of that is a directory that
// does not exist, readdirSync threw, the catch returned [], vitest.config.js spread an empty array, and
// every node:test-only file under src/tests/unit was collected by the vitest glob and reported
// "No test suite found in file …" — a gate that excluded NOTHING while reporting success. On a plain
// macOS/Linux path the two spellings agree, so this is a no-op there. fileURLToPath is the correct decode.
const UNIT_DIR = path.join(fileURLToPath(new URL(".", import.meta.url)), "src", "tests", "unit");

/**
 * [2026-12-18 mac-dark-1218, port of window 9aa725be6 (#1113)] COMMENT-BLIND ON PURPOSE (measured: 18 files
 * were mis-excluded on this lineage).
 * The marker regexes below used to run over the raw text, so a file whose HEADER says
 * `// (was require("node:test") - vitest cannot collect node:test suites)` - a plain vitest file
 * using globals:true - was classified node:test-only and dropped out of the vitest glob. It then
 * ran nowhere: vitest excluded it, and under `node` it dies with "test is not defined". 18 files
 * were in that state on this tree: all twelve provider-adapter suites (w5a-w5l), w1-provider-native,
 * w3-cache-unblock, w4-anthropic-refine, w6-think-replay, audit-unref-member-pins and
 * w1110-a134-runtime-lifecycle-kill-visibility - dark here since the gate landed (2026-11-23).
 * runner-coupling-guard.test.js already stripped comments for the SAME decision in its own
 * helper - the detector did not. Same rule, one owner: strip here, once.
 *
 * RULE (the window rule, kept): a comment opener is trusted only when no quote character precedes
 * it on its line, so a `//` or a block opener inside a string literal can never start a "comment".
 * When in doubt the text is KEPT: a false "node:test-only" is a dark file, a missed comment is at
 * worst the old behaviour. A line comment drops the rest of its line; a block comment drops exactly
 * itself, across as many lines as it spans, and code after its close is kept.
 *
 * ONE DELIBERATE DIFFERENCE from the window shape - COMMENTS ARE FOUND LEFT TO RIGHT, NOT BY TWO
 * REGEX PASSES. The window function ran the block-comment regex over the whole file FIRST and cut
 * line comments second. A line comment that merely CONTAINS a block opener - the globs
 * "src/tests/unit/**" or "src/preload-parts/*.js" in a file header; 43 unit files on this tree
 * carry one - then opened a phantom block comment that swallowed every line up to the next close,
 * the file's real imports included. Measured here: w357-g5b-g5c-bridge-controls.test.js (header
 * glob, line 16) and runner-coupling-guard.test.js (header glob, line 3) both lost their
 * `import … from "vitest"`. Such a file stays in the glob only while no node:test marker is left
 * in its visible code - one string literal that says require("node:test") makes it "node:test-only"
 * and dark again, the exact defect this function removes. Scanning each line in order removes the
 * line comment before the block scan can see the glob inside it.
 *
 * Still not understood (accepted, same as any regex rule): regex literals, and a line or block
 * opener inside a multi-line template literal. Both can only make this function drop MORE text,
 * and an import line - which is what the decision turns on - is not written after either.
 */
export function stripComments(src) {
  const out = [];
  let inBlock = false; // an unclosed block comment started on an earlier line
  for (const line of String(src).split(/\r?\n/)) {
    let rest = line;
    if (inBlock) {
      const end = rest.indexOf("*/");
      if (end === -1) {
        out.push("");
        continue;
      }
      inBlock = false;
      rest = rest.slice(end + 2); // code may follow the close on the same line
    }
    for (;;) {
      // earliest opener on the line; trusted only when no quote precedes it
      const lineAt = rest.indexOf("//");
      const blockAt = rest.indexOf("/*");
      let open = lineAt;
      if (open === -1 || (blockAt !== -1 && blockAt < open)) open = blockAt;
      if (open === -1 || /["'`]/.test(rest.slice(0, open))) break; // keep the line as it is
      if (rest[open + 1] === "/") {
        rest = rest.slice(0, open); // line comment: the rest of the line is comment
        break;
      }
      const close = rest.indexOf("*/", open + 2);
      if (close === -1) {
        inBlock = true;
        rest = rest.slice(0, open);
        break;
      }
      rest = rest.slice(0, open) + rest.slice(close + 2); // block closed on this line: keep looking
    }
    out.push(rest);
  }
  return out.join("\n");
}

const VITEST_IMPORT = /(?:from\s+["']vitest["']|require\(\s*["']vitest["']\s*\))/;
const DUAL_RUNNER = /globalThis\.(test|describe|it)\b/;
const NODE_TEST_IMPORT = /require\(\s*["']node:test["']\s*\)|from\s+["']node:test["']/;

export function isNodeTestOnly(filePath) {
  let src;
  try {
    src = fs.readFileSync(filePath, "utf8");
  } catch {
    return false;
  }
  const code = stripComments(src);
  if (VITEST_IMPORT.test(code)) return false;
  if (DUAL_RUNNER.test(code)) return false;
  return NODE_TEST_IMPORT.test(code);
}

/** Absolute paths of node:test-only files under src/tests/unit. */
export function nodeTestOnlyFiles(dir = UNIT_DIR) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (err) {
    // Do NOT return [] here. An unreadable scan used to look identical to "no node:test files",
    // which meant a broken path produced a silently green exclude gate while the vitest glob
    // collected every node:test file and reported "No test suite found" reds. A gate that
    // cannot read its input must fail loudly.
    throw new Error(
      `[vitest.node-test-excludes] cannot scan ${dir} (${err && err.code ? err.code : err}). ` +
        `The runner-marker gate is UNVERIFIED, not clean — fix UNIT_DIR before running vitest.`,
    );
  }
  return names
    .filter((n) => n.endsWith(".test.js"))
    .map((n) => path.join(dir, n))
    .filter(isNodeTestOnly);
}

/** Glob-shaped exclude entries vitest can consume directly. */
export function nodeTestExcludes(dir = UNIT_DIR) {
  return nodeTestOnlyFiles(dir).map((p) => `**/src/tests/unit/${path.basename(p)}`);
}
