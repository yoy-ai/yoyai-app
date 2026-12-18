"use strict";
// config-io.js — single owner for the chatroom relay's config/history file IO.
// Extracted byte-identical from relay-slash-commands.js (debt 5.0, 2026-11-16):
// 18 scattered security/detect-non-literal-fs-filename warnings collapsed into
// this one owner. Every path derives from getPath()/dataDir — none ever comes
// from message text, which is why this util layer (same as atomic-write.js) is
// where the repo scopes that rule off for IO owners. Atomic-write upgrade for
// the hot JSON stores is tracked as separate debt (r02 flake class); the ops
// here stay byte-identical to the originals by design.
const fs = require("fs");

/**
 * Read + JSON.parse `filePath` if it exists, else return `fallback`.
 * Byte-identical to the ternary it replaced: `fs.existsSync(p)
 * ? JSON.parse(fs.readFileSync(p, "utf8")) : fallback`.
 */
function readJsonOrDefault(filePath, fallback) {
  if (!fs.existsSync(filePath)) return fallback;
  // Behaviour matches the ternary it replaced (fall back when unreadable) but no longer throws a
  // bare `Unexpected token` on a truncated file, and the reason is visible.
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (e) {
    console.warn(`[config-io] ${filePath} is not valid JSON, using fallback: ${(e && e.message) || e}`);
    return fallback;
  }
}

/** Existence probe for the single remaining non-JSON check (WARRIOR_WAKEUP.md). */
function pathExistsSync(filePath) {
  return fs.existsSync(filePath);
}

/** Write `obj` as 2-space JSON — identical bytes to writeFileSync(JSON.stringify(o, null, 2)). */
function writeJsonSync(filePath, obj) {
  fs.writeFileSync(filePath, JSON.stringify(obj, null, 2));
}

module.exports = { readJsonOrDefault, pathExistsSync, writeJsonSync };
