// r211 v3 — u275 relay-slash-commands format-helper split lineage guard
// Content-anchored only: NO numeric line pins, NO stale commit pins.
// Zone: _formatModelLabel + _providerDisplay + _formatKeyEntry + _formatTopicsList
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const WT = path.resolve(__dirname, "..", "..", "..");
const HOST_P = path.join(WT, "src/chatroom/relay-slash-commands.js");
const PART_P = path.join(WT, "src/chatroom/relay-slash-format-helpers.js");
describe("r211 v3 - u275 relay-slash format-helper split lineage", () => {
  it("pins the _formatModelLabel/_providerDisplay/_formatKeyEntry/_formatTopicsList zone", () => {
    let pass = 0,
      fail = 0;
    const failures = [];
    function t(name, cond) {
      if (cond) {
        pass++;
      } else {
        fail++;
        failures.push(name);
      }
    }
    // [hugo debt 2026-11-20] occ() folded to single owner helpers/lineage-common.js
    // (byte-identical hand-copy x6 across the split-lineage suite); contract unchanged.
    const { occ } = require("./helpers/lineage-common");

    const host = fs.readFileSync(HOST_P, "utf8");
    const part = fs.readFileSync(PART_P, "utf8");
    const hL = host.split(/\r?\n/);
    const pL = part.split(/\r?\n/);
    const FNS = ["_formatModelLabel", "_providerDisplay", "_formatKeyEntry", "_formatTopicsList"];

    // G1 geometry: host shrank under the ceiling, part stayed the junior sibling
    t("G1.1 host <= 90 ceiling (re-anchored 2026-11-17 debt 7.5 table lift)", hL.length <= 90);
    t("G1.2 part is a real family file", pL.length > 100);
    t(
      "G1.3 host still owns the dispatcher (senior sibling re-anchored 2026-11-17 debt 7.5: geometry, not size — help body lives in the table deck now)",
      host.indexOf("proto._handleSlashCommands = async function") >= 0,
    ); // hard dispatcher-ownership guards are G3.5/G3.6

    // G2 wiring: exactly one require, exactly one apply, factory contract once
    t(
      "G2.1 exactly 1 require of format-helpers in host",
      occ(host, 'require("./relay-slash-format-helpers.js")') === 1,
    );
    t("G2.2 exactly 1 apply call in host", occ(host, "applySlashFormatHelpers(proto);") === 1);
    t("G2.3 part exports factory once", occ(part, "module.exports = { applySlashFormatHelpers };") === 1);
    t("G2.4 part defines factory once", occ(part, "function applySlashFormatHelpers(proto)") === 1);

    // G3 zone ownership: the family lives in the part, not the host
    const iFmt = pL.findIndex(function (l) {
      return l.indexOf("Format a model id exactly like the API key tab does") >= 0;
    });
    const zoneStart = iFmt - 1;
    const iExport = pL.findIndex(function (l) {
      return l.indexOf("module.exports") >= 0;
    });
    t("G3.1 part has a zone body before its exports", iFmt > 0 && iExport > iFmt);
    t("G3.2 zone starts on a doc comment", pL[zoneStart] === "  /**");
    const iClose = zoneStart > 0 ? pL.lastIndexOf("  };", iExport) : -1;
    t("G3.3 zone closes on '  };'", iClose > zoneStart);
    for (const fn of FNS) {
      t("G3." + fn + " in part", part.indexOf("proto." + fn + " =") >= 0);
      t("G3." + fn + " def removed from host", host.indexOf("proto." + fn + " =") < 0);
    }
    t("G3.5 dispatcher stayed in host", host.indexOf("proto._handleSlashCommands = async function") >= 0);
    t("G3.6 zone did not swallow the dispatcher", part.indexOf("proto._handleSlashCommands") < 0);

    // G4 self-containment: no circular require, part owns its own deps
    t("G4.1 part requires registry-loader directly", part.indexOf('require("../ai/registry-loader")') >= 0);
    t("G4.2 no circular require back to host", part.indexOf('require("./relay-slash-commands') < 0);
    t("G4.3 host dropped the now-unused registry-loader require", host.indexOf("registryLoader") < 0);

    // G5 provenance + byte-verbatim content pin (sha256 of the zone body, not a line count)
    t("G5.1 banner names u275 + byte-verbatim", part.indexOf("u275") >= 0 && part.indexOf("byte-verbatim") >= 0);
    const zoneBody = pL.slice(zoneStart, iClose + 1).join("\n");
    const sha = crypto.createHash("sha256").update(zoneBody, "utf8").digest("hex").slice(0, 16);
    const pinned = /sha256-([0-9a-f]{16})/.exec(part);
    t("G5.2 banner carries a sha256 pin", !!pinned);
    t("G5.3 pinned sha256 matches actual zone bytes (byte-verbatim)", !!pinned && pinned[1] === sha);
    t("G5.4 zone bytes carry no conflict markers", zoneBody.indexOf("<<<<<<<") < 0 && zoneBody.indexOf(">>>>>>>") < 0);

    // G6 ordering: require before apply, apply inside the factory before first use
    const reqIdx = hL.findIndex(function (l) {
      return l.indexOf("relay-slash-format-helpers") >= 0 && l.indexOf("require") >= 0;
    });
    const applyIdx = hL.findIndex(function (l) {
      return l.indexOf("applySlashFormatHelpers(proto);") >= 0;
    });
    const factoryIdx = hL.findIndex(function (l) {
      return l.indexOf("function applySlashCommands(proto)") >= 0;
    });
    const handleIdx = hL.findIndex(function (l) {
      return l.indexOf("proto._handleSlashCommands = async function") >= 0;
    });
    t("G6.1 require before apply", reqIdx >= 0 && applyIdx > reqIdx);
    t("G6.2 apply inside applySlashCommands factory", applyIdx > factoryIdx && factoryIdx >= 0);
    t("G6.3 apply before the dispatcher needs the helpers", applyIdx >= 0 && handleIdx > applyIdx);

    expect(fail, "r211 failing checks: " + failures.join(" | ")).toBe(0);
    expect(pass).toBeGreaterThan(10);
  });
});
