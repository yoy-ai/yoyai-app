// [win-sync w1140] Compact tool profile for small local models — DEFAULT OFF.
//
// Diagnosed live 2026-12-01 (May lane, 3B): with ~79 tool schemas in a ~26K-token prompt the model NARRATED a
// hallucinated read_file failure instead of emitting the call — token stats proved one model call, zero tool
// rounds. The same model against a 12-tool compact schema emitted a clean call in 2.2s.
//
// This is a pure FILTER, not an expansion: it cannot re-add anything, and it deliberately drops the lazy
// meta-tools (a 3B cannot use meta-tool indirection). Switch it on per lane with security.toolProfile="compact"
// or YOY_TOOL_PROFILE=compact.
"use strict";

// The core a small local model can actually drive: file IO, read-only memory, web essentials, local-capable
// creative, and the health check.
const COMPACT_TOOLS = new Set([
  // file family
  "read_file",
  "read_file_chunk",
  "list_directory",
  "save_file",
  // memory (read-only consults)
  "memory_read",
  "recall_context",
  // web essentials
  "web_search",
  "web_fetch",
  "web_navigate",
  "web_get_text",
  // local-capable creative (tts is NOT here: voice on compact lanes goes through the chatroom route)
  "create_document",
  "create_qrcode",
  "read_qrcode",
  // health
  "yoy_health_check",
]);

// Honest counter: a broken logger must never break the profile, but the failure stays observable.
let _profileLogFailures = 0;

/**
 * Filter a toolset down to the compact profile.
 * @param {Record<string, object>} tools
 * @param {object} [logger]
 * @returns {Record<string, object>} filtered copy (input untouched)
 */
function applyCompactToolProfile(tools, logger) {
  const names = Object.keys(tools || {});
  const out = {};
  for (const name of names) {
    if (COMPACT_TOOLS.has(name)) out[name] = tools[name];
  }
  try {
    const sink = logger && typeof logger.info === "function" ? logger : console;
    sink.info(
      "[SDK:Agent] [w1140] compact tool profile: " +
        Object.keys(out).length +
        "/" +
        names.length +
        " tools kept (small-local-model lens)",
    );
  } catch (e) {
    _profileLogFailures += 1; // logging must never break the profile
  }
  return out;
}

module.exports = { applyCompactToolProfile, COMPACT_TOOLS, _profileLogFailures: () => _profileLogFailures };
