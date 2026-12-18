/**
 * build-messages.js — [C264 P1 knife] extracted VERBATIM from context.js L1338-1387
 * (banner+JSDoc L1331-1337). Zero closures: only dep = pruneMessages (ai pkg).
 * Consumers: context.js re-export (delegating require) — agent.js L142 destructure
 * + ctx.buildMessages API surface fully preserved. See c263-context-recon.json.
 */

const { pruneMessages } = require("ai"); // strip accumulated reasoning from history

// ── buildMessages ─────────────────────────────────────────────────────────────
/**
 * V2.2 buildMessages — FORMAT-ONLY. No budget, no trimming, no distillation.
 * ACO + GraduatedSummarizer handle all compression upstream in agent.js.
 * This function just normalises { role, text, content } → { role, content }
 * and strips reasoning blocks.
 */
function buildMessages(
  history = [],
  _tier = 1,
  contextSummary = "",
  _acoMaxTurns = null,
  _contextProfile = "balanced",
) {
  // ── V6 P2: real wall-clock time on every message ────────────────────────
  // Without a date stamp the model cannot tell "yesterday" from "three months
  // ago", and it cannot address an archive ref. Format: ⟨MM-DD HH:mm⟩.
  // Messages that already carry a stamp (archive renders) are left alone.
  const STAMP_RE = /^\u27e8\d{2}-\d{2} \d{2}:\d{2}\u27e9 /;
  const stamp = (ms) => {
    const d = new Date(Number(ms));
    if (!Number.isFinite(d.getTime())) return "";
    const p2 = (n) => String(n).padStart(2, "0");
    return `\u27e8${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}\u27e9 `;
  };

  // Normalise format: { role, text/content } → { role, content }
  const normalised = history
    .filter((m) => m && (m.text || m.content) && (m.role === "user" || m.role === "assistant"))
    .map((m) => {
      const body = (m.text || m.content || "").trim();
      const ts = m.timestamp || m.ts || 0;
      // [2026-11-22 launch] Stamp USER turns only. Assistant turns used to be
      // stamped too, which taught weaker models to open their own answer with a
      // fake stamp — measured live on the local provider: the chat bubble read
      // "⟨11-22 17:39⟩ MAY-OK2 ⟦ref: arc home@1795329591913⟧" instead of
      // "MAY-OK2". The stamp exists so the model can place WHAT THE HUMAN SAID in
      // time; it has no purpose on the model's own words.
      const stampable = m.role === "user";
      const prefixed = stampable && ts && !STAMP_RE.test(body) ? stamp(ts) + body : body;
      return { role: m.role, content: prefixed };
    })
    .filter((m) => m.content.length > 0);

  if (normalised.length === 0) return [];

  // If contextSummary provided (from WARRIOR_WAKEUP/topic cards), prepend it
  const result = [];
  if (contextSummary && contextSummary.trim().length > 0) {
    result.push({
      role: "user",
      content: `[Earlier conversation context]
${contextSummary}`,
    });
    result.push({
      role: "assistant",
      content: "Understood — I have context from our earlier conversation.",
    });
  }

  result.push(...normalised);

  // Strip accumulated reasoning/thinking blocks from message history.
  try {
    return pruneMessages({ messages: result, reasoning: "all", emptyMessages: "remove" });
  } catch (_) {
    return result; // pruneMessages is non-fatal
  }
}

module.exports = { buildMessages };
