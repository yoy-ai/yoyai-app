// r212 — u276 ms-office-native Excel-family split lineage guard
// Zone: _excelReadRange + _excelWriteRange + _excelExportPdf + _excelRunMacro (131L)
// Lifted byte-verbatim from ms-office-native.js L502-632 @ ac42abba3 (zone sha1 be952bb87815)
"use strict";
describe("r212-u276-ms-office-excel-split", () => {
  it("pins its invariants", async () => {
    const fs = require("fs");
    const path = require("path");
    // [2026-11-04] was a hardcoded author worktree (wt-ame-u276); resolve from the repo.
    const WT = require("path").resolve(__dirname, "../../..");
    const HOST_P = path.join(WT, "src/integrations/connectors/ms-office-native.js");
    const PART_P = path.join(WT, "src/integrations/connectors/ms-office-excel-methods.js");
    let pass = 0,
      fail = 0;
    function t(name, cond) {
      if (cond) {
        pass++;
        console.log("PASS " + name);
      } else {
        fail++;
        console.log("FAIL " + name);
      }
    }
    // [hugo debt 2026-11-20] occ() folded to single owner helpers/lineage-common.js
    // (byte-identical hand-copy x6 across the split-lineage suite); contract unchanged.
    const { occ } = require("./helpers/lineage-common");
    const host = fs.readFileSync(HOST_P, "utf8");
    const part = fs.readFileSync(PART_P, "utf8");
    const hL = host.split("\n");
    const pL = part.split("\n");

    // G1 geometry — [2026-11-17 hugo re-pin, test-only] exact ===694||695 forbade the shrink gate rule 2 mandates; merged with the dead <=710 ceiling into one ratchet.
    // [2026-11-17 beat2256 re-arm, test-only] the 691 ratchet carried only 1L headroom over its 690L baseline
    // (bd8a44e25). ad45fba11 (integrations 12-file fs.* -> boundary-fs single owner) added +4L: one require
    // swap (fs -> boundary) + a prettier re-wrap of the Word exec callback. No logic change, 0 leftover fs.*
    // refs, excel zone still byte-verbatim in part => the ratchet was measuring the refactor, not growth.
    // Re-armed to the measured baseline (695 = guard metric incl. trailing element for a 694L file).
    t("G1.1 host <= 695L ratchet (was exact 694||695; supersedes <=710)", hL.length <= 695);
    // [2026-11-20 beat0121 amendment, test-only] _tellOpenWorkbook/_pyOpenWorkbook single owners folded
    // the 4+4 hand-copied workbook-open preambles (part 149L -> 141L, scripts byte-identical, probe 20/20).
    // The 149||150 exact pin forbade the shrink gate rule 2 mandates (G1.1 2026-11-17 hugo precedent);
    // ceiling ratchet kept at 150 so anti-growth protection is unchanged.
    t("G1.3 part <= 150L ratchet (was exact 149||150)", pL.length <= 150);
    t("G1.4 host > part x4", hL.length > pL.length * 4);

    // G2 wiring
    t("G2.1 one require of part in host", occ(host, 'require("./ms-office-excel-methods.js")') === 1);
    t("G2.2 one apply call in host", occ(host, "applyMsOfficeExcelMethods(MsOfficeNativeConnector);") === 1);
    t("G2.3 part exports applier", occ(part, "module.exports = { applyMsOfficeExcelMethods };") === 1);

    // G3 zone content placement (4 excel methods in part, defs gone from host)
    const fns = ["_excelReadRange", "_excelWriteRange", "_excelExportPdf", "_excelRunMacro"];
    for (const fn of fns) {
      t("G3." + fn + " def in part", part.indexOf("async " + fn + "(") >= 0);
      t("G3." + fn + " def gone from host", host.indexOf("async " + fn + "(") < 0);
    }

    // G4 self-containment: part declares own IS_MAC; host callers still route via this.*
    t("G4.1 part declares own IS_MAC", part.indexOf("const IS_MAC") >= 0);
    t("G4.2 host still calls _excelExportPdf via this", host.indexOf("this._excelExportPdf") >= 0);
    t("G4.3 no circular require", part.indexOf('require("./ms-office-native') < 0);

    // G5 provenance
    t("G5.1 banner pins u276 + verbatim", part.indexOf("u276") >= 0 && part.indexOf("byte-verbatim") >= 0);
    t("G5.2 banner pins origin ac42abba3", part.indexOf("ac42abba3") >= 0);

    // G6 runtime attach (descriptor transfer proof)
    const mod = require(HOST_P);
    const Cls = typeof mod === "function" ? mod : null;
    t("G6.1 host exports class directly", Cls !== null && Cls.name === "MsOfficeNativeConnector");
    if (Cls) {
      let ok = 0;
      for (const fn of fns) if (typeof Cls.prototype[fn] === "function") ok++;
      t("G6.2 all 4 excel methods on prototype", ok === 4);
    }

    console.log("RESULT pass=" + pass + " fail=" + fail);
    if (fail === 0 ? 0 : 1) {
      throw new Error("guard reported failure");
    }
  });
});
