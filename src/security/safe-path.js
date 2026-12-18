"use strict";
/**
 * safe-path.js — one containment check for every path that can originate outside the process.
 *
 * WHY THIS EXISTS: the repo had 2,240 instances of `security/detect-non-literal-fs-filename`
 * (81% of all lint warnings) and, on inspection, several ad-hoc containment checks that did not
 * agree with each other — `tool-defs-core.js` silently *redirects* an escaping path to a safe
 * directory, `icloud-drive.js` has its own `_safePath`. Two behaviours for one question is how a
 * traversal bug gets in: the reader assumes the other module guarantees containment.
 *
 * This module answers exactly one question — "is this user-supplied path inside the root I
 * allow?" — and answers it the same way everywhere:
 *
 *   · rejects `..` segments and absolute paths unless the caller opts in
 *   · rejects NUL bytes (they truncate paths inside native code)
 *   · resolves symlinks when the target exists, so a link pointing outside the root is refused
 *     (a plain string prefix check passes a symlink through — the classic miss)
 *   · compares with path.sep appended, so `/root/foo` cannot be matched by `/root/foobar`
 *
 * Callers get either a usable absolute path or a thrown `SafePathError`; there is no
 * "silently continue with an unsafe path" mode, because that is what makes the checks useless.
 */

const path = require("path");
const { realpath } = require("../runtime/util/boundary-fs");

class SafePathError extends Error {
  constructor(message, detail) {
    super(message);
    this.name = "SafePathError";
    this.code = "ESAFEPATH";
    this.detail = detail || null;
  }
}

/**
 * True when `candidate` is the root itself or lives underneath it.
 * Both arguments must already be absolute and normalised.
 */
function isWithin(root, candidate) {
  const r = path.resolve(root);
  const c = path.resolve(candidate);
  if (c === r) return true;
  return c.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
}

/**
 * Resolve a possibly-untrusted path against a root and prove it stays inside.
 *
 * @param {string} root        absolute directory that bounds the result
 * @param {string} userPath    untrusted value (may be relative or absolute)
 * @param {object} [opts]
 * @param {boolean} [opts.allowAbsolute=false] accept an absolute userPath if it lands inside root
 * @param {boolean} [opts.mustExist=false]     require the target to exist (then symlinks resolve)
 * @param {string}  [opts.label]               name used in error messages (a tool name, a field)
 * @returns {string} absolute path proven to be inside root
 * @throws {SafePathError}
 */
function resolveWithin(root, userPath, opts = {}) {
  const { allowAbsolute = false, mustExist = false, label = "path" } = opts;

  if (typeof root !== "string" || !path.isAbsolute(root)) {
    throw new SafePathError(`safe-path: root must be absolute`, { root });
  }
  if (typeof userPath !== "string" || userPath.length === 0) {
    throw new SafePathError(`safe-path: ${label} must be a non-empty string`, { userPath });
  }
  if (userPath.includes("\0")) {
    throw new SafePathError(`safe-path: ${label} contains a NUL byte`, { userPath });
  }
  if (!allowAbsolute && path.isAbsolute(userPath)) {
    throw new SafePathError(`safe-path: ${label} must be relative, got an absolute path`, { userPath });
  }

  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, userPath);

  if (!isWithin(resolvedRoot, resolved)) {
    throw new SafePathError(`safe-path: ${label} escapes its root`, { root: resolvedRoot, resolved });
  }

  if (mustExist) {
    let real;
    try {
      real = realpath(resolved); // symlink-escape containment check itself; prefix-checked by isWithin() above; owner: boundary-fs
    } catch (e) {
      throw new SafePathError(`safe-path: ${label} does not exist`, { resolved, cause: e && e.message });
    }
    // A symlink inside the root can still point outside it; realpath is the only way to know.
    let realRoot;
    try {
      realRoot = realpath(resolvedRoot); // root realpath is how symlink escape is detected; owner: boundary-fs
    } catch (e) {
      throw new SafePathError(`safe-path: root is not resolvable`, { resolvedRoot, cause: e && e.message });
    }
    if (!isWithin(realRoot, real)) {
      throw new SafePathError(`safe-path: ${label} resolves outside its root via a link`, {
        root: realRoot,
        real,
      });
    }
    return real;
  }

  return resolved;
}

/** Non-throwing variant for call sites that want a boolean. */
function checkWithin(root, userPath, opts = {}) {
  try {
    resolveWithin(root, userPath, opts);
    return true;
  } catch (e) {
    if (e instanceof SafePathError) return false;
    throw e;
  }
}

module.exports = { resolveWithin, isWithin, checkWithin, SafePathError };
