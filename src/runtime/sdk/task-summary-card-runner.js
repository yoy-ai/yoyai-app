// [AME C374] Task summary card runner — extracted VERBATIM from agent.js L1835-1851.
// Pure function, zero `this` dependency. Returns { card, markdown } so the CALLER
// assembles (avoids write-back into caller scope — per C373 handoff design note).
// Behaviour parity: visibility === "summary-off" -> markdown null -> caller skips append.
"use strict";

function buildTaskSummaryCard({ ledger, toolsUsed, elapsedMs, milestones, visibility }) {
  try {
    const { buildCard } = require("./task-summary-card");
    // [2026-11-18 Boss] The footer is now user-configurable from Advanced:
    //   summary-off       -> no footer at all
    //   summary (default) -> counts line only
    //   summary-detailed  -> counts line + a collapsed process timeline
    // Anything unrecognised keeps the old default (summary) so an old config cannot silence the card.
    const level = visibility === "summary-off" ? "off" : visibility === "summary-detailed" ? "detailed" : "summary";
    // [T2-BN 2026-11-16] Pass milestones through. The runner already RECEIVED them and attached them to
    // the card object for the renderer, but never handed them to buildCard - so layer 2 (the timeline)
    // could not appear no matter what the ledger held. The data path was complete; only this call was
    // missing the argument.
    const built = buildCard({ ledger, toolsUsed, elapsedMs, milestones, level });
    if (!built) return null;
    const card = built.card;
    if (milestones.length) card.milestones = milestones;
    const markdown = visibility !== "summary-off" ? built.markdown : null;
    return { card, markdown };
  } catch (e) {
    if (global.YOY_DEBUG) console.warn("[summary-card] skipped:", e.message);
    return null;
  }
}

module.exports = { buildTaskSummaryCard };
