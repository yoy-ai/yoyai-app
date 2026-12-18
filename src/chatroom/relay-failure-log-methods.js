// relay-failure-log-methods.js — failure_log.json persistence extracted from
// relay-ai-methods.js (AME C634, 2026-11-04). Method: logFailure. Prototype mixin
// applied by relay-ai-methods.js applyAIMethods(). Zone byte-verbatim from L338-374.

const chatroomFs = require("./chatroom-fs");
const logger = require("../runtime/logger");
const fs = require("fs");
const path = require("path");

// runtime/paths is the single source of truth for getPath. The catch LOGS rather
// than swallowing — a silent fallback here is a W50 ratchet regression.
let getPath;
try {
  getPath = require("../runtime/paths").getPath;
} catch (e) {
  logger.debug("[FailureLogMethods] runtime/paths unavailable, degrading to cwd:", e.message);
  getPath = () => ".";
}

function applyFailureLogMethods(proto) {
  proto.logFailure = function (request, response, rawError) {
    try {
      const failLogPath = path.join(getPath("memories", this.dataDir || "."), "failure_log.json");
      let failLog = { failures: [] };
      if (chatroomFs.existsSync(failLogPath)) {
        try {
          failLog = JSON.parse(chatroomFs.readFileSync(failLogPath, "utf8"));
        } catch (e) {
          // [port of ame c30ee62f6 2026-11-01] A torn failure_log.json (crash/AV mid-write)
          // used to throw into the outer catch on EVERY call — the log stayed dead until
          // manually deleted, and each new failure was lost. Quarantine aside and start
          // fresh. The rename can itself fail (EACCES/EPERM/EBUSY on Windows) and that
          // failure used to vanish, leaving no evidence of why the file kept coming back.
          try {
            chatroomFs.renameSync(failLogPath, failLogPath + ".corrupt-" + Date.now());
          } catch (renameErr) {
            logger.debug("[FailureLogMethods] quarantine rename failed:", renameErr.message);
          }
        }
      }
      failLog.failures.push({
        timestamp: new Date().toISOString(),
        type: "api_error",
        request: request?.substring(0, 200),
        error: (rawError || response)?.substring(0, 300),
        root_cause: null,
        fix: null,
      });
      // Keep last 100 failures
      if (failLog.failures.length > 100) {
        failLog.failures = failLog.failures.slice(-100);
      }
      chatroomFs.writeFileSync(failLogPath, JSON.stringify(failLog, null, 2));
      logger.debug("[Memory] Failure logged for learning");
    } catch (e) {
      logger.debug("[Memory] Failure log error:", e.message);
    }
  };
}

module.exports = { applyFailureLogMethods };
