/** Single owner for account-module persisted-state plumbing: _resolveDir/_emptyState
 * were pasted into 8 src/account modules (debt-scan dup_name); siblings migrate
 * here one per debt tick. Pure move, semantics identical to the replaced copies. */
const os = require("os");
const path = require("path");
const logger = require("../runtime/logger.js");

/** explicitDir → moduleEnvVar → per-instance dir (YOY_DATA_ROOT/DIR) → legacy ~/.yoy. */
function resolvePersistDir(explicitDir, moduleEnvVar, logTag) {
  const tag = logTag || "PersistDir";
  if (explicitDir) return explicitDir;
  const env = moduleEnvVar ? process.env[moduleEnvVar] : undefined;
  if (env) return env;
  if (process.env.YOY_DATA_ROOT || process.env.YOY_DATA_DIR) {
    try {
      return require("../runtime/paths").getDataDir();
    } catch (e) {
      logger.warn?.(`[${tag}] data-dir resolve failed: ${e.message}`);
    }
  }
  try {
    return path.join(os.homedir(), ".yoy");
  } catch {
    return os.tmpdir();
  }
}

/** Canonical empty state; version = caller's own STATE_VERSION. */
function resolveEmptyState(version) {
  return { version, entries: {}, lastUpdatedAt: null };
}

module.exports = { resolvePersistDir, resolveEmptyState };
