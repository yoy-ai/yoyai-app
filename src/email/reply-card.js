"use strict";
/**
 * Email Reply Card — the 3-choice action card for an inbound email.
 *
 * WHY [Boss directive 2026-12-23]: the briefing told the user WHAT arrived but
 * never offered a way to ACT on it. Every email ended as a dead-end paragraph:
 * no draft, no suggestion, no question about what the user wants. The user had
 * to re-describe the email back to YOY before anything happened.
 *
 * So this module turns one inbound email into a CARD with three choices:
 *   ✍️ 回覆           — draft a reply now (shown in the card, editable)
 *   🔁 以後自動回覆    — always draft automatically for this sender
 *   🚫 唔需要回覆      — close the thread, stop surfacing it
 *
 * And every choice is WRITTEN to the user-situation ledger (USAP write side),
 * so a later session knows we already handled this thread.
 *
 * ROUND TRIP [Boss directive 2026-12-23, later the same day]: "Reply" used to be
 * a dead end — the button only toasted "Drafting a reply..." and nothing was
 * ever drafted, and the card never showed the draft body / To / Cc. Now the
 * round trip is real and reuses the existing owners (no new layer):
 *   Reply  → draftEngine.draftReply() → approvalGateway.submitDraft() (NOT sent)
 *          → the SAME card is re-rendered as a draft card: To / Cc / Subject / body
 *            + [✅ Send] [🗑 Discard]
 *   Send   → approvalGateway.approveDraft()  — the ONLY path that sends email
 *   Discard→ approvalGateway.rejectDraft()
 *
 * DESIGN NOTES:
 *   • callback_data is capped at 64 BYTES by Telegram — "yoye:a:<id>" is 17.
 *     "yoye:x:<id>" (discard) and "yoye:y:<id>" (send) are the same length.
 *   • Card text is PLAIN TEXT (no markdown) — it goes to Telegram, not a parser.
 *   • Never throws: every disk op is try/catch'd and fails open.
 */

const fs = require("fs");
const path = require("path");
const { cardLabels } = require("../runtime/card-labels");

const CALLBACK_PREFIX = "yoye";
const FILE_NAME = "email-reply-cards.json";
const MAX_PENDING = 50;
const TTL_MS = 14 * 86400000; // 14 days
const MAX_BODY_CHARS = 1500; // Telegram message cap is 4096; leave room for headers
const MAX_LATE_REDISPLAY_HOURS = 6; // the draft body is kept only this long

const CHOICE = {
  REPLY: "reply",
  ALWAYS: "always",
  SKIP: "skip",
};

// Second-stage verbs (draft card): send / discard the drafted reply.
const DRAFT_ACTION = {
  SEND: "send",
  DISCARD: "discard",
  // [Boss 2026-12-24] one-at-a-time draft card: edit the draft / go to the next one
  EDIT: "edit",
  NEXT: "next",
};

// Lazily-required owners so tests can inject fakes via setDeps() and this module
// never creates an import cycle with draft-engine / approval-gateway.
let _deps = null;
function _owners() {
  if (_deps) return _deps;
  try {
    return {
      draftEngine: require("./draft-engine"),
      gateway: require("./approval-gateway"),
    };
  } catch (e) {
    console.debug("[reply-card] owners unavailable:", (e && e.message) || e); // fail-open
    return {};
  }
}

/** Test seam: inject { draftEngine, gateway }. Call with null to restore the real ones. */
function setDeps(deps) {
  _deps = deps || null;
}

function _file() {
  try {
    const paths = require("../runtime/paths");
    const dir = paths && typeof paths.getDataDir === "function" ? paths.getDataDir() : null;
    if (!dir) return null;
    return path.join(dir, FILE_NAME);
  } catch (e) {
    console.debug("[reply-card] file path skipped:", (e && e.message) || e); // fail-open
    return null;
  }
}

function _load() {
  try {
    const file = _file();
    if (!file || !fs.existsSync(file)) return [];
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? parsed.filter((x) => x && typeof x === "object") : [];
  } catch (e) {
    console.debug("[reply-card] load skipped:", (e && e.message) || e); // fail-open
    return [];
  }
}

function _save(list) {
  try {
    const file = _file();
    if (!file) return false;
    fs.writeFileSync(file, JSON.stringify(list, null, 2), "utf8");
    return true;
  } catch (e) {
    console.debug("[reply-card] save skipped:", (e && e.message) || e); // fail-open
    return false;
  }
}

/** Normalise "Name <a@b.com>" to the bare lowercase address. */
function _normAddr(from) {
  const s = String(from || "").toLowerCase();
  const m = s.match(/<([^>]+)>/);
  return (m ? m[1] : s).trim();
}

function _sweep(list, now) {
  const t = now || Date.now();
  return (Array.isArray(list) ? list : []).filter((x) => x && (!x.expiresAt || x.expiresAt > t));
}

function _id() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

function _str(v, max) {
  return String(v == null ? "" : v).slice(0, max);
}

function _list(v, max) {
  const arr = Array.isArray(v) ? v : String(v == null ? "" : v).split(",");
  return arr
    .map((s) => String(s).trim())
    .filter(Boolean)
    .slice(0, max)
    .join(", ");
}

/**
 * Create a pending email card.
 * @param {object} opts — { from, to, cc, subject, messageId, account, threadKey, summary, suggestion }
 * @returns {object|null} the stored pending record
 */
function createPending(opts = {}) {
  try {
    const now = Date.now();
    const pending = {
      id: _id(),
      from: _str(opts.from, 160),
      to: _str(opts.to, 400),
      cc: _str(opts.cc, 400),
      subject: _str(opts.subject, 200),
      messageId: _str(opts.messageId, 200),
      threadKey: _str(opts.threadKey, 200),
      account: _str(opts.account, 120),
      summary: _str(opts.summary, 400),
      suggestion: _str(opts.suggestion, 600),
      createdAt: now,
      expiresAt: now + TTL_MS,
      resolved: null,
      choice: null,
    };
    const list = _sweep(_load(), now);
    list.push(pending);
    _save(list.slice(-MAX_PENDING));
    return pending;
  } catch (e) {
    console.debug("[reply-card] createPending skipped:", (e && e.message) || e); // fail-open
    return null;
  }
}

function getPending(id) {
  if (!id) return null;
  try {
    const list = _sweep(_load());
    return list.find((x) => x.id === id) || null;
  } catch (e) {
    console.debug("[reply-card] getPending skipped:", (e && e.message) || e); // fail-open
    return null;
  }
}

function _update(id, patch) {
  const list = _sweep(_load());
  const hit = list.find((x) => x.id === id);
  if (!hit) return null;
  Object.assign(hit, patch);
  _save(list);
  return hit;
}

/**
 * Record the user's choice on a card + write it to the user-situation ledger.
 * @returns {{ok:boolean, choice?:string, pending?:object, reason?:string}}
 */
function resolvePending(id, choice) {
  try {
    if (!id) return { ok: false, reason: "no-id" };
    const list = _sweep(_load());
    const hit = list.find((x) => x.id === id);
    if (!hit) return { ok: false, reason: "not-found" };
    if (hit.resolved) return { ok: false, reason: "already-resolved", pending: hit };

    hit.resolved = true;
    hit.choice = choice;
    hit.resolvedAt = Date.now();
    _save(list);

    _recordToLedger(hit, choice);
    return { ok: true, choice, pending: hit };
  } catch (e) {
    console.debug("[reply-card] resolvePending skipped:", (e && e.message) || e); // fail-open
    return { ok: false, reason: "error" };
  }
}

/**
 * USAP WRITE SIDE — every card choice lands in the ledger so the next session
 * does not re-offer work we already did.
 */
function _recordToLedger(pending, choice) {
  try {
    const actions = require("../runtime/sdk/situation-actions");
    if (!actions || typeof actions.record !== "function") return;
    const label =
      choice === CHOICE.REPLY
        ? "回覆左呢封 email"
        : choice === DRAFT_ACTION.SEND
          ? "已發送回覆草稿"
          : choice === DRAFT_ACTION.DISCARD
            ? "放棄咗回覆草稿"
            : "標記呢封 email 唔需要回覆";
    actions.record({
      type: "email",
      site: "email",
      account: pending.account || "",
      summary: `${label} — ${pending.from} / ${pending.subject}`.slice(0, 160),
      outcome: "ok",
    });
    try {
      const reg = require("../runtime/sdk/user-situation-registry");
      if (reg && typeof reg.invalidate === "function") reg.invalidate();
    } catch (e) {
      console.debug("[reply-card] invalidate skipped:", (e && e.message) || e); // fail-open
    }
  } catch (e) {
    console.debug("[reply-card] ledger write skipped:", (e && e.message) || e); // fail-open
  }
}

/**
 * Draft a reply for a pending card and queue it for approval. NOTHING is sent here —
 * the draft waits in approvalGateway until the user taps Send.
 * @returns {Promise<{ok:boolean, reason?:string, error?:string}>}
 */
async function draftForPending(id) {
  const pending = getPending(id);
  if (!pending) return { ok: false, reason: "not-found" };
  if (pending.draftId) return { ok: true, pending }; // already drafted — idempotent

  const { draftEngine, gateway } = _owners();
  if (!draftEngine || typeof draftEngine.draftReply !== "function") {
    return { ok: false, reason: "no-draft-engine" };
  }
  if (!gateway || typeof gateway.submitDraft !== "function") {
    return { ok: false, reason: "no-gateway" };
  }

  let res;
  try {
    res = await draftEngine.draftReply({
      originalEmail: {
        from: pending.from,
        to: pending.to,
        subject: pending.subject,
        messageId: pending.messageId || pending.id,
        threadKey: pending.threadKey,
        accountId: pending.account || null,
        // The enquiry's own words (quoted on the card) — never the topic line.
        body: String(pending.suggestion || pending.summary || "").replace(/^[\u201C"]\s*|\s*[\u201D"]$/g, ""),
      },
    });
  } catch (e) {
    return { ok: false, reason: "draft-failed", error: (e && e.message) || String(e) };
  }
  if (!res || !res.success || !res.draft) {
    return { ok: false, reason: "draft-failed", error: (res && res.error) || "unknown" };
  }

  const draft = res.draft;
  // The card is the source of truth for who the reply goes to.
  draft.cc = pending.cc || draft.cc || "";
  if (!draft.to) draft.to = pending.from;

  let queued;
  try {
    queued = await gateway.submitDraft(draft);
  } catch (e) {
    return { ok: false, reason: "queue-failed", error: (e && e.message) || String(e) };
  }
  if (!queued || !queued.success) {
    return { ok: false, reason: "queue-failed", error: (queued && queued.error) || "unknown" };
  }

  const saved = _update(id, { draftId: queued.draftId, draftedAt: Date.now() });
  return { ok: true, pending: saved || pending, draftId: queued.draftId };
}

/** The stored draft for a pending card (null when not drafted / already handled). */
function _storedDraft(pending) {
  if (!pending || !pending.draftId) return null;
  const { gateway } = _owners();
  if (!gateway || typeof gateway.getDraftById !== "function") return null;
  try {
    return gateway.getDraftById(pending.draftId);
  } catch (e) {
    return null;
  }
}

/**
 * Send the drafted reply. This is the ONLY card action that sends email, and it
 * goes through approvalGateway.approveDraft() — the existing human-in-the-loop owner.
 * @returns {Promise<{ok:boolean, reason?:string, error?:string}>}
 */
async function sendDraftForPending(id) {
  const pending = getPending(id);
  if (!pending) return { ok: false, reason: "not-found" };
  if (!pending.draftId) return { ok: false, reason: "no-draft" };
  if (pending.sentAt) return { ok: false, reason: "already-sent" };

  const { gateway } = _owners();
  if (!gateway || typeof gateway.approveDraft !== "function") {
    return { ok: false, reason: "no-gateway" };
  }

  let res;
  try {
    res = await gateway.approveDraft(pending.draftId);
  } catch (e) {
    return { ok: false, reason: "send-failed", error: (e && e.message) || String(e) };
  }
  if (!res || !res.success) {
    return { ok: false, reason: "send-failed", error: (res && res.error) || "unknown" };
  }
  _update(id, { sentAt: Date.now() });
  _recordToLedger(pending, DRAFT_ACTION.SEND);
  return { ok: true };
}

/** Throw the drafted reply away. Nothing is sent. */
function discardDraftForPending(id) {
  const pending = getPending(id);
  if (!pending) return { ok: false, reason: "not-found" };
  if (!pending.draftId) return { ok: false, reason: "no-draft" };
  if (pending.sentAt) return { ok: false, reason: "already-sent" };

  const { gateway } = _owners();
  if (gateway && typeof gateway.rejectDraft === "function") {
    try {
      gateway.rejectDraft(pending.draftId);
    } catch (e) {
      console.debug("[reply-card] discard skipped:", (e && e.message) || e); // fail-open
    }
  }
  _update(id, { discardedAt: Date.now() });
  _recordToLedger(pending, DRAFT_ACTION.DISCARD);
  return { ok: true };
}

/**
 * The 3-choice keyboard.
 * @returns {{inline_keyboard: Array<Array<object>>}}
 */
function buildEmailReplyKeyboard(id) {
  const L = cardLabels();
  // [Boss 2026-12-24] "Always reply" is NOT offered: the meaning is too ambiguous
  // and auto-reply is not mature yet. Two choices only — reply, or not needed.
  return {
    inline_keyboard: [
      [{ text: L.reply, callback_data: `${CALLBACK_PREFIX}:r:${id}` }],
      [{ text: L.notNeeded, callback_data: `${CALLBACK_PREFIX}:s:${id}` }],
    ],
  };
}

/** The draft card keyboard: nothing is sent until the user taps Send. */
function buildDraftKeyboard(id) {
  const L = cardLabels();
  // [Boss 2026-12-24] ONE draft at a time. Send / Not now, then Edit / Next.
  return {
    inline_keyboard: [
      [
        { text: L.send, callback_data: `${CALLBACK_PREFIX}:y:${id}` },
        { text: L.discard, callback_data: `${CALLBACK_PREFIX}:x:${id}` },
      ],
      [
        { text: L.edit, callback_data: `${CALLBACK_PREFIX}:e:${id}` },
        { text: L.next, callback_data: `${CALLBACK_PREFIX}:n:${id}` },
      ],
    ],
  };
}

function buildResolvedKeyboard(label) {
  return {
    inline_keyboard: [[{ text: label, callback_data: `${CALLBACK_PREFIX}:noop` }]],
  };
}

/** Truncate a body for the card, keeping whole lines where possible. */
function _clip(text, max) {
  const s = String(text || "").trim();
  if (s.length <= max) return s;
  return s.slice(0, max).replace(/\s+\S*$/, "") + " …";
}

/**
 * Card text — PLAIN TEXT, no markdown, human-readable.
 */
function formatEmailCardText(pending = {}) {
  const lines = [];
  lines.push("\uD83D\uDCEC " + (pending.subject || "(no subject)"));
  lines.push("From: " + (pending.from || "(unknown)"));
  if (pending.account) lines.push("Account: " + pending.account);
  lines.push("");
  if (pending.summary) lines.push(pending.summary);
  if (pending.suggestion) {
    lines.push("");
    lines.push("They wrote:");
    lines.push(pending.suggestion);
  }
  lines.push("");
  lines.push("What would you like me to do?");
  return lines.join("\n");
}

/**
 * Draft card text — PLAIN TEXT, shows who it goes to and the full reply.
 * @param {object} pending  the card record
 * @param {object} draft    the queued draft (from approvalGateway)
 */
function formatDraftCardText(pending = {}, draft = null) {
  const lines = [];
  lines.push("\u270D\uFE0F DRAFT \u2014 not sent yet");
  lines.push("To: " + ((draft && draft.to) || pending.from || "(unknown)"));
  const cc = (draft && draft.cc) || pending.cc || "";
  if (cc) lines.push("Cc: " + cc);
  lines.push("Subject: " + ((draft && draft.subject) || pending.subject || "(no subject)"));
  lines.push("");
  lines.push(_clip((draft && draft.body) || "", MAX_BODY_CHARS));
  return lines.join("\n");
}

/**
 * Build the full card message payload.
 * @returns {{text:string, reply_markup:object, pending:object}}
 */
function buildEmailCard(opts = {}) {
  const pending = createPending(opts);
  if (!pending) {
    return {
      text: formatEmailCardText(opts),
      reply_markup: { inline_keyboard: [] },
      pending: null,
    };
  }
  return {
    text: formatEmailCardText(pending),
    reply_markup: buildEmailReplyKeyboard(pending.id),
    pending,
  };
}

/**
 * Re-render a card in its current state — the single source for what a card
 * looks like after any action. Used to edit the SAME Telegram message.
 * @returns {{text:string, reply_markup:object}|null}
 */
function renderCard(id) {
  const pending = getPending(id);
  if (!pending) return null;

  if (pending.sentAt) {
    return {
      text: "\u2705 Sent \u2014 " + (pending.subject || "(no subject)") + "\nTo: " + (pending.from || ""),
      reply_markup: buildResolvedKeyboard("\u2705 Sent"),
    };
  }
  if (pending.discardedAt) {
    return {
      text: "\uD83D\uDDD1 Draft discarded \u2014 " + (pending.subject || "(no subject)"),
      reply_markup: buildResolvedKeyboard("\uD83D\uDDD1 Discarded"),
    };
  }
  if (pending.choice === CHOICE.SKIP) {
    return {
      text: "\uD83D\uDEAB Marked as not needed \u2014 " + (pending.subject || "(no subject)"),
      reply_markup: buildResolvedKeyboard("\uD83D\uDEAB Not needed"),
    };
  }

  const draft = _storedDraft(pending);
  if (pending.draftId && draft) {
    return { text: formatDraftCardText(pending, draft), reply_markup: buildDraftKeyboard(pending.id) };
  }
  if (pending.draftId) {
    // The draft left the queue (approved / rejected from the desktop, or expired).
    return {
      text:
        "\u2139\uFE0F Draft is no longer in the queue \u2014 " +
        (pending.subject || "(no subject)") +
        "\nReply again in chat to start a new one.",
      reply_markup: buildResolvedKeyboard("\u2705 Handled"),
    };
  }
  return { text: formatEmailCardText(pending), reply_markup: buildEmailReplyKeyboard(pending.id) };
}

/**
 * Parse callback_data for this module.
 * @returns {{ok:boolean, action?:string, id?:string}}
 */
function parseCallbackData(data) {
  if (typeof data !== "string") return { ok: false };
  const parts = data.split(":");
  if (parts.length < 2 || parts[0] !== CALLBACK_PREFIX) return { ok: false };
  const verb = parts[1];
  if (verb === "noop") return { ok: true, action: "noop" };
  const id = parts[2] || "";
  if (verb === "r") return { ok: true, action: CHOICE.REPLY, id };
  if (verb === "s") return { ok: true, action: CHOICE.SKIP, id };
  if (verb === "y") return { ok: true, action: DRAFT_ACTION.SEND, id };
  if (verb === "x") return { ok: true, action: DRAFT_ACTION.DISCARD, id };
  if (verb === "e") return { ok: true, action: DRAFT_ACTION.EDIT, id };
  if (verb === "n") return { ok: true, action: DRAFT_ACTION.NEXT, id };
  return { ok: false };
}

function isOurs(data) {
  return typeof data === "string" && data.startsWith(CALLBACK_PREFIX + ":");
}

/**
 * Handle an inbound callback_query for an email card.
 * @returns {Promise<{ok:boolean, action?:string, pending?:object, reason?:string, error?:string, card?:object}>}
 */
async function handleCallbackQuery(cbq) {
  const data = cbq && cbq.data;
  if (!isOurs(data)) return { ok: false, reason: "not-email-card" };
  const parsed = parseCallbackData(data);
  if (!parsed.ok) return { ok: false, reason: "bad-callback" };
  if (parsed.action === "noop") return { ok: true, action: "noop" };

  const id = parsed.id;

  if (parsed.action === DRAFT_ACTION.SEND) {
    const sent = await sendDraftForPending(id);
    return { ...sent, action: DRAFT_ACTION.SEND, card: renderCard(id) };
  }
  if (parsed.action === DRAFT_ACTION.DISCARD) {
    const gone = discardDraftForPending(id);
    return { ...gone, action: DRAFT_ACTION.DISCARD, card: renderCard(id) };
  }

  if (parsed.action === DRAFT_ACTION.EDIT) {
    return beginEdit(id);
  }
  if (parsed.action === DRAFT_ACTION.NEXT) {
    const nxt = nextPendingAfter(id);
    if (!nxt) {
      return {
        ok: true,
        action: DRAFT_ACTION.NEXT,
        card: {
          text: "\u2705 Nothing else waiting \u2014 all handled.",
          reply_markup: { inline_keyboard: [] },
        },
      };
    }
    return { ok: true, action: DRAFT_ACTION.NEXT, pending: nxt, card: renderCard(nxt.id) };
  }

  const res = resolvePending(id, parsed.action);
  if (!res.ok) return { ok: false, reason: res.reason || "resolve-failed" };

  if (parsed.action === CHOICE.REPLY) {
    const drafted = await draftForPending(id);
    if (!drafted.ok) {
      // Let the user try again instead of leaving a dead button.
      _update(id, { resolved: null, choice: null, resolvedAt: null });
      return { ok: false, reason: drafted.reason || "draft-failed", error: drafted.error, action: CHOICE.REPLY };
    }
    return { ok: true, action: CHOICE.REPLY, pending: drafted.pending, card: renderCard(id) };
  }

  return { ok: true, action: parsed.action, pending: res.pending, card: renderCard(id) };
}

/** Human-readable confirmation for the callback toast. */
/**
 * The next card still waiting on the user (sequential flow — one at a time).
 * A card that already has a draft wins, so the user gets something to act on.
 * @returns {object|null}
 */
function nextPendingAfter(id) {
  try {
    const list = _sweep(_load());
    const open = list.filter((x) => x.id !== id && !x.sentAt && !x.discardedAt);
    const drafted = open.filter((x) => x.draftId);
    return drafted[0] || open[0] || null;
  } catch (e) {
    console.debug("[reply-card] nextPendingAfter skipped:", (e && e.message) || e); // fail-open
    return null;
  }
}

/**
 * The ✏️ Edit prompt (sent as a Telegram Force Reply directly under the card,
 * so the user's next message is bound to THIS draft — no ambiguity even when
 * several cards are waiting).
 */
function beginEdit(id) {
  const pending = getPending(id);
  if (!pending) return { ok: false, reason: "not-found" };
  if (!pending.draftId) return { ok: false, reason: "no-draft" };
  const L = cardLabels();
  return {
    ok: true,
    action: DRAFT_ACTION.EDIT,
    pending,
    prompt:
      L.edit +
      " \u2014 reply to this message with what to change.\n" +
      'e.g. "warmer tone" \u00b7 "add the quote $2,400" \u00b7 "shorter, 3 lines"\n' +
      "Nothing is sent until you tap \u2705 Send.",
  };
}

/** Remember which Telegram message is the edit prompt / the card itself. */
function setEditPromptMessage(id, promptMessageId, cardMessageId) {
  return _update(id, {
    editPromptMessageId: promptMessageId || null,
    cardMessageId: cardMessageId || null,
  });
}

/** Match an inbound reply (reply_to_message.message_id) back to its card. */
function pendingByEditPrompt(messageId) {
  if (!messageId) return null;
  try {
    const list = _sweep(_load());
    return list.find((x) => String(x.editPromptMessageId) === String(messageId)) || null;
  } catch (e) {
    console.debug("[reply-card] pendingByEditPrompt skipped:", (e && e.message) || e); // fail-open
    return null;
  }
}

/**
 * Apply the user's change instruction to the drafted reply — IN PLACE, no send.
 * Uses the existing owners (draftEngine.refineDraft + gateway.updateDraft).
 * @returns {Promise<{ok:boolean, reason?:string, card?:object}>}
 */
async function applyEdit(id, instruction) {
  const text = String(instruction || "").trim();
  if (!text) return { ok: false, reason: "empty-instruction" };
  const pending = getPending(id);
  if (!pending) return { ok: false, reason: "not-found" };
  if (pending.sentAt) return { ok: false, reason: "already-sent" };
  if (!pending.draftId) return { ok: false, reason: "no-draft" };

  const { draftEngine, gateway } = _owners();
  if (!draftEngine || typeof draftEngine.refineDraft !== "function") {
    return { ok: false, reason: "no-draft-engine" };
  }
  if (!gateway || typeof gateway.updateDraft !== "function") {
    return { ok: false, reason: "no-gateway" };
  }

  const draft = _storedDraft(pending);
  if (!draft) return { ok: false, reason: "no-draft" };

  let res;
  try {
    res = await draftEngine.refineDraft({ currentBody: draft.body || "", instruction: text });
  } catch (e) {
    return { ok: false, reason: "refine-failed", error: (e && e.message) || String(e) };
  }
  const d = res && res.draft;
  const newBody = (d && (d.body || d.text)) || (res && res.body) || "";
  if (!res || !res.success || !newBody) {
    return { ok: false, reason: "refine-failed", error: (res && res.error) || "empty" };
  }

  try {
    gateway.updateDraft(pending.draftId, { body: newBody });
  } catch (e) {
    return { ok: false, reason: "update-failed", error: (e && e.message) || String(e) };
  }
  _update(id, { editedAt: Date.now(), editPromptMessageId: null });
  return { ok: true, action: DRAFT_ACTION.EDIT, pending: getPending(id), card: renderCard(id) };
}

function describeChoice(choice) {
  if (choice === CHOICE.REPLY) return "\u270D\uFE0F Draft ready \u2014 check it below.";
  if (choice === CHOICE.SKIP) return "\uD83D\uDEAB Marked as not needed.";
  if (choice === DRAFT_ACTION.SEND) return "\u2705 Sent.";
  if (choice === DRAFT_ACTION.DISCARD) return "\uD83D\uDDD1 Draft discarded.";
  if (choice === DRAFT_ACTION.EDIT) return "\u270F\uFE0F Reply to the prompt to change the draft.";
  if (choice === DRAFT_ACTION.NEXT) return "\u23ED Next.";
  return "";
}

function _reset() {
  try {
    _deps = null;
    const file = _file();
    if (file && fs.existsSync(file)) fs.unlinkSync(file);
    // [2026-12-24] the always-reply path was removed in #5556 (f5402d359) —
    // its _alwaysFile() helper no longer exists. Keeping the call broke the
    // lint-gate no-undef check on main. The pending store is the only file.
    return true;
  } catch (e) {
    return false;
  }
}

module.exports = {
  CALLBACK_PREFIX,
  CHOICE,
  DRAFT_ACTION,
  FILE_NAME,
  createPending,
  getPending,
  resolvePending,
  buildEmailReplyKeyboard,
  buildDraftKeyboard,
  buildResolvedKeyboard,
  formatEmailCardText,
  formatDraftCardText,
  buildEmailCard,
  renderCard,
  parseCallbackData,
  isOurs,
  handleCallbackQuery,
  describeChoice,
  draftForPending,
  sendDraftForPending,
  discardDraftForPending,
  nextPendingAfter,
  beginEdit,
  setEditPromptMessage,
  pendingByEditPrompt,
  applyEdit,
  setDeps,
  _reset,
};
