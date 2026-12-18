/**
 * recall_original — the callback half of the DCI index layer.
 *
 * Boss's original intent (2026-11-09), verbatim:
 *   "如果佢哋發現嗰啲嗰段嘅記憶係有需要呢，佢哋係有機會亦都搵得到，或者有
 *    一啲 link 去搵返佢 original 嗰個 chat history，好 effective 咁樣"
 *
 * The archive stores every message forever (history-projection.appendToArchive),
 * so a topic card only has to carry an addressable span — not the content. This
 * module turns that span back into the real original turns.
 *
 * Why not timestamps alone: a timestamp cannot express "records 12..58 of this
 * topic". The archive is append-only and sorted by ts, so a record index is a
 * stable address. Cards therefore carry BOTH (index range + date range), and
 * either can be used to recover the span.
 */

const hp = require("./history-projection");

/** Resolve the archive for a topic. topicsRoot = <dataDir>/topics */
function _read(topicsRoot, topicId, opts) {
  if (!topicsRoot || !topicId) return [];
  return hp.readArchive(topicsRoot, topicId, opts);
}

/**
 * Fetch the original messages behind a card span.
 *
 * @param {string} topicsRoot  <dataDir>/topics
 * @param {string} topicId
 * @param {object} [opts]
 * @param {number} [opts.fromIndex]
 * @param {number} [opts.toIndex]
 * @param {number} [opts.fromTs]
 * @param {number} [opts.toTs]
 * @param {number} [opts.maxChars=24000] hard cap on the returned payload
 * @returns {{ok:boolean, messages:Array, count:number, chars:number, truncated:boolean, reason?:string}}
 */
function recallOriginal(topicsRoot, topicId, opts = {}) {
  const hasIndex = Number.isInteger(opts.fromIndex) || Number.isInteger(opts.toIndex);
  const hasTime = Number(opts.fromTs) > 0 || Number(opts.toTs) > 0;
  if (!hasIndex && !hasTime) {
    return {
      ok: false,
      messages: [],
      count: 0,
      chars: 0,
      truncated: false,
      reason: "need a span: from_index/to_index (from a topic card) or from_ts/to_ts",
    };
  }

  const all = hp.readArchive(topicsRoot, topicId, {});
  if (!all.length) {
    return {
      ok: false,
      messages: [],
      count: 0,
      chars: 0,
      truncated: false,
      reason: `no archive for topic "${topicId}"`,
    };
  }

  let rows;
  if (hasIndex) {
    const from = Number.isInteger(opts.fromIndex) ? Math.max(0, opts.fromIndex) : 0;
    const to = Number.isInteger(opts.toIndex) ? opts.toIndex : all.length - 1;
    rows = all.slice(from, to + 1);
  } else {
    const fromTs = Number(opts.fromTs) || 0;
    const toTs = Number(opts.toTs) || Infinity;
    rows = all.filter((r) => r.ts >= fromTs && r.ts <= toTs);
  }

  // Budget guard: a card may point at a 400-message span. Never blow a turn.
  const maxChars = Number(opts.maxChars) > 0 ? Number(opts.maxChars) : 24_000;
  const kept = [];
  let chars = 0;
  let truncated = false;
  for (const r of rows) {
    const len = String(r.text || "").length;
    if (chars + len > maxChars) {
      truncated = true;
      break;
    }
    kept.push(r);
    chars += len;
  }

  return {
    ok: kept.length > 0,
    messages: kept.map((r) => ({ role: r.role, ts: r.ts, text: r.text })),
    count: kept.length,
    chars,
    truncated,
    span: {
      requested: rows.length,
      totalArchive: all.length,
      fromIndex: hasIndex ? (opts.fromIndex ?? 0) : undefined,
      toIndex: hasIndex ? opts.toIndex : undefined,
    },
  };
}

/** Render recall output for a model: readable, timestamped, role-tagged. */
function formatRecall(result, topicId = "") {
  if (!result || !result.ok) {
    return (
      `recall_original: nothing recovered for topic "${topicId}"` +
      (result?.reason ? ` — ${result.reason}` : "") +
      `. The archive is permanent; check the card span, or search with memory_search instead.`
    );
  }
  const lines = result.messages.map((m) => {
    const when = m.ts ? new Date(m.ts).toISOString().replace("T", " ").slice(0, 16) : "?";
    const who = m.role === "assistant" ? "AI" : m.role === "system" ? "SYSTEM" : "Boss";
    return `[${when}] ${who}: ${String(m.text || "")
      .replace(/\s+/g, " ")
      .trim()}`;
  });
  const head =
    `recall_original — ${result.count} original message(s) from topic "${topicId}"` +
    (result.truncated ? ` (truncated at ${result.chars} chars; ask for a narrower span for the rest)` : "");
  return head + "\n\n" + lines.join("\n");
}

module.exports = { recallOriginal, formatRecall, _read };
