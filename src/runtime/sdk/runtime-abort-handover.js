"use strict";
/**
 * [#960-d 2026-12-09] Hand-over note for a runtime abort that already did work.
 *
 * WHY: the stream-idle timer (300 s) and the no-progress watchdog can fire AFTER
 * tools have run. Until now that case ended the turn with "reply continue" —
 * the "stops halfway through work" symptom. Cascading to the next key instead
 * is only safe if the next key is TOLD what already happened: the cascade
 * retry receives `history` + the user's text only. `toolsUsed` is a local array,
 * tool results live inside streamText's steps, and the tool-call memo is scoped
 * to ONE run — so a naive retry could re-run a commit / a send / a write.
 *
 * This module builds that note from the run's own ActionLedger
 * (getDeliveryCheck(): one line per tool call with a short arg brief and its
 * outcome). Pure function, no deps, no logging — the caller decides delivery.
 *
 * LAYOUT RULE: the instructions ("do not repeat a listed step") come FIRST and
 * are never clipped. A note that lists the work but lost that instruction is
 * worse than no note — it passes the caller's safety net and still lets the
 * next key re-run a side effect. Only the details are clipped.
 */

const MAX_ITEMS = 40;
const MAX_ITEM_CHARS = 200;
const MAX_NOTE_CHARS = 6000;

function _clip(s, n) {
  const str = String(s == null ? "" : s);
  return str.length > n ? str.slice(0, n - 1) + "…" : str;
}

/**
 * @param {{deliveryCheck: {items: string[], summary: string}|null,
 *          toolResultDigest?: Array<{tool: string, output: string}>,
 *          partialText?: string,
 *          failedLabel?: string,
 *          reason?: string}} p
 * @returns {string} the note, or "" when the ledger has no tool calls
 */
function buildRuntimeAbortHandover(p) {
  const dc = p && p.deliveryCheck;
  if (!dc || !Array.isArray(dc.items) || dc.items.length === 0) return "";

  const failedLabel = _clip(p.failedLabel, 80);
  const reason = _clip(p.reason, 60);

  // 1) RULES — first, and never clipped.
  const head =
    `[YOY internal hand-over — not written by the user]\n` +
    `RULES: The previous attempt at this request stopped mid-work (${reason ? reason + ", " : ""}key ${failedLabel}) ` +
    `and is being continued on another key. Continue from the last completed step. ` +
    `Do NOT repeat a step listed below — read its result from the list, or re-check state (e.g. git status) before acting. ` +
    `Anything marked pending may not have finished: verify before re-running it. ` +
    `Do not re-send the partial text; only produce what comes after it.\n` +
    `${_clip(dc.summary, 200)}\n`;

  // 2) DETAILS — newest facts last, clipped as one block if the note is too long.
  const lines = [];
  const total = dc.items.length;
  const shown = dc.items.slice(0, MAX_ITEMS);
  for (const it of shown) lines.push(`- ${_clip(it, MAX_ITEM_CHARS)}`);
  if (total > shown.length) lines.push(`- … and ${total - shown.length} more earlier call(s)`);

  // The last few tool outputs (already bounded to ≤6 entries × ≤300 chars by
  // the digest producer). Carried verbatim — they are the freshest facts.
  const digest = Array.isArray(p.toolResultDigest) ? p.toolResultDigest.slice(-4) : [];
  const digestLines = digest.filter((d) => d && d.tool).map((d) => `- ${_clip(d.tool, 60)}: ${_clip(d.output, 300)}`);

  const tail = [];
  tail.push(
    `Steps already executed (the tool work is real and already applied to disk / to the repo):\n${lines.join("\n")}`,
  );
  if (digestLines.length) tail.push(`Most recent tool results:\n${digestLines.join("\n")}`);
  if (p.partialText && String(p.partialText).trim()) {
    tail.push(
      `Partial text the previous attempt had written (already shown to the user):\n<<<\n${_clip(p.partialText, 1200)}\n>>>`,
    );
  }
  let body = tail.join("\n");
  const room = MAX_NOTE_CHARS - head.length;
  if (body.length > room) body = room > 200 ? body.slice(0, room - 1) + "…" : "";

  return head + body;
}

module.exports = { buildRuntimeAbortHandover, MAX_ITEMS, MAX_NOTE_CHARS };
