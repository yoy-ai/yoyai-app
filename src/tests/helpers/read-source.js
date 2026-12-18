/**
 * Single owner for "read a source file by repo-relative path" in unit tests.
 *
 * Why this exists: `fs.readFileSync(path.join(ROOT, rel), "utf8")` plus its
 * `ROOT = path.resolve(__dirname, "../../..")` constant had been hand-copied
 * byte-identical into 3 guard test files (silent-failure-guard,
 * empty-catch-guard, w1109-output-watcher-silent-catch). The copies are pure
 * plumbing — the invariant they serve (guards read the REAL source tree, not
 * a fixture) lives in one place now. helpers/ and unit/ are the same depth
 * (src/tests/*), so the "../../.." literal resolves identically here.
 */
import fs from "fs";
import path from "path";

const ROOT = path.resolve(__dirname, "../../..");

export function readSource(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}
