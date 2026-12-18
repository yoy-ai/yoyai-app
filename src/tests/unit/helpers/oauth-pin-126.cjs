/**
 * oauth-pin-126.cjs — single owner of the pinned C126 OAuth-saves blob.
 * [debt 2026-11-13] 7 split-lineage corpora (r90/r101/r18/r19/r20/r91/r92) +
 * r125 replay this zone. They read the PINNED git blob (8d8aaba6d, last
 * byte-frozen state), never the live connect-oauth.js (twin collapse moved
 * the body; live reads would re-freeze the file). One git-show, 8 consumers.
 */
const { execFileSync } = require("node:child_process");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "../../../..");
const OAUTH_PINNED_126 = execFileSync(
  "git",
  ["show", "8d8aaba6d:src/renderer/js/connect-oauth.js"],
  { cwd: ROOT, timeout: 120000, stdio: "pipe", maxBuffer: 8 * 1024 * 1024 },
).toString("utf8");
// 10-line C126 header stripped — the zone body as the corpora splice it.
const OAUTH_BODY_126 = OAUTH_PINNED_126.split("\n").slice(10).join("\n");

module.exports = { OAUTH_PINNED_126, OAUTH_BODY_126 };
