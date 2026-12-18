/**
 * executor-residual-family.js - AME Cycle 518/519 verbatim extraction from tool-executor.js
 *
 * The two last survivors of the _executeToolCore band survey (125 case labels,
 * 123 already delegators) moved out of the main file:
 *   1. the "tts" arm (Kokoro bridge) — byte-identical, ZERO closure captures
 *      (reads only `args` + `global.yoyKokoroSpeak`)
 *   2. ToolExecutor.prototype._searchFailures (P3a Failure Pattern Retrieval,
 *      Experience Graph L1) — verbatim with exactly ONE permitted substitution:
 *      the lazy call-time require of the P3a failure store was re-based one
 *      directory up for tool-handlers/ depth (exact pair pinned by r121 G1)
 *
 * Contract (locked by src/tests/unit/r121-tool-executor-residual-family-split.test.js):
 *   - case "tts": label STAYS in tool-executor.js dispatch, thin return to
 *     this._caseResidualFamily (r120 idiom, C39 vacuous-degradation rule)
 *   - search_failures DISPATCH already lives in the desktop-core family
 *     (AME C110) calling this._searchFailures — call-time prototype resolution
 *     means this drop-in definition replaces the old one with zero rewiring
 *   - deps: NONE. Zero module-scope captures from tool-executor.js (unlike
 *     planner-critic C517); tts touches global.* only, failure-patterns is
 *     lazily required at call time
 */

function applyResidualFamily(ToolExecutor) {
  ToolExecutor.prototype._caseResidualFamily = async function (toolName, args) {
    switch (toolName) {
      case "tts": {
        // [Tools Fix 2026-09-15] tts had a definition but no execution path.
        // Bridge to main-process Kokoro via global.yoyKokoroSpeak.
        if (!args.text || typeof args.text !== "string") {
          return { success: false, error: "text is required for tts" };
        }
        const _speak = (typeof global !== "undefined" && global.yoyKokoroSpeak) || null;
        if (!_speak) {
          return {
            success: false,
            error: "TTS engine not available in this process (main-process Kokoro required)",
          };
        }
        try {
          const r = await _speak({
            text: args.text,
            voice: args.voice,
            speed: args.speed,
            lang: args.lang,
          });
          // [win-sync w1138b] The model-facing result carries the FILE, not a base64 token bomb: tool
          // results are stringified straight into the context, and a 100KB+ wav there is tokens the model
          // cannot use anyway. audio-workers persists the wav and sets filePath/bytes.
          if (r && r.audio) {
            const slim = { ...r };
            delete slim.audio;
            if (slim.filePath) {
              slim.note =
                "Audio saved to filePath (" +
                slim.bytes +
                " bytes). Reference it by filePath; do not re-run tts for the same text.";
            } else {
              slim.warning =
                "audio was generated but persisting it failed — the chat voice route still works; retry tts if a file is required";
            }
            return slim;
          }
          return r;
        } catch (e) {
          return { success: false, error: "tts failed: " + (e.message || e) };
        }
      }
      default:
        return { success: false, error: "Tool not implemented: " + toolName };
    }
  };

ToolExecutor.prototype._searchFailures = function (args = {}) {
  try {
    const failurePatterns = require("../tools/failure-patterns");
    const res = failurePatterns.search(args.query || "", {
      limit: args.limit,
      includeRecovered: args.includeRecovered,
    });
    if (res.success && res.patterns && res.patterns.length > 0) {
      res.guidance = res.patterns
        .slice(0, 3)
        .map((p) =>
          p.recovered
            ? `⚠ RECOVERED after failure (${p.count}x, tool=${p.tool}): ${String(p.error || "").slice(0, 120)} — previously solved; check args shape`
            : `⛔ UNRESOLVED (${p.count}x, tool=${p.tool}): ${String(p.error || "").slice(0, 120)} — avoid repeating`,
        )
        .join("\n");
    }
    return res;
  } catch (e) {
    return { success: false, error: `search_failures failed: ${e.message}` };
  }
};

}

module.exports = { applyResidualFamily };
