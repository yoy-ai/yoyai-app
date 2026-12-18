"use strict";
/**
 * locomo-corpus.js — SINGLE OWNER for the LoCoMo conversation→facts loader.
 *
 * [DEBT 2026-11-15, beat 11:42] Three sibling probes (t2-cat3-probe.js,
 * t2-cat1-hop-probe.js, t2j-depth-curve.js) each carried a hand-copied
 * factsFromConv() with the T2-H defect class: a hardcoded session_1..10
 * window while LoCoMo conversations carry 19-32 sessions, so ~2/3 of the
 * corpus and gold evidence (dia_id up to D31) were invisible to those
 * instruments. PR #3028 fixed this exact defect in t2f-measure.js only.
 *
 * This owner enumerates EVERY session_* key present (PR #3028 semantics)
 * and preserves dia_id for gold-evidence-exact measurement.
 *
 * NOTE: scripts/t2-remeasure-fixed-harness.js and scripts/t2f-measure.js
 * keep their own local copies ON PURPOSE — they reproduce historical
 * baselines and must not move when this owner changes.
 */
function paraDate(raw) {
  const m = String(raw || "").match(/(\d{1,2}\s+[A-Za-z]+,?\s+\d{4})/);
  if (!m) return null;
  const t = Date.parse(m[1].replace(/,/g, ""));
  return Number.isNaN(t) ? null : t;
}

/** One fact per conversation turn; every session_* key present (no window). */
function factsFromConv(conv) {
  const facts = [];
  const cv = (conv && conv.conversation) || {};
  for (const key of Object.keys(cv)) {
    if (!/^session_\d+$/.test(key)) continue;
    const turns = cv[key];
    if (!Array.isArray(turns)) continue;
    const date = paraDate(cv[key + "_date_time"]);
    for (const turn of turns) {
      if (!turn || !turn.text) continue;
      facts.push({
        subject: turn.speaker || "",
        predicate: "said",
        object: String(turn.text).trim(),
        category: "conversation",
        date,
        dia_id: turn.dia_id || "",
      });
    }
  }
  return facts;
}

module.exports = { factsFromConv, paraDate };
