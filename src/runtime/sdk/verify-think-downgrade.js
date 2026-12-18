"use strict";
/**
 * AME C370 — verification thinking-depth downgrade.
 * Extracted VERBATIM from src/runtime/sdk/agent.js L1692-1698 + L1709-1721
 * (20 L / 1,030 B pre-cut).
 *
 * Contract (seam rule C361→C369):
 *  • `_wasCompatThinking` STAYS at the CALL SITE — it is re-read by the restore
 *    block (agent.js L1830) to put the original depth back. Passed in, never moved.
 *  • `_VERIFY_THINK_DEPTH` had 4/4 refs inside this zone (census `grep -oF`) →
 *    fully owned here; agent.js no longer references it.
 *  • `provider`, `thinkDepth`, `logger` are pure inputs — nothing is mutated.
 *  • Behaviour identical: same compat-provider guard, same z.ai sub-branch,
 *    same debug string and same argument order.
 */

const { setZaiThinkingDepth, setCompatThinkingDepth } = require("./providers");

const _VERIFY_THINK_DEPTH = 1;

function downgradeVerifyDepth({ provider, wasCompatThinking, thinkDepth, logger }) {
  if (wasCompatThinking) {
    setCompatThinkingDepth(provider, _VERIFY_THINK_DEPTH);
    if (provider === "zai" || provider === "zai-coding") {
      setZaiThinkingDepth(_VERIFY_THINK_DEPTH);
    }
    logger.debug(
      "[SDK:Agent] Quality Gate: verification thinking downgraded to depth " +
        _VERIFY_THINK_DEPTH +
        " (was " +
        thinkDepth +
        ")",
    );
  }
}

/**
 * AME C371 — restore the original thinking depth after the Quality Gate
 * verification pass. Extracted VERBATIM from agent.js L1809-1818
 * (10 L / 623 B pre-cut).
 *
 * Contract (seam rule C361->C370):
 *  • `_wasCompatThinking` STAYS at the call site (declaration agent.js L1692);
 *    it is read here only via the `wasCompatThinking` parameter.
 *  • `provider`, `thinkDepth`, `logger` are pure inputs — nothing is mutated.
 *  • Behaviour identical: same compat guard, same z.ai sub-branch,
 *    same debug string and same argument order as the original.
 */
function restoreVerifyDepth({ provider, wasCompatThinking, thinkDepth, logger }) {
  if (wasCompatThinking) {
    setCompatThinkingDepth(provider, thinkDepth);
    if (provider === "zai" || provider === "zai-coding") {
      setZaiThinkingDepth(thinkDepth);
    }
    logger.debug("[SDK:Agent] Quality Gate: verification thinking depth restored to " + thinkDepth);
  }
}

module.exports = { downgradeVerifyDepth, restoreVerifyDepth };
