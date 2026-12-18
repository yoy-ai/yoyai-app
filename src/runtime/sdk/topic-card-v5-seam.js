"use strict";

/**
 * [A3 topics:compaction-recall] V5 card production seam.
 *
 * WHY THIS EXISTS (measured 2026-11-22, ledger row 1096):
 *   archiveAndBuildCard() — the V5 card production path — had ZERO non-test
 *   callers. Production injected legacy aco.js-shaped cards (label/summary, no
 *   span) via mergeTopicContext(), so the registered recall_original() tool
 *   could never be reached from a card: the pointer (topicId + record range)
 *   that makes recall possible never entered the model's context.
 *
 * WHAT THIS DOES (surgical, fail-closed):
 *   1. When ACO compresses a topic (didCompress), build a V5 card from the
 *      archive and hand the RENDERED card to the existing context-merge seam.
 *      The rendered card carries the resolvable span
 *      (topicId + fromIndex/toIndex + time range) per the Topic Card V5 design
 *      contract ("Every card carries a resolvable span").
 *   2. Fail-closed: any problem → return "" and the turn proceeds exactly as
 *      before (zero behaviour change on the error path).
 *   3. No double-write: appendToArchive() dedups on (role, ts, text) sha1, and
 *      we do NOT call archiveAndBuildCard() blindly — we only render from the
 *      archive that other paths (topic-history-family, gs-history-compression)
 *      already maintain.
 */

const liveProjection = require("./live-history-projection");
const projection = require("./history-projection");
const cards = require("./topic-card-v5");

function _topicId(topicContext) {
  return String(topicContext?.id || topicContext?.topicId || "").trim();
}

/**
 * Build a rendered V5 card block for the CURRENT topic from its archive.
 * Returns "" when unavailable (projection off, no topic, no dataDir, empty
 * archive, or any error) — callers must treat "" as "no card, proceed".
 */
function buildV5CardBlock({ dataDir, topicContext }) {
  try {
    const topicId = _topicId(topicContext);
    if (!projection.isProjectionEnabled() || !topicId || !dataDir) return "";
    const rows = projection.readArchive(require("../paths").getPath("topics", dataDir), topicId);
    if (!Array.isArray(rows) || rows.length === 0) return "";
    const cardData = cards.buildCard({
      topicId,
      records: rows,
      startIndex: 0,
      endIndex: Math.max(0, rows.length - 1),
    });
    return cards.render(cardData);
  } catch (_err) {
    return "";
  }
}

module.exports = { buildV5CardBlock, archiveAndBuildCard: liveProjection.archiveAndBuildCard };
