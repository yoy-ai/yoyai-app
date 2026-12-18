/**
 * placeholder-guard.js — pm-fallback step (COMPLEXITY BATCH 4, queue row 8.0).
 * Verbatim core @45c8cce62 src/chatroom/relay-pm-fallback.js L198-L217.
 * Entry relay-pm-fallback.js keeps the policy if-conditions; this step owns the body.
 * Prologue destructures reuse the C61 ctx names so the core stays byte-verbatim.
 * Lineage pin: r63 G1 reassembles the zone from BATCH4-CORE markers (byte-exact).
 */
const logger = require("../../runtime/logger");

function applyPlaceholderGuard(runtimeResult) {
  // [BATCH4-CORE-START verbatim@45c8cce62:L198-L217]
        const GLOBAL_PLACEHOLDER_RE =
          /\(insert |\[insert |\[actual |\(actual |\[value\]|insert actual temperature|insert real |insert current |\(XÂ°|\[XÂ°|Brave Search:.*\.\.\.|Getting real-time.*\.\.\.|I will use brave_search|I will search for|brave_search\s+[\w\s]+$/i;
        if (GLOBAL_PLACEHOLDER_RE.test(runtimeResult.response)) {
          logger.debug("[Relay] Global placeholder guard triggered — response contained template text");
          runtimeResult.response = runtimeResult.response
            .replace(/\(insert [^)]+\)/gi, "[data unavailable]")
            .replace(/\[insert [^\]]+\]/gi, "[data unavailable]")
            .replace(/\[actual [^\]]+\]/gi, "[data unavailable]")
            .replace(/\(actual [^)]+\)/gi, "[data unavailable]")
            .replace(/\[value\]/gi, "[data unavailable]")
            .replace(/Brave Search:.*Getting real-time.*?(?=\n|$)/gi, "")
            .replace(/Getting real-time (?:weather|data|prices?) for[^\n]*\.\.\.\s*/gi, "")
            .replace(/I will use brave_search[^.\n]*/gi, "")
            .replace(/I will search for[^.\n]*/gi, "")
            .replace(/\bbrave_search\s+[^\n]+/gi, "")
            .trim();
          if (!runtimeResult.response) {
            runtimeResult.response = "⚠️ I wasn't able to retrieve that live data right now. Please try again.";
          }
        }
  // [BATCH4-CORE-END]
}

module.exports = { applyPlaceholderGuard };
