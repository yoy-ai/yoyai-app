"use strict";
// capture-fs.js — single owner for the screenshot capture engine's frame-file IO.
// Extracted from tool-handlers/screenshot-capture-engine.js (debt 5.0, 2026-11-16):
// 6 scattered security/detect-non-literal-fs-filename warnings collapsed into
// this one owner. Every path here is computed by the engine from a destPath the
// engine itself owns (screenshot dir / frame tmp dir) — none comes from message
// text, which is why this util layer (same precedent as config-io.js and
// atomic-write.js) is where the repo scopes that rule off for IO owners.
// Wrappers stay behaviour-identical: no extra validation, no path rewriting.
const fs = require("fs");

/** Did the tier actually produce a file? (existence probe for captured frames) */
function frameExistsSync(p) {
  return fs.existsSync(p);
}

/** nut.js writes <base>.png next to destPath; move it onto destPath. */
function adoptFrameSync(from, to) {
  fs.renameSync(from, to);
}

/** Write a PNG buffer produced in-process (Electron thumbnail). */
function writeFrameSync(p, buf) {
  fs.writeFileSync(p, buf);
}

/** Ensure the frame directory exists (recursive; EEXIST is tolerated by caller). */
function ensureFrameDirSync(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

/** nut.js temp copy: bring it onto destPath … */
function copyFrameSync(from, to) {
  fs.copyFileSync(from, to);
}

/** … then remove the original (force: a missing tmp file is not an error). */
function removeTmpFrameSync(p) {
  fs.rmSync(p, { force: true });
}

module.exports = {
  frameExistsSync,
  adoptFrameSync,
  writeFrameSync,
  ensureFrameDirSync,
  copyFrameSync,
  removeTmpFrameSync,
};
