const fs = require("fs");
const path = require("path");
const { getPath } = require("../runtime/paths"); // canonical path map
const crypto = require("crypto");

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

function createTelemetryLogger(options = {}) {
  const dataDir = options.dataDir || process.cwd();
  const releaseVersion = options.releaseVersion || "unknown";
  const qaMode = options.qaMode !== undefined ? options.qaMode : isQaMode();
  const runId = options.runId || makeRunId();

  const day = new Date().toISOString().slice(0, 10);
  const telemetryDir = path.join(getPath("qa", dataDir), "telemetry", day);
  ensureDir(telemetryDir);
  const telemetryPath = path.join(telemetryDir, `${runId}.jsonl`);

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
    logEvent,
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
  isQaMode,
};
