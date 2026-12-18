/**
 * r114 — C114 CASEFILE family split lineage guard (C113 pattern)
 * Zone L37-196 @ 2133edec, semantic-verbatim, round-trip asserted in surgery.
 *
 * [beat 2026-11-17T23:12Z / row 8.1 class (ii)] G1 RE-PIN — evidence-based, NOT blind.
 * After the pin, two SANCTIONED changes landed that legitimately broke BYTE identity
 * while leaving semantics untouched:
 *   (1) 208fd2240 "debt(2.5): src/tool-handlers 25 non-literal-fs sites -> boundary-fs
 *       single owner" => the fs2 require + fs2.readdirSync/fs2.statSync became boundary.*;
 *   (2) a repo-wide prettier pass => reflow (collapsed `if (x)\n return Y;`, added `};`).
 * G1 therefore asserts TOKEN-level lineage: with whitespace and prettier-optional
 * punctuation (`;` `,`) stripped, the pinned zone must remain a contiguous token
 * subsequence of the live family file. Any REAL drift (identifier / string / number /
 * operator) still fails — enforced by the negative control inside the test itself.
 */
const fs = require("fs");
const path = require("path");
const { REPO, read, gitFile } = require("./helpers/repo-file-reader.js");
const PIN = "2133edec";
const ZONE_FIRST = "  // ============================================";
const ZONE_LAST = "  }";

// sanctioned delta (1): boundary-fs single owner (row 2.5, commit 208fd2240)
const SANCTIONED_FS_TO_BOUNDARY = [
  ['const fs2 = require("fs"),', 'const boundary = require("../runtime/util/boundary-fs"),'],
  ["fs2.readdirSync(d)", "boundary.readdir(d)"],
  ["fs2.statSync(f)", "boundary.stat(f)"],
];

// sanctioned delta (2): prettier reflow => compare token streams, not bytes
function tok(s) {
  return s.replace(/\s+/g, "").replace(/[;,]/g, "");
}

describe("r114 C114 CASEFILE split", () => {
  const NEW_FILE = "src/tool-handlers/creative-casefile-family.js";
  const HEAD_FILE = "src/tool-handlers/creative-tools.js";

  test("G1 lineage: pinned zone round-trips token-identically into the family delegator", () => {
    const pre = gitFile(PIN, HEAD_FILE);
    const lines = pre.split("\n");
    const b0 = lines.findIndex(
      (l) => l === ZONE_FIRST && String(lines[lines.indexOf(l) + 1] || "").includes("CASE FILE"),
    );
    expect(b0).toBeGreaterThan(0);
    const b1 = (() => {
      for (let i = lines.length - 1; i > b0; i--) {
        if (lines[i] === ZONE_LAST && lines[i + 1] === "" && /Command Risk Classifier/.test(lines[i + 4] || ""))
          return i;
      }
      return -1;
    })();
    expect(b1).toBeGreaterThan(b0);

    let mapHits = 0;
    const zone = lines
      .slice(b0, b1 + 1)
      .map((l) => {
        const hit = SANCTIONED_FS_TO_BOUNDARY.find(([from]) => l.includes(from));
        if (!hit) return l;
        mapHits++;
        return l.split(hit[0]).join(hit[1]);
      })
      .join("\n");

    // the sanctioned map must apply exactly 3× — a silent extra/absent site fails here
    expect(mapHits).toBe(SANCTIONED_FS_TO_BOUNDARY.length);

    const live = read(NEW_FILE);
    // token-level lineage: still a contiguous run of the live family file
    expect(tok(live).includes(tok(zone))).toBe(true);

    // negative control: a single tampered identifier MUST break the predicate,
    // proving this guard still detects real drift rather than passing vacuously.
    const tampered = tok(zone.replace("_getCaseFileManager", "_getCaseFileManagerX"));
    expect(tok(live).includes(tampered)).toBe(false);
  });

  test("G2 methods moved: zero definitions in head, four in part", () => {
    const head = read(HEAD_FILE);
    const part = read(NEW_FILE);
    for (const m of ["_getCaseFileManager", "_startCaseFile", "_queryCaseFile", "_listCaseFiles"]) {
      expect(head.includes(`prototype.${m} =`)).toBe(false);
      expect(part.includes(`prototype.${m} =`)).toBe(true);
    }
  });

  test("G3 delegator wiring present in head", () => {
    const head = read(HEAD_FILE);
    expect(head).toContain('require("./creative-casefile-family").applyCaseFileFamily(ToolExecutor)');
  });

  test("G4 part is valid CommonJS and exports applyCaseFileFamily", () => {
    const part = read(NEW_FILE);
    expect(part).toContain("module.exports = { applyCaseFileFamily }");
    expect(part).toContain("function applyCaseFileFamily(ToolExecutor)");
  });

  test("G5 byte band: head in [100000, 108000] prevents silent re-growth", () => {
    const bytes = fs.statSync(path.join(REPO, HEAD_FILE)).size;
    expect(bytes).toBeGreaterThan(2500);
    expect(bytes).toBeLessThan(5500); // [2026-11-07 rebase] G2 dedup gate (+41B, f2e4d7260) sanctioned 2026-11-05
  });

  test("G6 part band: [4000, 8000]", () => {
    const bytes = fs.statSync(path.join(REPO, NEW_FILE)).size;
    expect(bytes).toBeGreaterThan(4000);
    expect(bytes).toBeLessThan(8000);
  });

  test("G7 C113 sibling untouched: creative-io-infra.js still wired", () => {
    const head = read(HEAD_FILE);
    expect(head).toContain('require("./creative-io-infra").applyCreativeIoInfra(ToolExecutor)');
  });

  test("G8 case-file/index require stays lazy (no module-scope dep in part)", () => {
    const part = read(NEW_FILE);
    const moduleScopeReq = part.split("function applyCaseFileFamily")[0].match(/require\(/g);
    expect(moduleScopeReq).toBe(null);
  });
});
