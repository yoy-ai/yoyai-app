/**
 * [w1122 / win 1b0dbdf86] Local-AI streamed-reply backfill helper (2026-11-30).
 *
 * A local (ollama) turn is executed by the engine/relay streaming route: the
 * text is streamed into the topic while `receiveMessage` resolves with
 * { success: true, response: "" }. The UI looks fine, but every non-UI caller
 * of send-message (relay consumers, automation, API, tests) receives an empty
 * success — the reply existed but was never handed back.
 *
 * This helper answers one question only: "which streamed assistant text, if
 * any, belongs to the turn that just finished?" It is deliberately pure so the
 * rule can be tested without booting Electron.
 *
 * Rules:
 *  - only `assistant` entries count, and only ones with non-blank text;
 *  - the entry must not predate the request (`sinceMs`) — otherwise we would
 *    resurrect the PREVIOUS turn's answer and lie to the caller;
 *  - entries without a parseable timestamp are accepted only when `sinceMs` is
 *    not supplied, because an unverifiable age cannot be proven fresh.
 *
 * @param {Array<{role?:string,text?:string,content?:string,timestamp?:string|number,createdAt?:string|number}>} history
 * @param {{sinceMs?: number}} [opts]
 * @returns {string|null}
 */
function pickFreshAssistantText(history, opts = {}) {
  const list = Array.isArray(history) ? history : [];
  const sinceMs = Number.isFinite(opts.sinceMs) ? opts.sinceMs : null;

  for (let i = list.length - 1; i >= 0; i--) {
    const entry = list[i];
    if (!entry || entry.role !== "assistant") continue;

    const text = String(entry.text != null ? entry.text : entry.content != null ? entry.content : "").trim();
    if (!text) continue;

    const raw = entry.timestamp != null ? entry.timestamp : entry.createdAt;
    const ts = raw != null ? new Date(raw).getTime() : NaN;

    if (sinceMs != null) {
      if (!Number.isFinite(ts)) continue; // cannot prove freshness -> skip
      if (ts < sinceMs) continue; // belongs to an earlier turn -> skip
    }
    return text;
  }
  return null;
}

module.exports = { pickFreshAssistantText };
