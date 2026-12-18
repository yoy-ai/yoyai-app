/**
 * recall_original + memory_status tools — the callback + the honest number.
 *
 * [V6 P2 2026-11-09] Boss's design intent: the context carries a thin INDEX
 * (topic cards) instead of bloated full text, "但係如果佢哋發現嗰啲嗰段嘅記憶
 * 係有需要呢，佢哋係有機會亦都搵得到…搵返佢 original 嗰個 chat history".
 *
 * [V6 P3 2026-11-09] memory_status closes the other half: the user must be able
 * to ASK "how much memory am I actually using?" and get real numbers back
 * instead of a feeling. Both tools share this module because they read the same
 * layer — the permanent archive and the projection over it.
 *
 * Works with NO agent instance: paths.getPath() resolves the canonical data dir
 * (honours YOY_DATA_DIR for HQ builds).
 */

const { recallOriginal, formatRecall } = require("../runtime/sdk/recall-original");
const paths = require("../runtime/paths");

function _int(v) {
  const n = Number(v);
  return Number.isInteger(n) ? n : undefined;
}

function applyMemoryRecallOriginalMixin(ToolExecutor) {
  ToolExecutor.prototype._caseRecallOriginal = async function (args = {}) {
    const topicId = String(args.topic_id || "").trim();
    if (!topicId) {
      return (
        "recall_original: topic_id is required. Copy it from the topic card, " +
        'e.g. recall_original(topic_id="HOME", from_index=12, to_index=58).'
      );
    }

    let topicsRoot;
    try {
      topicsRoot = paths.getPath("topics"); // <dataDir>/topics
    } catch (e) {
      return `recall_original: cannot resolve the topics directory — ${e.message}`;
    }

    const fromIndex = _int(args.from_index);
    const toIndex = _int(args.to_index);
    const fromTs = _int(args.from_ts);
    const toTs = _int(args.to_ts);
    const maxChars = _int(args.max_chars);

    const res = recallOriginal(topicsRoot, topicId, { fromIndex, toIndex, fromTs, toTs, maxChars });
    return formatRecall(res, topicId);
  };

  // [V6 P3 2026-11-09] memory_status — the honest number surface.
  // Reports REAL numbers: spent vs budget, tier distribution, archived turn
  // count, and optionally a LIVE recompute against a caller-supplied budget
  // ("if I switch to a 1M window, how much memory would I really get?").
  ToolExecutor.prototype._caseMemoryStatus = async function (args = {}) {
    const telemetry = require("../runtime/sdk/memory-telemetry");
    let dataDir;
    try {
      dataDir = paths.getDataDir();
    } catch (_) {
      dataDir = undefined;
    }

    const budget = Number(args.budget_tokens);
    const topicId = String(args.topic_id || "").trim();

    if (Number.isFinite(budget) && budget > 0 && topicId) {
      try {
        const projection = require("../runtime/sdk/history-projection");
        const rows = projection.readArchive(paths.getPath("topics", dataDir), topicId);
        if (Array.isArray(rows) && rows.length > 0) {
          const p = projection.project(rows, budget);
          const status = telemetry.buildStatus(
            { totals: p.totals, tokens: p.tokens, messages: projection.toMessages(p) },
            { tier: "live:" + topicId },
          );
          return (
            "memory_status (live recompute, topic " +
            topicId +
            ")\n" +
            telemetry.summarize(status) +
            "\ntier tokens — verbatim " +
            status.tiers.verbatim +
            " · condensed " +
            status.tiers.condensed +
            " · summary " +
            status.tiers.summary +
            " · topic " +
            status.tiers.topic
          );
        }
      } catch (e) {
        return "memory_status: live recompute failed — " + e.message;
      }
    }

    const snap = telemetry.readSnapshot(dataDir);
    if (!snap) {
      return (
        "memory_status: no telemetry recorded yet on this instance. " +
        "It is written on every turn that projects memory — ask again after the next reply."
      );
    }
    const ageMin = Math.max(0, Math.round((Date.now() - Number(snap.ts || 0)) / 60000));
    const t = snap.tiers || {};
    return (
      "memory_status (last turn, " +
      ageMin +
      " min ago)\n" +
      telemetry.summarize(snap) +
      "\ntier tokens — verbatim " +
      (t.verbatim || 0) +
      " · condensed " +
      (t.condensed || 0) +
      " · summary " +
      (t.summary || 0) +
      " · topic " +
      (t.topic || 0) +
      "\nTip: pass budget_tokens + topic_id to recompute live for a different context window."
    );
  };
}

module.exports = { applyMemoryRecallOriginalMixin };
