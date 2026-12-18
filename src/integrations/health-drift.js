/**
 * IntegrationHealthDrift — Integration Validity Checker
 *
 * Part of YOY's Midnight Review (Consolidation Phase D).
 * Periodically tests configured integrations to catch silent failures:
 *   - Expired OAuth tokens
 *   - Revoked API keys
 *   - Changed endpoints
 *   - Service outages
 *
 * Health state persists to {dataDir}/integration-health.json.
 * Re-tests each integration at most once per HEALTH_CHECK_INTERVAL (7 days).
 * Caps to MAX_CHECKS_PER_RUN per nightly pass to avoid slow startups.
 *
 * Complements the memory DriftDetector (knowledge facts) and
 * ScheduleDriftChecker (routine tasks) — together they form YOY's
 * full Drift Detection layer across memory, tasks, and integrations.
 */

const path = require("path");
const { getPath } = require("../runtime/paths");
const boundaryFs = require("../runtime/util/boundary-fs"); // [debt 2026-11-17] single owner: 2 fs-boundary calls -> 0 warnings here (same class as file-ops-write.js / creative-python-qr3d-family.js)
const logger = require("../runtime/logger.js");
const { writeFileAtomicSync } = require("../runtime/util/atomic-write");

const HEALTH_CHECK_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days between checks per connector
const MAX_CHECKS_PER_RUN = 3; // cap nightly tests — avoid slow runs

// ── Module refs (set by initIntegrationHealthDrift) ──────────────────────────
let _integrationManager = null;
let _dataDir = null;

/**
 * Wire dependencies. Called from main.js after both integrationManager
 * and memorySystem are initialized.
 */
function initIntegrationHealthDrift({ integrationManager, dataDir }) {
  _integrationManager = integrationManager || null;
  _dataDir = dataDir || null;
  logger.debug("[IntegrationHealthDrift] ✅ Initialized");
}

/**
 * Read the health state file.
 * @returns {Object} map of integrationId → { lastChecked, status, error }
 */
function _loadHealth() {
  if (!_dataDir) return {};
  try {
    const f = getPath("integrationHealth", _dataDir);
    if (boundaryFs.exists(f)) return JSON.parse(boundaryFs.read(f, "utf8"));
  } catch (_) {
    if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
  }
  return {};
}

/**
 * Persist the health state file.
 */
function _saveHealth(health) {
  if (!_dataDir) return;
  try {
    writeFileAtomicSync(
      getPath("integrationHealth", _dataDir),
      JSON.stringify(health, null, 2),
    ); /* atomic [ame port 2026-11-01] */
  } catch (_) {
    if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
  }
}

/**
 * Run health checks on configured integrations that are overdue.
 * Designed to run during Midnight Review (runDailyConsolidation).
 *
 * @returns {{ checked: number, failing: string[] }}
 *   checked — how many connectors were tested
 *   failing — ids of connectors that failed the test
 */
async function checkIntegrationHealth() {
  if (!_integrationManager) return { checked: 0, failing: [] };

  const ids = _integrationManager.getConfiguredIntegrationIds?.() || [];
  if (!ids.length) return { checked: 0, failing: [] };

  const health = _loadHealth();
  const now = Date.now();

  // Find connectors overdue for a health check
  const due = ids
    .filter((id) => {
      const last = health[id]?.lastChecked || 0;
      return now - last > HEALTH_CHECK_INTERVAL_MS;
    })
    .slice(0, MAX_CHECKS_PER_RUN);

  if (!due.length) {
    logger.debug("[IntegrationHealthDrift] All connectors checked recently — skipping");
    return { checked: 0, failing: [] };
  }

  const failing = [];
  for (const id of due) {
    try {
      const result = await _integrationManager.testConnection(id);
      const ok = result?.success === true;
      health[id] = {
        lastChecked: now,
        status: ok ? "ok" : "failing",
        error: ok ? null : result?.error || result?.message || "test failed",
      };
      if (!ok) {
        failing.push(id);
        logger.debug(`[IntegrationHealthDrift] ⚠️  ${id} failing: ${health[id].error}`);
      } else {
        logger.debug(`[IntegrationHealthDrift] ✅ ${id} healthy`);
      }
    } catch (e) {
      health[id] = { lastChecked: now, status: "error", error: e.message };
      failing.push(id);
      logger.debug(`[IntegrationHealthDrift] ❌ ${id} error: ${e.message}`);
    }
  }

  _saveHealth(health);
  logger.debug(`[IntegrationHealthDrift] Tested ${due.length} connector(s), ${failing.length} failing`);
  return { checked: due.length, failing };
}

/**
 * Get the current health status for all integrations (for UI / Connect tab).
 * Returns the full health map so the Connect tab can show ⚠️ badges.
 */
function getIntegrationHealthStatus() {
  return _loadHealth();
}

module.exports = { initIntegrationHealthDrift, checkIntegrationHealth, getIntegrationHealthStatus };
