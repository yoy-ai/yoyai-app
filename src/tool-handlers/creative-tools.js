/**
 * Creative/Document/Media Tools Mixin
 * Extracted from tool-executor.js - Phase 2
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
// W1109: optional-dependency fallbacks degrade silently by design — but a
// degradation changes tool behaviour, so it must leave a bounded, redacted
// trail. One line per code, hard-capped; never log err.message (it can carry
// absolute user paths). console.warn is used on purpose: the logger itself may
// be the dependency that failed to load. The trail is self-protecting — a
// throw inside it only bumps a counter and can never break module load.
const _degradedSeen = new Set();
const MAX_DEGRADED_CODES = 10;
let _degradedTrailFailures = 0;
function logError(code, err) {
  try {
    if (_degradedSeen.has(code) || _degradedSeen.size >= MAX_DEGRADED_CODES) return;
    _degradedSeen.add(code);
    const kind = (err && (err.code || err.name)) || "unknown";
    console.warn(`[tool-handlers:creative-tools] degraded ${code} (${kind})`);
  } catch (_) {
    _degradedTrailFailures += 1; // trail must never break module load
  }
}
let capabilityProbe = null;
try {
  capabilityProbe = require("../capability-probe");
} catch (e) {
  console.warn("[tool-handlers:creative-tools:11]", e);
} // lazy load
let toolTelemetry;
try {
  toolTelemetry = require("../tool-telemetry");
} catch (e) {
  toolTelemetry = null;
  logError("tool_telemetry_require", e);
}
const ERROR_SOURCE = (capabilityProbe && capabilityProbe.ERROR_SOURCE) || {
  ASSISTANT_REASONING: "assistant_reasoning",
  TOOL_RUNTIME: "tool_runtime",
  LOCAL_ENVIRONMENT: "local_environment",
  EXTERNAL_WEB: "external_web",
  PERMISSION_SECURITY: "permission_security",
  USER_INPUT: "user_input",
  EXTERNAL_API: "external_api",
};
let logger;
try {
  logger = require("../runtime/logger");
} catch (e) {
  logger = console;
  logError("logger_require", e);
} // Image gen + media tools logging
let sharp;
try {
  sharp = require("sharp");
} catch (e) {
  sharp = null;
  logError("sharp_require", e);
} // Local image editing — resize, crop, rotate, text_overlay, composite, adjust. Was missing, caused crash — was missing, caused "logger is not defined" crash

let _getPath;
try {
  const { getPath } = require("../runtime/paths");
  _getPath = getPath;
} catch (e) {
  _getPath = null;
  logError("paths_require", e);
}
// PYTHON-UTF8: every generated .py must declare its encoding. Without a coding
// cookie CPython reads the file in 8192-byte chunks, and if a multi-byte UTF-8
// character straddles that boundary it aborts with a bogus
// "SyntaxError: Non-UTF-8 code starting with ..." and the document never builds.
let withUtf8Cookie;
try {
  ({ withUtf8Cookie } = require("../runtime/python-encoding"));
} catch (e) {
  withUtf8Cookie = (s) => s;
  logError("python_encoding_require", e);
}
// Unicode-safe filename stem shared by every generator (document, chart,
// presentation, pdf, spreadsheet, qrcode, 3d model). See the module for why
// the old ASCII-only rule was data loss: 「網站基建報告」 -> 「______」.
let _safeStem;
try {
  ({ safeStem: _safeStem } = require("../runtime/filename-safe"));
} catch (e) {
  _safeStem = (n, f) => String(n || f || "file");
  logError("filename_safe_require", e);
}

function applyCreativeMixin(ToolExecutor, deps = {}) {
  // ── IO-INFRA + REGISTRY shared base — verbatim extracted to creative-io-infra.js (AME Cycle 113)
  require("./creative-io-infra").applyCreativeIoInfra(ToolExecutor);
  // ── CASEFILE family — verbatim extracted to creative-casefile-family.js (AME C114)
  require("./creative-casefile-family").applyCaseFileFamily(ToolExecutor);
  require("./creative-diagram-family").applyDiagramFamily(ToolExecutor);
  require("./creative-media-family").applyMediaFamily(ToolExecutor);
  // [P3-117] media input gate — installed AFTER the pinned family body (r117 G1)
  require("./creative-media-guides").installMediaInputGuides(ToolExecutor);
  require("./creative-doc-family").applyDocFamily(ToolExecutor);

  // ── RISKCONFIRM family — verbatim extracted to creative-risk-confirm-family.js (AME C115)
  require("./creative-risk-confirm-family").applyRiskConfirmFamily(ToolExecutor);
}

module.exports = { applyCreativeMixin };
