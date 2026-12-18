/**
 * repo-file-reader.js — SINGLE OWNER for the split-lineage repo-file pair.
 *
 * [debt beat 2026-11-19, L115 tests/unit dup batch] `read(f)` and `gitFile(rev, f)`
 * were hand-copied byte-identically in the r11x creative-family split guards
 * (r114/r115/r116/r117/r118) — five copies of one git/show + readFileSync
 * contract means a maxBuffer or encoding change has to land five times.
 * Bodies are preserved EXACTLY as the copies had them (extraction, not
 * redesign); the ONLY delta is REPO depth: helpers/ is one level deeper than
 * the test files, so ../../.. became ../../../.. .
 */
const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../../..");

function read(f) {
  return fs.readFileSync(path.join(REPO, f), "utf8");
}
function gitFile(rev, f) {
  return execSync(`git -C ${REPO} show ${rev}:${f}`, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

module.exports = { REPO, read, gitFile };
