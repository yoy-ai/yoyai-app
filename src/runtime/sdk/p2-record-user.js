// p2-record-user.js — [AME Cycle 304] extracted verbatim from agent.js §4
// Phase 2 user-message record cluster (fire-and-forget side effects):
//   p2.sessionCtx.addMessage("user", text) + p2.preferenceConsolidator?.observe(text)
// DISABLED milestoneDetector setImmediate block preserved verbatim (re-arm ready) —
//   milestone spam caused 270K token overflow (fix/memory-bloat-root-cause).
// Zero-this module per C302/C303 precedent: seam passes {p2, text}; returns nothing
// (pure side-effect — no downstream consumers of any return value).

const logger = require("../logger"); // for DISABLED milestone block re-enable (kept re-arm ready)

function recordP2UserMessage({ p2, text }) {
  if (!p2) return;
  p2.sessionCtx.addMessage("user", text);
  p2.preferenceConsolidator?.observe(text);
  // DISABLED: milestone spam causes 270K token overflow (fix/memory-bloat-root-cause)
  // setImmediate(() =>
  //   p2.milestoneDetector
  //     .processMessage(text)
  //     .catch((e) => logger.debug("[SDK:Agent] milestoneDetector error:", e.message)),
  // );
}

module.exports = { recordP2UserMessage };
