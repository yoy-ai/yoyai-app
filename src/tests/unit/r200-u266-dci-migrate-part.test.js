/**
 * r200-u266-dci-migrate-part.test.js — AME u266 seam-1 part guard: dci-index-migrate.js
 *
 *   G1 part     : exists, 195 lines, LF-only
 *   G2 sha256   : part content sha256 pin
 *   G3 owners   : 7 per-zone owners + single _readIfExists read owner + sequence orchestrator
 *   G4 exports  : createMigrateV1toV2 only
 *   G5 runtime  : require real module; factory typeof function; product typeof function named migrateV1toV2
 *   G6 host     : host references part exactly twice (comment + require) with dep injection
 *
 * [2026-11-16 fay debt-t2xx] Prior G1(176L)/G2(sha1)/G3(159L verbatim fn sha1) were byte-pins
 * on the cognitive-complexity-43 monolith itself — refreshed to a sha256 pin of the split
 * structure (7 zone owners, complexity 43 -> 8). Behaviour contract unchanged: V1 files never
 * deleted; per-zone failures recorded in result.errors, never thrown.
 *
 * Standalone: node r200-u266-dci-migrate-part.test.js
 */
"use strict";
const fs = require("fs");
const path = require("path");
const assert = require("assert");

const PART = path.join(__dirname, "..", "..", "runtime", "sdk", "dci-index-migrate.js");
const HOST = path.join(__dirname, "..", "..", "runtime", "sdk", "dci-index.js");
const part = fs.readFileSync(PART, "utf8");
const host = fs.readFileSync(HOST, "utf8");
const sha256 = (s) => require("crypto").createHash("sha256").update(s).digest("hex");
const occ = (s, sub) => s.split(sub).length - 1;

// [2026-11-04 alex] Converted from a plain node script: it used to end in
// throw new Error('unexpected exit code: fail ? 1 : 0') with no describe/it, so vitest aborted the file
// ("process.exit unexpectedly called") and none of the pins ever ran.
describe("r200 - u266 dci-index-migrate part guard", () => {
  it("6 checks pin the migrate part (195L zone-owner split, sha256)", () => {
const tally = require("./helpers/try-tally")();
const t = tally.t;

console.log("r200 u266 dci-index-migrate part guard");
t("G1 part: exists, 195 lines, LF-only", function () {
  assert(occ(part, "\n") === 195, "LF count = " + occ(part, "\n"));
  assert(part.indexOf("\r") < 0, "part CR present");
});
t("G2 part sha256 pin (a7cdc4c404a463ec050b4b825d65df0943a6c39c319a8e898f4976aa7c132f36)", function () {
  assert(sha256(part) === "a7cdc4c404a463ec050b4b825d65df0943a6c39c319a8e898f4976aa7c132f36", "sha256 = " + sha256(part));
});
t("G3 owners: 7 zone owners + single _readIfExists + orchestrator sequence", function () {
  for (const owner of ["_migrateKnowledge", "_migrateIdentity", "_migrateWakeup", "_migrateSoul", "_migrateCapsules", "_migrateMemoryMd", "_migrateDailyLogs"]) {
    assert(occ(part, "function " + owner + "(") === 1, owner + " def count " + occ(part, "function " + owner + "("));
  }
  assert(occ(part, "function _readIfExists(") === 1, "_readIfExists def count " + occ(part, "function _readIfExists("));
  const seq = part.match(/function migrateV1toV2\(dataDir\) \{[\s\S]*?return result;\n\}/);
  assert(seq, "orchestrator body missing");
  const calls = (seq[0].match(/_migrate[A-Z]\w+\(dataDir, result\);/g) || []).length;
  assert(calls === 7, "orchestrator zone calls = " + calls);
});
t("G4 exports: createMigrateV1toV2 only", function () {
  assert(/module\.exports = \{ createMigrateV1toV2 \};/.test(part), "exports shape changed");
});
t("G5 runtime: factory + product function", function () {
  const m = require(PART);
  assert(typeof m.createMigrateV1toV2 === "function", "factory typeof " + typeof m.createMigrateV1toV2);
  const fn = m.createMigrateV1toV2({ DCI_DIRS: { longTerm: "x", projects: "x", dailyLog: "x" }, ensureDirs: function () {} });
  assert(typeof fn === "function", "product typeof " + typeof fn);
  assert(fn.name === "migrateV1toV2", "product name " + fn.name);
});
t("G6 host wiring: single part require with dep injection", function () {
  assert(occ(host, "dci-index-migrate") === 2, "host part refs = " + occ(host, "dci-index-migrate"));
  assert(/createMigrateV1toV2\(\{ DCI_DIRS, ensureDirs \}\)/.test(host), "injection lost");
});

tally.report("r200", 4);
  });
});
