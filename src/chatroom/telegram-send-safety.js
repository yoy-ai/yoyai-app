/**
 * [P2-15 2026-10-25] Duplicate-send prevention semantics for Telegram.
 *
 * Boss reported duplicate/triplicate documents + charts on Telegram. Root
 * cause: outbound POSTs (sendMessage/sendPhoto/sendDocument) were retried on
 * AMBIGUOUS failures (abort/timeout). A timed-out upload often DELIVERED — the
 * client just gave up waiting for the response — so every blind retry added
 * another copy (up to 4), and the photo→document fallback then sent the file
 * yet again. Reports/charts are big payloads on slow uplinks = the exact
 * victims.
 *
 * The Bot API has NO idempotency key, so a send retry is only safe when we can
 * PROVE nothing was delivered:
 *   SAFE      — connection never established (DNS / refused): retry allowed.
 *   AMBIGUOUS — timeout / abort / reset after send: assume delivered, never
 *               blind-retry; callers must not auto-fallback either.
 * Downloads (GET) are idempotent and keep the full transient retry list.
 */
const SAFE_SEND_RETRY = /ENOTFOUND|EAI_AGAIN|ECONNREFUSED/i;
const AMBIGUOUS_SEND_FAIL = /aborted|timeout|ETIMEDOUT|ECONNRESET|socket hang up|network|fetch failed/i;

function isSafeSendRetry(msg) {
  return SAFE_SEND_RETRY.test(String(msg || ""));
}

function isAmbiguousSendFail(msg) {
  return AMBIGUOUS_SEND_FAIL.test(String(msg || ""));
}

/** Tag an error as "may have delivered" so callers skip duplicate-risk fallbacks. */
function markAmbiguous(err) {
  if (err && typeof err === "object") err._tgAmbiguous = true;
  return err;
}

// ── [P1-DELIVERY 2026-10-26] Outbound text normalization ─────────────────────
// Fleet incident (Brian 14:55 / Grace 15:07 UTC): a caller passed a non-string
// (object from media/voice paths) into TelegramHandler._sendText — `text?.trim()`
// THREW, the send died, and the room saw nothing/partial while the AI had
// actually finished. Normalization lives here (send-safety domain) so the
// telegram.js size guard stays untouched. Arrays of content blocks join their
// text parts; objects unwrap .text/.content/.caption; scalars stringify.
function normalizeOutboundText(text) {
  if (typeof text === "string") return text;
  if (text == null) return "";
  if (Array.isArray(text)) return text.map((b) => (typeof b === "string" ? b : b?.text || "")).join("");
  if (typeof text === "object") return String(text.text ?? text.content ?? text.caption ?? "");
  return String(text);
}

// ── [2026-12-23] CommonMark bold → Telegram legacy Markdown ──────────────────
// WHY: the LLM writes CommonMark (`**bold**`), but every Telegram send goes out
// with parse_mode "Markdown" (legacy), where bold is a SINGLE asterisk. Telegram
// either drops the bold or rejects the message ("can't parse entities") and the
// retry ladder falls back to plain text — the user sees raw `**`. Code spans and
// fenced blocks pass through untouched so real code stays byte-exact. Idempotent:
// a converted string has no `**` left, so the _sendChunked re-entry is a no-op.
const _TG_CODE_OR_BOLD = /(```[\s\S]*?```|`[^`\n]*`)|(\*\*[^\n*][^\n]*?\*\*)/g;

function toTelegramMarkdown(text) {
  if (typeof text !== "string" || text.indexOf("**") === -1) return text;
  return text.replace(_TG_CODE_OR_BOLD, (m, code, bold) => (code ? code : "*" + bold.slice(2, -2) + "*"));
}

module.exports = {
  isSafeSendRetry,

  markAmbiguous,
  normalizeOutboundText,
  toTelegramMarkdown,
};
