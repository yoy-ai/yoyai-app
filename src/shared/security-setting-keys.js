// security-setting-keys.js — one owner for WHICH security keys may be written.
//
// WHY (code review 2026-11-23 11:25). save-security-setting did `config.security[setting] = !!enabled` with no allow-list.
// Two user-visible consequences:
//   1. A misspelled setting (cameraAccess vs camera) persisted happily, the toggle showed ON, and the permission gate — which
//      reads its own fixed key — never saw it. The user enables the camera and it still does not work, with no error.
//   2. Any string became a key in the config, so junk (typos, "toString", "__proto__") accumulated invisibly.
// The gate's real vocabulary is a closed set, so the writer must use the same closed set. Unknown key = refusal that names
// what was asked, not a silent accept.
"use strict";

// Keys the permission gate / security UI actually read. Keep this list tied to src/window-init.js and
// src/shared/security-device-semantics.js — if a new flag is added there, it is added here in the same commit.
const SECURITY_KEYS = Object.freeze([
  "camera",
  "microphone",
  "clipboard",
  "inputControl",
  "lockedMode",
  "developerMode",
  "shell",
  "fileAccess",
  "browserControl",
  "browserMode",
  "desktopAutomation",
  "mcpPlugins",
  "screenCapture",
  "notifications",
]);

const _set = new Set(SECURITY_KEYS);

function isWritableSecurityKey(key) {
  return typeof key === "string" && _set.has(key);
}

/**
 * @returns {{ok:true,key:string}|{ok:false,error:string}}
 */
function checkSecurityKey(key) {
  if (typeof key !== "string" || !key.trim()) {
    return { ok: false, error: "security setting name is required" };
  }
  if (!_set.has(key)) {
    return {
      ok: false,
      error: `"${key}" is not a security setting this build recognises — nothing was saved. Known settings: ${SECURITY_KEYS.join(", ")}`,
    };
  }
  return { ok: true, key };
}

module.exports = { SECURITY_KEYS, isWritableSecurityKey, checkSecurityKey };
