"use strict";
/**
 * YOY SDK Runtime — Tool Definitions aggregator (AME Cycle 15, 2026-10-18)
 * 3,525-line registry split into 7 family packs (byte-verbatim zones, same dir).
 * Export key set identical to pre-split module.exports — verified by
 * r21-tool-defs-pack-split.test.js (pinned lineage 38e4db0486).
 * Mutable wiring state lives in ./tool-state.js (S.* live getters);
 * blockRun stays in tools.js (block-run-lifecycle VM-slice test contract).
 */

const core = require("./tool-defs-core");
const perception = require("./tool-defs-perception");
const browser = require("./tool-defs-browser");
const desktop = require("./tool-defs-desktop");
const documents = require("./tool-defs-documents");
const knowledge = require("./tool-defs-knowledge");
const platform = require("./tool-defs-platform");
// [W4 2026-10-23] browser governance pack — TabGovernor/IdentityCard/SafariActions
const governance = require("./tool-defs-governance");

module.exports = {
  ...core,
  ...perception,
  ...browser,
  ...desktop,
  ...documents,
  ...knowledge,
  ...platform,
  ...governance,
};
