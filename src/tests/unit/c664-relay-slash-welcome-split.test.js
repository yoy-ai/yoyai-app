// c664 — /start+/reset welcome family split lineage guard
// Content-anchored only: NO numeric line pins, NO stale commit pins.
// Zone: /start + /reset (+ /clear alias) handlers, byte-verbatim from host L38-115 @ ed8473107.
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const WT = path.resolve(__dirname, "..", "..", "..");
const HOST_P = path.join(WT, "src/chatroom/relay-slash-commands.js");
const PART_P = path.join(WT, "src/chatroom/relay-slash-welcome-family.js");
const TABLE_P = path.join(WT, "src/chatroom/relay-slash-command-table.js");

// [hugo debt 2026-11-20] occ() folded to single owner helpers/lineage-common.js
// (byte-identical hand-copy x6 across the split-lineage suite); contract unchanged.
const { occ } = require("./helpers/lineage-common");

describe("c664 — /start+/reset welcome family split lineage", () => {
  it("guards split geometry, wiring, zone ownership, self-containment, sha256 pin", () => {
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

    // G1 geometry: host shrank further, part is a real family file
    t("G1.1 host <= 90 ceiling (re-anchored 2026-11-17 debt 7.5 table lift)", hL.length <= 90);
    t("G1.2 part is a real family file", pL.length > 60);
    t(
      "G1.3 host still owns the dispatcher (re-anchored 2026-11-17 debt 7.5: geometry text, not size ratio — bodies now live in the table deck)",
      host.indexOf("proto._handleSlashCommands = async function") >= 0 && tbl.indexOf("proto._handleSlashCommands") < 0,
    );

    // G2 wiring: exactly one require, one delegate call, export contract once
    t(
      "G2.1 exactly 1 require of welcome-family in host",
      occ(host, 'require("./relay-slash-welcome-family.js")') === 1,
    );
    t(
      "G2.2 exactly 1 delegate call in host",
      occ(host, "applySlashWelcomeMethods.call(this, msgText, channelName)") === 1,
    );
    t("G2.3 part exports factory once", occ(part, "module.exports = { applySlashWelcomeMethods };") === 1);
    t("G2.4 part defines factory once", occ(part, "async function applySlashWelcomeMethods") === 1);
    t(
      "G2.5 exactly 1 fall-through guard after delegate",
      occ(host, "if (welcomeRes !== undefined) return welcomeRes;") === 1,
    );

    // G3 zone ownership: /start & /reset live in the part, not the host
    t("G3.1 part owns /start path", part.indexOf('msgText === "/start"') >= 0);
    t("G3.2 part owns /reset path", part.indexOf('msgText === "/reset"') >= 0);
    t("G3.3 part owns /clear alias", part.indexOf('msgText === "/clear"') >= 0);
    t("G3.4 part owns session purge dep", part.indexOf("purgeSessionMemories") >= 0);
    t("G3.5 host has NO /start handler left", host.indexOf('msgText === "/start"') < 0);
    t("G3.6 host has NO /reset handler left", host.indexOf('msgText === "/reset"') < 0);
    t("G3.7 host has NO /clear alias left", host.indexOf('msgText === "/clear"') < 0);
    t(
      "G3.8 slash deck keeps /status (r41 nerve pin zone; re-anchored 2026-11-17 debt 7.5 to the table row)",
      tbl.indexOf('name: "status", match: ["/status"]') >= 0,
    );
    t(
      "G3.9 slash deck keeps r41 nerve require pin (re-anchored to table _slashStatus)",
      tbl.indexOf('const { getFormattedStatus } = require("./nerve-endpoints")') >= 0,
    );
    t(
      "G3.10 slash deck keeps /help (re-anchored to the table row)",
      tbl.indexOf('name: "help", match: ["/help"]') >= 0,
    );
    t("G3.11 dispatcher stayed in host", host.indexOf("proto._handleSlashCommands = async function") >= 0);
    t("G3.12 zone did not swallow the dispatcher", part.indexOf("proto._handleSlashCommands") < 0);
    t(
      "G3.13 host help-text /reset mention stayed (user-facing list)",
      tbl.indexOf("/reset\\` — Full context reset") >= 0,
    );

    // G4 self-containment: no circular require, part owns its deps
    t("G4.1 part requires fs directly", part.indexOf('require("fs")') >= 0);
    t("G4.2 part requires path directly", part.indexOf('require("path")') >= 0);
    t("G4.3 part requires logger directly", part.indexOf('require("../runtime/logger")') >= 0);
    t("G4.4 no circular require back to host", part.indexOf("./relay-slash-commands") < 0);

    // G5 banner + byte-verbatim zone sha256 (independent re-proof of the surgery script)
    t("G5.1 banner names C664 + byte-verbatim", part.indexOf("C664") >= 0 && part.indexOf("byte-verbatim") >= 0);
    const zs = pL.findIndex((l) => l.indexOf("── /start — Welcome") >= 0);
    t("G5.2 zone banner found in part", zs >= 0);
    const zc = zs >= 0 ? pL.lastIndexOf("    }") : -1;
    t("G5.3 zone closes on '    }'", zc > zs);
    const zoneBody = zs >= 0 && zc > zs ? pL.slice(zs, zc + 1).join("\n") : "";
    const sha = crypto.createHash("sha256").update(zoneBody, "utf8").digest("hex").slice(0, 16);
    const pinned = /sha256-([0-9a-f]{16})/.exec(part);
    t("G5.4 banner carries a sha256 pin", !!pinned);
    t("G5.5 pinned sha256 matches actual zone bytes (byte-verbatim)", !!pinned && pinned[1] === sha);
    t("G5.6 zone bytes carry no conflict markers", zoneBody.indexOf("<<<<<<<") < 0 && zoneBody.indexOf(">>>>>>>") < 0);

    // G6 ordering: require before the dispatcher that calls it
    const reqIdx = hL.findIndex((l) => l.indexOf("relay-slash-welcome-family") >= 0 && l.indexOf("require") >= 0);
    const handleIdx = hL.findIndex((l) => l.indexOf("proto._handleSlashCommands = async function") >= 0);
    t("G6.1 require before dispatcher", reqIdx >= 0 && handleIdx > reqIdx);

    expect(failures.length, "c664 failing checks: " + failures.join(" | ")).toBe(0);
    expect(pass).toBeGreaterThan(20);
  });
});
