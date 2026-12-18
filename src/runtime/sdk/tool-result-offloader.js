/**
 * Tool Result Offloader
 * Prevents context window exhaustion by offloading large tool results to disk.
 * When a tool returns >threshold tokens, the result is saved to a temp file
 * and replaced with a compact pointer + preview in the context.
 * The LLM can retrieve full content via the read_offloaded_result tool.
 *
 * Pattern used by: Claude Code (microcompaction), LangChain Deep Agents,
 * Hermes, and OpenAI Assistants v2 (file-based tool output).
 *
 * Threshold adjusts dynamically based on ACO context pressure:
 *   Green  (<50K total): 1500 tokens
 *   Yellow (50-80K):      1000 tokens
 *   Orange (80-100K):      500 tokens
 *   Red   (>100K):         250 tokens
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { scrubSecrets } = require("./secret-scrubber");
const logger = require("../logger.js");

const OFFLOAD_DIR = path.join(os.tmpdir(), "yoy-offloaded-results");
const DEFAULT_THRESHOLD = 1500;

// [P0 latency] Bounded-artifact budget (OpenHuman pattern).
// Individual previews are capped, but the SUM across a turn can still bloat
// context. Cap the aggregate preview chars per turn, and keep a hard floor so
// the model always retains a usable pointer into each artifact.
const PREVIEW_MAX = 400; // per-result preview ceiling
const PREVIEW_BUDGET = 8000; // aggregate preview chars allowed per turn
const PREVIEW_FLOOR = 160; // never starve a result below this
let _previewBudgetUsed = 0;
let _writeFailures = 0;
let _readFailures = 0;
let _cleanupFailures = 0;

function resetTurnBudget() {
  _previewBudgetUsed = 0;
}

try {
  if (!fs.existsSync(OFFLOAD_DIR)) fs.mkdirSync(OFFLOAD_DIR, { recursive: true });
} catch (e) {
  logger.warn(
    "[ToolResultOffloader] offload directory initialization failed: " + (e && e.message ? e.message : String(e)),
  );
}

const _registry = new Map();

// [R09] CJK-aware: Chinese tool results are ~3x denser per char than Latin.
// Flat /4 let a 6000-char Chinese result (real ~4000 tok) pass the 1500-tok
// threshold unfloflloaded → context flooding.
// [C949 2026-11-12] Delegated to the single script-weights source of truth
// (was a local CJK-only copy — drift risk; R09 parity pin OFF-4 enforced in tests).
const { estimateTextTokens } = require("../ame/script-weights");
function estimateTokens(str) {
  return estimateTextTokens(str);
}

/**
 * [D04-F001 2026-10-12] Estimate the total token size of one request:
 * system prompt + serialized messages. Uses the SAME R09-calibrated CJK-aware
 * estimator as everything else (5.0 Latin / 1.1 CJK chars-per-token).
 *
 * WHY: agent.js previously sized the request with a flat `len / 4`. That
 * under-counts CJK by ~3.6x (1.1 chars/tok real vs 4 chars/tok assumed), so the
 * value handed to contextCapRegistry.learnCap() was far below the true ceiling
 * for Cantonese/Chinese users — ACO then over-trimmed history permanently
 * (learned caps persist to disk). One estimator, one scale, no disagreement.
 */
// [LaneB b22 2026-11-09] silent-catch observability (§5): unserializable
// message payloads were silently sized as "" — context/entitlement caps then
// under-count. Fail-open value unchanged; counted + warn-once now.
let _unserializableMessageFailures = 0;
let _warnedUnserializableMessages = false;

function estimateRequestTokens(systemPrompt, messages) {
  const sys = typeof systemPrompt === "string" ? systemPrompt : "";
  let msgs = "";
  try {
    msgs = JSON.stringify(messages || []);
  } catch (_) {
    _unserializableMessageFailures += 1;
    if (!_warnedUnserializableMessages) {
      _warnedUnserializableMessages = true;
      console.warn(
        "[laneB] estimateRequestTokens: messages not JSON-serializable — sized as empty string (token caps may under-count)",
      );
    }
    msgs = "";
  }
  return estimateTokens(sys) + estimateTokens(msgs);
}

function getThreshold(contextPressure, greenOverride) {
  switch (contextPressure) {
    case "red":
      return 250;
    case "orange":
      return 500;
    case "yellow":
      return 1000;
    default:
      return greenOverride || DEFAULT_THRESHOLD;
  }
}

/** Build the read-back envelope. Always emitted in full — never budgeted. */
function buildEnvelope(id, tokenEst, take, scrubNote) {
  return (
    "[PACKED OFFLOADED - " +
    tokenEst +
    " tokens saved to disk]\n" +
    (scrubNote ? scrubNote + "\n" : "") +
    "Preview (first " +
    take +
    " chars):\n"
  );
}

function offload(toolName, result, threshold) {
  threshold = threshold || DEFAULT_THRESHOLD;
  const resultStr = typeof result === "string" ? result : JSON.stringify(result);
  const tokenEst = estimateTokens(resultStr);

  if (tokenEst < threshold) {
    return { offloaded: false, result: result };
  }

  // [P0 security] Sanitise at the last cheap point — BEFORE the bytes hit disk.
  // Everything downstream (the file, the preview that re-enters the prompt) is
  // derived from this scrubbed string, so a credential is stopped once, here.
  const scrub = scrubSecrets(resultStr);
  const safeStr = scrub.text;

  const id = crypto.randomBytes(8).toString("hex");
  const fileName = "offload_" + id + ".json";
  const filePath = path.join(OFFLOAD_DIR, fileName);

  try {
    fs.writeFileSync(filePath, safeStr, "utf-8");
  } catch (e) {
    _writeFailures++;
    logger.warn(
      "[ToolResultOffloader] offload write failed (" +
        _writeFailures +
        "): " +
        (e && e.message ? e.message : String(e)),
    );
    return { offloaded: false, result: result };
  }

  _registry.set(id, {
    filePath: filePath,
    toolName: toolName,
    tokenEstimate: tokenEst,
    redactions: scrub.redactions,
    createdAt: Date.now(),
  });

  // Budget-aware preview: shrink once the turn's aggregate budget is spent,
  // but never below the floor (pointer protection).
  const _remaining = Math.max(0, PREVIEW_BUDGET - _previewBudgetUsed);
  const _take = Math.max(PREVIEW_FLOOR, Math.min(PREVIEW_MAX, _remaining));
  _previewBudgetUsed += _take;
  const preview = safeStr.slice(0, _take);

  const scrubNote = scrub.redactions > 0 ? "[REDACTED: " + scrub.redactions + " secret(s) removed before persist]" : "";

  return {
    offloaded: true,
    offloadId: id,
    redactions: scrub.redactions,
    result:
      buildEnvelope(id, tokenEst, _take, scrubNote) +
      preview +
      '...\n\nFull content: use read_offloaded_result with offloadId="' +
      id +
      '" to retrieve.',
  };
}

function retrievePaged(offloadId, offset, maxChars) {
  // [LATENCY FIX] Bounded read-back: caps context injection per call.
  // Old retrieve() injected the FULL offloaded content (often 20-50K tokens)
  // permanently into context, slowing every subsequent LLM step.
  offset = offset || 0;
  maxChars = Math.min(maxChars || 12000, 24000);
  const entry = _registry.get(offloadId);
  if (!entry) {
    return { error: 'Offload ID "' + offloadId + '" not found.' };
  }
  try {
    const content = fs.readFileSync(entry.filePath, "utf-8");
    const slice = content.slice(offset, offset + maxChars);
    const hasMore = offset + slice.length < content.length;
    return {
      toolName: entry.toolName,
      totalChars: content.length,
      offset: offset,
      charsReturned: slice.length,
      hasMore: hasMore,
      nextOffset: hasMore ? offset + slice.length : null,
      content: slice,
    };
  } catch (e) {
    _readFailures++;
    logger.warn(
      "[ToolResultOffloader] paged read failed (" + _readFailures + "): " + (e && e.message ? e.message : String(e)),
    );
    return { error: "Could not read offloaded file: " + e.message };
  }
}

function retrieve(offloadId) {
  const entry = _registry.get(offloadId);
  if (!entry) {
    return { error: 'Offload ID "' + offloadId + '" not found.' };
  }
  try {
    const content = fs.readFileSync(entry.filePath, "utf-8");
    return { toolName: entry.toolName, tokenEstimate: entry.tokenEstimate, content: content };
  } catch (e) {
    _readFailures++;
    logger.warn(
      "[ToolResultOffloader] read failed (" + _readFailures + "): " + (e && e.message ? e.message : String(e)),
    );
    return { error: "Could not read offloaded file: " + e.message };
  }
}

function cleanup(maxAgeMs) {
  // Only an ABSENT value falls back to the default. `maxAgeMs || default`
  // treated an explicit 0 as "unset", so cleanup(0) silently waited an hour.
  if (maxAgeMs === undefined || maxAgeMs === null) maxAgeMs = 60 * 60 * 1000;
  const now = Date.now();
  for (const _ref of _registry.entries()) {
    const id = _ref[0];
    const entry = _ref[1];
    if (now - entry.createdAt > maxAgeMs) {
      try {
        fs.unlinkSync(entry.filePath);
      } catch (e) {
        _cleanupFailures++;
        logger.warn(
          "[ToolResultOffloader] cleanup delete failed (" +
            _cleanupFailures +
            "): " +
            (e && e.message ? e.message : String(e)),
        );
      }
      _registry.delete(id);
    }
  }
}

function getStats() {
  let totalTokens = 0;
  let totalFiles = 0;
  let totalRedactions = 0;
  for (const _ref2 of _registry.values()) {
    totalTokens += _ref2.tokenEstimate;
    totalRedactions += _ref2.redactions || 0;
    totalFiles++;
  }
  return {
    offloadedFiles: totalFiles,
    offloadedTokens: totalTokens,
    redactedSecrets: totalRedactions,
    threshold: DEFAULT_THRESHOLD,
  };
}

module.exports = {
  resetTurnBudget: resetTurnBudget,
  retrievePaged: retrievePaged,
  offload: offload,
  retrieve: retrieve,
  cleanup: cleanup,
  getStats: getStats,
  getThreshold: getThreshold,
  estimateTokens: estimateTokens,
  estimateRequestTokens: estimateRequestTokens,
  __laneBOffloaderStats: () => ({
    unserializableMessageFailures: _unserializableMessageFailures,
    warnedUnserializableMessages: _warnedUnserializableMessages,
  }),
  OFFLOAD_DIR: OFFLOAD_DIR,
  PREVIEW_MAX: PREVIEW_MAX,
  PREVIEW_BUDGET: PREVIEW_BUDGET,
  PREVIEW_FLOOR: PREVIEW_FLOOR,
};
