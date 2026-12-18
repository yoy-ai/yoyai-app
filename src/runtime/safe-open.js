/**
 * safe-open.js — R05-F001
 *
 * The IPC route (ipc/file-operation-handlers.js -> "open-external") already
 * validates with _isSafeUrl (http/https only, see ipc/model-handlers.js:264).
 * The two NAVIGATION guards in main.js bypassed that allowlist entirely and
 * handed whatever the renderer asked for straight to shell.openExternal:
 *
 *   will-navigate            : any url not starting with "file://"  -> openExternal
 *   setWindowOpenHandler     : every url, unconditionally           -> openExternal
 *
 * That means javascript:, data:, smb://, x-apple.systempreferences:, ms-msdt:
 * and any third-party app scheme registered on the machine could be launched
 * from a page the renderer rendered. Scheme allow-listing must live in one
 * place, and it must be the same rule for every route.
 */

/** Only real web links may be handed to the OS. Mirrors ipc/model-handlers _isSafeUrl. */
function isSafeExternalUrl(url) {
  if (typeof url !== "string" || url.length === 0) return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * In-app navigation is allowed only for file: URLs that stay INSIDE the app
 * directory. A bare "file://" prefix check would also admit file:///etc/... .
 */
function isAppFileUrl(url, appRoot) {
  if (typeof url !== "string" || typeof appRoot !== "string" || !appRoot) return false;
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "file:") return false;
  try {
    const decoded = decodeURIComponent(u.pathname);
    const path = require("path");
    const target = path.resolve(decoded);
    const root = path.resolve(appRoot);
    return target === root || target.startsWith(root + path.sep);
  } catch {
    return false;
  }
}

module.exports = { isSafeExternalUrl, isAppFileUrl };
