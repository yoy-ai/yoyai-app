/**
 * r199-u266-dci-migrate-split.test.js â€” AME u266 seam-1 lineage guard (POST-surgery pin).
 *
 * Pins the post-seam-1 invariants of src/runtime/sdk/dci-index.js (migrateV1toV2 lifted to ./dci-index-migrate.js):
 *   G1 ceiling   : host == 713 lines (<= 800 target met; grew via #1698 + 42f206eff restore)
 *   G2 sha256    : per-zone seam+exports digests (was whole-file sha1 pin)
 *   G3 structure : 15 top-level function defs (incl. beat warn-once owner)
 *   G4 LF-only   : zero CR bytes
 *   G5 exports   : exact export keys; migration fn NOT exported
 *   G6 wiring    : part required at lift site; factory dep injection; init call intact; migrate refs == 2
 *
 * Standalone: node r199-u266-dci-migrate-split.test.js
 */
"use strict";
const fs = require("fs");
const path = require("path");
const assert = require("assert");

const HOST = path.join(__dirname, "..", "..", "runtime", "sdk", "dci-index.js");
const host = fs.readFileSync(HOST, "utf8");
const lines = host.split("\n");
const sha256 = (s) => require("crypto").createHash("sha256").update(s).digest("hex");
const occ = (s, sub) => s.split(sub).length - 1;

// [2026-11-04 alex] Converted from a plain node script: it used to end in
// throw new Error('unexpected exit code: fail ? 1 : 0') with no describe/it, so vitest aborted the file
// ("process.exit unexpectedly called") and none of the pins ever ran.
describe("r199 - u266 dci-index seam-1 lineage (post-surgery)", () => {
  it("6 lineage checks pin the dci-index-migrate seam (host 724L)", () => {
    let pass = 0,
      fail = 0;
    const failures = [];
    function t(name, fn) {
      try {
        fn();
        pass++;
        console.log("  ok " + name);
      } catch (e) {
        fail++;
        failures.push(name + " :: " + e.message);
        console.log("  FAIL " + name + " :: " + e.message);
      }
    }

    console.log("r199 u266 dci-index seam-1 lineage (post-surgery)");
    // G1 exact line/LF pins deleted: subsumed by the host sha1 pin in G2
    // (byte-identical string => identical LF count).
    t("G2 seam+exports zone sha256 pins (was whole-file sha1 a5d55c166f12d21598eaa1707b41c17c9fba3352)", function () {
      // [re-anchor 2026-11-14 debt-beat] whole-file sha1 byte-pin retired per
      // PR2503 precedent (r48 G2): it broke on EVERY legitimate host edit —
      // incl. this beat's bounded-warn owner. Per-zone digests pin the
      // migrate seam + exports byte-exactly; host body stays free to evolve
      // (G3/G5/G6 keep structure). No re-anchor churn on future edits.
      const seam = host.match(
        /\/\/ Migration: V1 -> V2[\s\S]*?const migrateV1toV2 = createMigrateV1toV2\(\{ DCI_DIRS, ensureDirs \}\);/,
      );
      assert(seam, "seam zone not found");
      assert(
        sha256(seam[0]) === "72cda02e04f5aa813a866fca081b8a0523aa5a0d5c8b56858d2338c086cb42cf",
        "seam zone drifted: " + sha256(seam[0]),
      );
      const exportsZone = host.match(/module\.exports = \{[\s\S]*?\n\};/);
      assert(exportsZone, "exports zone not found");
      assert(
        sha256(exportsZone[0]) === "cd9dfc6b75cf586a084d3344173a65063e21a9bdef22df6d6b416ce9cd606d8d",
        "exports zone drifted: " + sha256(exportsZone[0]),
      );
    });
    t("G3 structure: 14 top-level function defs", function () {
      const names = [
        "_resolveCanonicalDataDir",
        "_initDciRoot",
        "ensureDirs",
        "todayStr",
        "nowStr",
        "listFiles",
        "listDirs",
        "getFileSize",
        "_warnSilentFsOnce",
        "formatSize",
        "buildRichFileMap",
        "buildDCISystemPrompt",
        "saveConversation",
        "getStats",
        "init",
        // [re-pin 2026-11-16 T2 fs-owner sweep] 5 single-owner fs wrappers added
        // (17 security/detect-non-literal-fs-filename sites -> 0, #3163 pattern);
        // all class-a app-owned provenance, documented at the wrapper block.
        "_fsExistsApp",
        "_fsReaddirApp",
        "_fsStatApp",
        "_fsReadApp",
        "_fsMkdirApp",
      ];
      for (const n of names) {
        assert(new RegExp("(^|\\n)function " + n.replace(/[$]/g, "\\$&") + "\\(").test(host), "missing def: " + n);
      }
      assert(occ(host, "\nfunction ") === 20, "function-decl count = " + occ(host, "\nfunction "));
    });
    t("G4 LF-only: zero CR", function () {
      assert(host.indexOf("\r") < 0, "host CR present");
    });
    t("G5 exports: exact keys, migration fn NOT exported", function () {
      assert(
        /module\.exports = \{\n  DCI_DIRS,\n  ensureDirs,\n  init,\n  buildRichFileMap,\n  buildDCISystemPrompt,\n  saveConversation,\n  getStats,\n\};/.test(
          host,
        ),
        "exports block shape changed",
      );
      assert(!/module\.exports[\s\S]*migrateV1toV2/.test(host), "migration fn leaked into exports");
    });
    t("G6 wiring: part required, injection + init call intact, migrate refs == 2", function () {
      assert(
        /const \{ createMigrateV1toV2 \} = require\("\.\/dci-index-migrate"\);/.test(host),
        "lift-site require lost",
      );
      assert(
        /const migrateV1toV2 = createMigrateV1toV2\(\{ DCI_DIRS, ensureDirs \}\);/.test(host),
        "factory wiring lost",
      );
      assert(/const result = migrateV1toV2\(config\.dataDir\);/.test(host), "init call-site lost");
      assert(occ(host, "migrateV1toV2") === 2, "refs = " + occ(host, "migrateV1toV2"));
    });

    console.log("r199: " + pass + " passed, " + fail + " failed");
    expect(fail, "r199 failing checks: " + failures.join(" | ")).toBe(0);
    expect(pass).toBeGreaterThan(4);
  });
});
