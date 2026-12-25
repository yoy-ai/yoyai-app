const fs = require("fs");
const path = require("path");
const { getPath } = require("../runtime/paths"); // canonical path map
const crypto = require("crypto");

// Telemetry retention. The QA store writes one JSONL file per run, per day.
// Measured 2026-12-23: 220 day-dirs / 4,910 files / 63 MB, oldest 2026-04-02 —
// it grows forever because nothing ever deletes old day-dirs. Prune them.
const DEFAULT_RETENTION_DAYS = 30;
const DAY_DIR_RE = /^\d{4}-\d{2}-\d{2}$/;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

function isQaMode() {
  return process.argv.includes("--qa-mode") || process.env.YOY_QA_MODE === "1";
}

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function makeRunId() {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const rand = crypto.randomBytes(4).toString("hex");
  return `run-${stamp}-${rand}`;
}

// Retention window in days. 0 (or negative) disables pruning — safety switch.
function resolveRetentionDays(options = {}) {
  const raw =
    options.retentionDays !== undefined
      ? options.retentionDays
      : process.env.YOY_TELEMETRY_RETENTION_DAYS !== undefined
        ? process.env.YOY_TELEMETRY_RETENTION_DAYS
        : DEFAULT_RETENTION_DAYS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return DEFAULT_RETENTION_DAYS;
  return Math.floor(parsed);
}

// Delete telemetry day-directories older than the retention window.
// Only directories named exactly YYYY-MM-DD are touched, so a stray file or an
// unexpected folder in the store is never deleted.
function pruneTelemetry(dataDir, options = {}) {
  const retentionDays = resolveRetentionDays(options);
  const result = { retentionDays, removed: [], kept: 0, errors: [] };
  if (retentionDays <= 0) return result;

  const baseDir = path.join(getPath("qa", dataDir), "telemetry");
  let entries;
  try {
    entries = fs.readdirSync(baseDir, { withFileTypes: true });
  } catch (error) {
    // No telemetry store yet (or unreadable) — nothing to prune.
    result.errors.push({ dir: baseDir, error: error.message });
    return result;
  }

  const cutoff = Date.now() - retentionDays * MS_PER_DAY;
  for (const entry of entries) {
    if (!entry.isDirectory() || !DAY_DIR_RE.test(entry.name)) continue;
    const dirTime = Date.parse(`${entry.name}T00:00:00.000Z`);
    if (!Number.isFinite(dirTime)) continue;
    if (dirTime >= cutoff) {
      result.kept += 1;
      continue;
    }
    try {
      fs.rmSync(path.join(baseDir, entry.name), { recursive: true, force: true });
      result.removed.push(entry.name);
    } catch (error) {
      result.errors.push({ dir: entry.name, error: error.message });
    }
  }
  return result;
}

function createTelemetryLogger(options = {}) {
  const dataDir = options.dataDir || process.cwd();
  const releaseVersion = options.releaseVersion || "unknown";
  const qaMode = options.qaMode !== undefined ? options.qaMode : isQaMode();
  const runId = options.runId || makeRunId();

  const day = new Date().toISOString().slice(0, 10);
  const telemetryDir = path.join(getPath("qa", dataDir), "telemetry", day);
  ensureDir(telemetryDir);
  const telemetryPath = path.join(telemetryDir, `${runId}.jsonl`);

  // Keep the store bounded: prune once per logger creation (once per process).
  const pruned = options.autoPrune === false ? null : pruneTelemetry(dataDir, options);

  function logEvent(eventType, payload = {}, meta = {}) {
    try {
      const entry = {
        eventId: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        runId,
        scenarioId: meta.scenarioId || null,
        releaseVersion,
        process: meta.process || "main",
        eventType,
        severity: meta.severity || "info",
        status: meta.status || "success",
        qaMode,
        payload,
      };
      fs.appendFileSync(telemetryPath, JSON.stringify(entry) + "\n", "utf8");
      return { success: true, entry };
    } catch (error) {
      return { success: false, error: error.message };
    }
  }

  return {
    qaMode,
    runId,
    releaseVersion,
    telemetryPath,
    pruned,
    logEvent,
    prune: () => pruneTelemetry(dataDir, options),
    getRunContext() {
      return {
        qaMode,
        runId,
        releaseVersion,
        telemetryPath,
      };
    },
  };
}

module.exports = {
  createTelemetryLogger,
  pruneTelemetry,
  resolveRetentionDays,
  DEFAULT_RETENTION_DAYS,
  isQaMode,
};
