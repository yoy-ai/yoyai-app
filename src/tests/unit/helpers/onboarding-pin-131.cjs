/**
 * onboarding-pin-131.cjs — single owner of the pinned C131 onboarding-trio blob.
 * [r46c 2026-11-22, row 46 step 2] connect-onboarding.js deleted (dead wizard-v2
 * ob- trio; the v3 wizard onboarding-wizard.js owns the flow). The split-lineage
 * corpora (r90/r91/r92/r101/r120/r18/r19/r20) reassemble pre-C131 blobs that
 * splice this zone back in. They read the PINNED git blob (last byte-frozen
 * state 32c1cfd9f), never the live file — the file is gone; a live read would
 * ENOENT. One git-show, 8 consumers. Same pattern as oauth-pin-126.cjs.
 */
const { execFileSync } = require("node:child_process");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "../../../..");
const ONBOARDING_PINNED_131 = execFileSync(
  "git",
  ["show", "32c1cfd9fa1f54ede5750c8e98b9ca6b0912bcd9:src/renderer/js/connect-onboarding.js"],
  { cwd: ROOT, timeout: 120000, stdio: "pipe", maxBuffer: 8 * 1024 * 1024 },
).toString("utf8");
// 9-line C131 header stripped — the zone body as the corpora splice it.
const ONBOARDING_BODY_131 = ONBOARDING_PINNED_131.split("\n").slice(9).join("\n");

module.exports = { ONBOARDING_PINNED_131, ONBOARDING_BODY_131 };
