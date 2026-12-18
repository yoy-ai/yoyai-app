/**
 * Guard: legacy workspace path keys must not be used by non-test, non-definition code.
 *
 * Context — David's 5-folder redesign (commit 4cf800b7, 2026-09-25) repointed the
 * canonical IN/OUT zones (userWorks/media -> output/<month>, inboxDated -> inbox/<month>).
 * Six callers were still writing the retired keys, splitting the OUT zone.
 * Fay migrated them (2026-09-25). This test stops the regression.
 *
 * Retired keys:  generatedImages, generatedDiagrams, inboxDocuments, inboxPhotos
 * Allowed only in:  src/runtime/paths.js (canonical definitions, kept for back-compat)
 *                   anything under src/tests/
 */
const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "..", "..");
const RETIRED = ["generatedImages", "generatedDiagrams", "inboxDocuments", "inboxPhotos"];

function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".git") continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else if (e.name.endsWith(".js")) out.push(full);
  }
  return out;
}

describe("legacy path-key migration guard", () => {
  it("no non-test, non-definition file uses a retired workspace path key", () => {
    const files = walk(SRC, []);
    const offenders = [];
    for (const f of files) {
      const rel = path.relative(SRC, f);
      if (rel.startsWith("tests" + path.sep) || rel.includes(path.sep + "tests" + path.sep)) continue;
      if (rel === path.join("runtime", "paths.js")) continue; // canonical defs kept on purpose
      const txt = fs.readFileSync(f, "utf8");
      for (const k of RETIRED) {
        if (txt.includes('"' + k + '"') || txt.includes("'" + k + "'")) {
          offenders.push(rel + " -> " + k);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the new canonical zone keys exist and resolve to month-bucketed IN/OUT dirs", () => {
    const { getPath } = require("../../runtime/paths");
    const d = "/tmp/yoy-paths-guard";
    const out = getPath("outputDated", d);
    const inn = getPath("inboxDated", d);
    // getPath joins with path.sep (backslash on win32) — normalise to forward
    // slashes so the canonical-form regex holds on POSIX AND Windows.
    expect(out.split(path.sep).join("/")).toMatch(/workspace\/output\/\d{4}-\d{2}$/);
    expect(inn.split(path.sep).join("/")).toMatch(/workspace\/inbox\/\d{4}-\d{2}$/);
    // high-level aliases must agree with the OUT zone
    expect(getPath("userWorks", d)).toBe(out);
    expect(getPath("media", d)).toBe(out);
  });
});
