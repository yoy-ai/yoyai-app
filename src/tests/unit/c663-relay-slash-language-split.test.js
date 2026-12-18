// c663 — /language slash family split lineage guard
// Content-anchored only: NO numeric line pins, NO stale commit pins.
// Zone: /language handler (show + switch + invalid code paths)
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const WT = path.resolve(__dirname, "..", "..", "..");
const HOST_P = path.join(WT, "src/chatroom/relay-slash-commands.js");
const PART_P = path.join(WT, "src/chatroom/relay-slash-language-family.js");
const TABLE_P = path.join(WT, "src/chatroom/relay-slash-command-table.js");

// [hugo debt 2026-11-20] occ() folded to single owner helpers/lineage-common.js
// (byte-identical hand-copy x6 across the split-lineage suite); contract unchanged.
const { occ } = require("./helpers/lineage-common");

describe("c663 — /language family split lineage", () => {
  it("guards the split geometry, wiring, zone ownership, self-containment, sha256 pin", () => {
    let pass = 0;
    const failures = [];
    const t = (name, cond) => {
      if (cond) {
        pass++;
      } else {
        failures.push(name);
      }
    };

    const host = fs.readFileSync(HOST_P, "utf8");
    const part = fs.readFileSync(PART_P, "utf8");
    const tbl = fs.readFileSync(TABLE_P, "utf8");
    const hL = host.split(/\r?\n/);
    const pL = part.split(/\r?\n/);

    // G1 geometry: host shrank under the ceiling, part is a real family file
    t("G1.1 host <= 90 ceiling (re-anchored 2026-11-17 debt 7.5 table lift)", hL.length <= 90);
    t("G1.2 part is a real family file", pL.length > 60);
    t(
      "G1.3 host still owns the dispatcher (re-anchored 2026-11-17 debt 7.5: geometry text, not size ratio — bodies now live in the table deck)",
      host.indexOf("proto._handleSlashCommands = async function") >= 0 && tbl.indexOf("proto._handleSlashCommands") < 0,
    );

    // G2 wiring: exactly one require, exactly one delegate call, export contract once
    t(
      "G2.1 exactly 1 require of language-family in host",
      occ(host, 'require("./relay-slash-language-family.js")') === 1,
    );
    t(
      "G2.2 exactly 1 delegate call in host",
      occ(host, "applySlashLanguageMethods.call(this, msgText, channelName)") === 1,
    );
    t("G2.3 part exports factory once", occ(part, "module.exports = { applySlashLanguageMethods };") === 1);
    t("G2.4 part defines factory once", occ(part, "async function applySlashLanguageMethods") === 1);

    // G3 zone ownership: /language handler lives in the part, not the host
    t("G3.1 part owns /language show path", part.indexOf('msgText === "/language"') >= 0);
    t("G3.2 part owns /language switch path", part.indexOf('msgText.split(" ")[1]?.toLowerCase()') >= 0);
    t("G3.3 part owns supportedLangs table", part.indexOf("supportedLangs") >= 0);
    t("G3.4 part owns langNames map", part.indexOf("langNames") >= 0);
    t("G3.5 host has NO /language handler body left", host.indexOf('msgText === "/language"') < 0);
    t(
      "G3.6 host help-text /language mention stayed (user-facing list)",
      tbl.indexOf("/language\\` — Show/switch") >= 0,
    );
    t("G3.7 dispatcher stayed in host", host.indexOf("proto._handleSlashCommands = async function") >= 0);
    t("G3.8 zone did not swallow the dispatcher", part.indexOf("proto._handleSlashCommands") < 0);

    // G4 self-containment: no circular require, part owns its own deps
    t("G4.1 part requires getPath directly", part.indexOf('require("../runtime/paths")') >= 0);
    t("G4.2 no circular require back to host", part.indexOf('require("./relay-slash-commands') < 0);

    // G5 provenance + byte-verbatim content pin (sha256 of the zone body)
    t("G5.1 banner names C663 + byte-verbatim", part.indexOf("C663") >= 0 && part.indexOf("byte-verbatim") >= 0);
    const iFn = pL.findIndex((l) => l.indexOf("async function applySlashLanguageMethods") >= 0);
    const iExp = pL.findIndex((l) => l.indexOf("module.exports") >= 0);
    const zoneBody = pL.slice(iFn, iExp).join("\n");
    const sha = crypto.createHash("sha256").update(zoneBody, "utf8").digest("hex").slice(0, 16);
    const pinned = /sha256-([0-9a-f]{16})/.exec(part);
    t("G5.2 banner carries a sha256 pin", !!pinned);
    t("G5.3 sha256 pin matches live zone body", pinned && pinned[1] === sha);

    if (failures.length > 0) {
      throw new Error(failures.length + " guard(s) failed:\n  " + failures.join("\n  "));
    }
    expect(pass).toBeGreaterThan(0);
  });
});
