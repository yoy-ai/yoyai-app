// AME C601 — User-intake band, VERBATIM cut from relay.js L414-485.
const logger = require("../runtime/logger");

// [FIX 2026-11-23 duplicate-ingestion] One Telegram message was reaching the AI
// twice: once as the desktop/arc-projection copy (⟨ts⟩ prefix + ⟦ref: arc …⟧
// chains) and once via the channel adapter ("(Telegram)" label). Worse, each
// re-injection got re-tagged, so ref chains ACCUMULATED (1→7 observed on a
// single "Please continue") and copies multiplied (up to 27 observed). Guard:
// normalize BOTH decorations away, hash the remainder, and drop any re-arrival
// inside _INTAKE_DEDUP_MS. Per-process bounded Map, house style of
// dedup-window.js (which dedups per channel message_id but cannot see
// cross-path re-wraps because each copy carries a fresh id and decoration).
const _INTAKE_DEDUP_MS = 60000;
const _INTAKE_WINDOW_MAX = 200;
// [2026-12-07 Charles — keyed E2E, reproduced deterministically] The window above is for PROJECTION
// copies (⟨ts⟩ stamps, ⟦ref⟧ chains, "(Telegram)" badges) and for byte-identical echoes that arrive
// MID-RUN (the :302 T13-E shape, 5.4s after the original). It must NOT be a blanket 60s ban on the same
// words: a user who re-sends "continue" / "yes" / the same question with another file within a minute
// had the second message dropped as a "transport echo" — the UI showed "thinking…" forever, no turn, no
// error (UAT inst-charles-e2e-fix 05:31:49Z: identical text 57s after the first, zero provider calls).
// So a same-text arrival is a repeat only when it IS an echo: decorated, a plain double-fire, or the
// original turn is still in flight. After that turn completes, the same words are a real re-ask.
const _INTAKE_PLAIN_DEDUP_MS = 2000;
const _intakeSeen = new Map(); // normalized text -> { ts, decorated, inFlight }

/** True when normalisation actually removed a projection decoration (⟨ts⟩ / ⟦ref⟧ / "(Telegram)"). */
function _isDecoratedIntake(raw) {
  const t = typeof raw === "string" ? raw : "";
  const n = _normalizeIntakeText(t);
  return !!t.trim() && n !== t.trim();
}
function _releaseIntake(raw) {
  const t = _normalizeIntakeText(raw);
  const prev = _intakeSeen.get(t);
  if (prev) prev.inFlight = false;
}
// ECMAScript \s, as single code points, so the normalisers below never need a regex.
function _isWs(c) {
  return (
    c === 32 ||
    (c >= 9 && c <= 13) ||
    c === 0xa0 ||
    c === 0xfeff ||
    c === 0x2028 ||
    c === 0x2029 ||
    (c >= 0x2000 && c <= 0x200a) ||
    c === 0x205f ||
    c === 0x3000
  );
}
// Leading ⟨ts⟩ stamp(s). One left-to-right pass; stops at the first character that is not
// part of a complete stamp (an unclosed ⟨ ends the chain there, like the regex did).
function _stripLeadingTimestampStamps(t) {
  const n = t.length;
  let i = 0;
  while (i < n && t.charCodeAt(i) === 0x27e8) {
    const close = t.indexOf("\u27e9", i + 1);
    if (close < 0) return i === 0 ? t : t.slice(i);
    let j = close + 1;
    while (j < n && _isWs(t.charCodeAt(j))) j++;
    i = j;
  }
  return i === 0 ? t : t.slice(i);
}
// Trailing ⟦ref: …⟧ chain(s), anchored at end of string. Earliest start wins, exactly as the
// regex did: walk back over whole chains, then take the opening ⟦ with no ⟧ between it and the
// closing ⟧ of that chain.
function _stripTrailingRefChains(t) {
  const n = t.length;
  let k = n;
  while (k > 0 && _isWs(t.charCodeAt(k - 1))) k--;
  let changed = false;
  while (k > 0 && t.charCodeAt(k - 1) === 0x27e7) {
    let open = -1;
    for (let i = k - 2; i >= 0; i--) {
      const c = t.charCodeAt(i);
      if (c === 0x27e7) break;
      if (c === 0x27e6) open = i;
    }
    if (open < 0) return t;
    let m = open;
    while (m > 0 && _isWs(t.charCodeAt(m - 1))) m--;
    k = m;
    changed = true;
  }
  return changed ? t.slice(0, k) : t;
}
// Trailing "(Telegram)" badge plus the whitespace either side of it. The badge must be the
// last non-whitespace text of the message, exactly as the regex required.
function _stripTrailingTelegramBadge(t) {
  const badge = "(Telegram)";
  const n = t.length;
  let k = n;
  while (k > 0 && _isWs(t.charCodeAt(k - 1))) k--;
  if (k < badge.length || t.slice(k - badge.length, k) !== badge) return t;
  let m = k - badge.length;
  while (m > 0 && _isWs(t.charCodeAt(m - 1))) m--;
  return t.slice(0, m);
}
function _normalizeIntakeText(raw) {
  let t = typeof raw === "string" ? raw : "";
  t = _stripLeadingTimestampStamps(t); // leading ⟨ts⟩ stamp(s)
  t = _stripTrailingRefChains(t); // trailing ⟦ref: …⟧ chain(s)
  t = _stripTrailingTelegramBadge(t); // channel badge if inlined
  return t.trim();
}
function _peekRepeatIntake(raw, nowMs) {
  // Read-only dedup probe: same recognition as _isRepeatIntake, records NOTHING,
  // never prunes. For pre-intake gates (e.g. the SmartMerge echo guard) that must
  // consult the window without consuming a first arrival.
  const t = _normalizeIntakeText(raw);
  if (!t) return false;
  const prev = _intakeSeen.get(t);
  if (!prev) return false;
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const age = now - prev.ts;
  if (age > _INTAKE_DEDUP_MS) return false; // window elapsed: never a repeat
  if (prev.decorated || _isDecoratedIntake(raw)) return true; // projection copy, whatever the timing
  if (age <= _INTAKE_PLAIN_DEDUP_MS) return true; // plain double-fire
  return prev.inFlight === true; // plain byte-identical echo while the original is still running
}
function _isRepeatIntake(raw, nowMs) {
  if (_peekRepeatIntake(raw, nowMs)) return true;
  const t = _normalizeIntakeText(raw);
  if (!t) return false;
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  if (_intakeSeen.size > _INTAKE_WINDOW_MAX) {
    for (const [k, rec] of _intakeSeen) if (now - rec.ts > _INTAKE_DEDUP_MS) _intakeSeen.delete(k);
  }
  _intakeSeen.set(t, { ts: now, decorated: _isDecoratedIntake(raw), inFlight: true });
  return false;
}
module.exports._isRepeatIntake = _isRepeatIntake;
module.exports._peekRepeatIntake = _peekRepeatIntake;
module.exports._releaseIntake = _releaseIntake;

// [W331 2026-11-06] eyevu/stop/apikey control frames from the relay must never reach the AI
// They arrive as JSON text via relay /api/send broadcast. If they ever enter the user intake
// stream, the AI would 'react' to a screenshot frame (Boss-reported bug). Guard: detect and drop.
function _isYoyControlFrame(text) {
  if (typeof text !== "string") return false;
  if (text.indexOf("yoyControl") === -1) return false; // fast path: only parse candidates
  try {
    const o = JSON.parse(text);
    return !!(o && o.yoyControl);
  } catch (_) {
    return false;
  }
}
module.exports._isYoyControlFrame = _isYoyControlFrame;

// Zero behavior change: YOY Link user-history tracking (phone sees both sides),
// real-time desktop-user mirror push to registered phones, session-manager record,
// telemetry message_submitted event, and tool-executor trusted-source wiring.
// Delegate contract:
//   in:  channelName, messageData (original params, unmodified)
//   out: undefined on fall-through; {duplicate:true} when the cross-path
//   dedup recognises a transport echo — the caller MUST abort the turn
//   (relay.js _pmUserIntake early-return, 2026-11-23 turn-abort fix)
//   deps(this): yoyLinkRef, sessionManager, telemetry, toolExecutor
//   deps(module): logger
function applyPmUserIntakeMethods(proto) {
  // [FIX 2026-11-29 :302 T13-E] Pre-intake echo peek for the SmartMerge gate —
  // records nothing (see _peekRepeatIntake); the real record still happens on the
  // genuine first arrival inside _pmUserIntake.
  proto._pmUserIntakePeekEcho = function (raw) {
    return _peekRepeatIntake(raw);
  };
  // [2026-12-07] the turn for `raw` has ended: the same words arriving now are a re-ask, not an echo
  proto._pmIntakeRelease = function (raw) {
    _releaseIntake(raw);
  };
  proto._pmUserIntake = async function (channelName, messageData) {
    // Screenshot/control envelopes are rendered to the user but are not user instructions.
    // Drop them before history, telemetry, and tool-executor intake.
    if (_isYoyControlFrame(messageData?.text)) return;
    // [FIX 2026-11-23] Cross-path duplicate suppression — same text arriving via
    // a second ingestion path within the window is a transport echo, not a new
    // instruction. Drop before history/mirror/session intake so nothing doubles.
    if (_isRepeatIntake(messageData?.text)) {
      logger.debug("[Relay] Intake dedup: dropped repeat copy of a just-seen message");
      // [FIX 2026-11-23 turn-abort] Returning {duplicate:true} tells the host
      // _processMessage to unwind the WHOLE turn. #4440 stopped here with a bare
      // return, which only skipped this side-effect band — the caller (relay.js
      // _processMessage) never looked at the result and ran the AI pipeline
      // anyway, so one Telegram send still produced TWO AI turns (two
      // PROMPT-ECHO memory_search lines ~6s apart, 2026-11-23 00:13:38/44).
      return { duplicate: true };
    }
    // v1.5.202: Track user messages in YOY Link history buffer so the phone sees
    // both sides of the conversation (not just AI responses) when it reconnects.
    // Use displayText (original text without injected context) when available.
    const _userHistoryText = messageData.displayText || messageData.text || "";
    if (_userHistoryText) {
      try {
        // Pass media reference so phone history shows images (HTTPS URLs only — not data URIs)
        const _histMedia = (() => {
          const atts = messageData.attachments || [];
          // Check both a.url and a.data — phone stores HTTPS URL in msg.media.data
          // which maps to attachment.url in yoy-link.js _handleDeviceMessage
          const img = atts.find((a) => {
            const u = a.url || a.data || "";
            return typeof u === "string" && u.startsWith("http");
          });
          if (!img) return null;
          const mediaUrl = img.url?.startsWith("http") ? img.url : img.data?.startsWith("http") ? img.data : null;
          return mediaUrl ? { type: img.type || "image", url: mediaUrl, name: img.name || "" } : null;
        })();
        this.yoyLinkRef?.trackMessage("user", _userHistoryText, _histMedia);
        // [FIX 2026-09-20 UX-PARITY] Real-time mirror: when the user types on DESKTOP,
        // push their message to all phones instantly (not only after reconnect).
        // Uses the yoyControl envelope so phone renders it as a USER bubble (not AI).
        // Skip when the message CAME from a phone — that device already has it.
        if (messageData.from !== "phone" && this.yoyLinkRef?.registeredDevices?.length > 0) {
          try {
            const _mirrorPayload = JSON.stringify({
              yoyControl: true,
              type: "user_message",
              text: _userHistoryText,
              media: _histMedia || null,
              ts: Date.now(),
            });
            for (const _tok of this.yoyLinkRef.registeredDevices.map((d) => d.token)) {
              await this.yoyLinkRef
                .send(_mirrorPayload, null, { targetToken: _tok })
                .catch((_mirrorErr) =>
                  logger.debug(
                    "[Relay] desktop-user mirror send skipped: " +
                      String(_mirrorErr?.message || _mirrorErr).slice(0, 160),
                  ),
                );
            }
          } catch (_me) {
            logger.debug("[Relay] Desktop-user mirror push failed:", _me.message);
          }
        }
      } catch (e) {
        console.warn("[Relay] User history tracking error:", e.message);
      }
    }

    // v1.5.106: Record in session manager
    const sessionInfo = this.sessionManager.recordMessage("user", (messageData.text || "").length);
    if (this.telemetry) {
      this.telemetry.logEvent(
        "message_submitted",
        {
          source: channelName,
          messageLength: messageData?.text ? String(messageData.text).length : 0,
          containsAttachment: Array.isArray(messageData?.attachments) && messageData.attachments.length > 0,
          attachmentCount: Array.isArray(messageData?.attachments) ? messageData.attachments.length : 0,
        },
        { process: "relay" },
      );
    }

    // ProactiveTick removed — no longer needed
    // Set trusted source on tool executor for security bypass
    // Supports all channels: chatId (Telegram), userId (Discord/Slack/Line/etc), from (WhatsApp)
    if (this.toolExecutor && typeof this.toolExecutor.setRequestSource === "function") {
      const source =
        channelName === "desktop"
          ? "__desktop_ui__"
          : messageData.chatId || messageData.userId || messageData.from || null;
      this.toolExecutor.setRequestSource(source);
      this.toolExecutor.setRequestChannel(channelName);
      logger.debug(`[Chatroom] Tool executor source set: ${source} (${channelName})`);
    }
  };
}

module.exports = { applyPmUserIntakeMethods, _isYoyControlFrame, _isRepeatIntake, _peekRepeatIntake, _releaseIntake };
