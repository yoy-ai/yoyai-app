/**
 * [AME Cycle 239] App-control injection arm extracted VERBATIM from agent.js
 * (setDynamicInjectCallback toolName==="app" branch, was L1779-1811).
 * Factory pattern per desktop-crossover.js (C237). Zero new coupling:
 * takes the live tools map + injected log array, mutates both in place.
 */
const logger = require("../logger"); // same instance as agent.js module scope
const { bindRunSignalTool } = require("./run-signal"); // [P3-180] injected tools carry the calling run's abortSignal

// [LaneB b17 2026-11-09] dynamic-registry failure visibility (Bible §5).
// use_app injection failing used to be fully silent — the model would simply
// never see the tool. Counter + warn-once; fail-open is by design, unchanged.
const laneBInjectFailures = { count: 0, warned: false };

function makeInjectAppControl(tools, injected) {
  return () => {
    try {
      const { dynamicRegistry } = require("./dynamic-registry");
      if (dynamicRegistry && dynamicRegistry.size() > 0) {
        // [debt 2026-11-14] conversion + delegation owned by registry.toYARTool().
        if (!tools.use_app && dynamicRegistry.has("use_app")) {
          tools.use_app = bindRunSignalTool(dynamicRegistry.toYARTool("use_app"));
          injected.push("use_app");
        }
      }
    } catch (err) {
      // [LaneB b17] Fail-open unchanged (registry optional → no use_app
      // tool injected), but count + warn once instead of total silence.
      laneBInjectFailures.count += 1;
      if (!laneBInjectFailures.warned) {
        laneBInjectFailures.warned = true;
        logger.warn(
          `[SDK:Agent] app-control injection failed — use_app unavailable (will not warn again): ${err && err.message ? err.message : err}`,
        );
      }
    }
    logger.debug(`[SDK:Agent] 📱 App control injected: ${injected.length} tools`);
  };
}

module.exports = {
  makeInjectAppControl,
  // [LaneB b17] additive test seam — counters only, never behavior.
  __laneBCounters: laneBInjectFailures,
};
