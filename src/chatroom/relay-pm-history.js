// AME C507 — History intake band, VERBATIM cut from relay.js _processMessage L541-616.
// Zero behavior change: sanitize user text -> build msgEntry -> topic-bound push +
// immediate save. ctx-passing contract (spec red line 1):
//   in:  channelName, messageData, _semanticContextHint, _requestHistoryRef, _requestTopicId
//   out: _cleanedUserText, _cleanedDisplayText, msgEntry (set onto ctx)
const { stripToolMarkup, hasToolMarkup } = require("./sanitize-tool-markup");
const { spillInlineAttachments } = require("./inline-attachment-spill");

function applyPmHistoryMethods(proto) {
  proto._pmHistoryIntake = function (ctx) {
    const { channelName, messageData, _requestHistoryRef, _requestTopicId } = ctx;
    let _semanticContextHint = ctx._semanticContextHint;
    // ── verbatim body (relay.js L542-616) ──
    // Strip __YOY_THINK__ prefix at relay boundary — it is a frontend thinking-depth signal only.
    // thinkDepth is already carried separately in messageData.thinkDepth.
    // Storing the raw prefix in history causes it to appear in chat on reload and leaks into
    // AI context as literal text. Always strip before writing history or broadcasting.
    let _cleanedUserText = (messageData.text || "").replace(/^__YOY_THINK__\s*/i, "").trim();
    // 2026-10-19: a client that echoed polluted assistant text back upstream
    // re-injects tool markup as "user" content (observed in history). Strip it
    // at the boundary so it can never enter history or the prompt.
    if (hasToolMarkup(_cleanedUserText)) _cleanedUserText = stripToolMarkup(_cleanedUserText);
    // Also strip from displayText if set (rare, but be safe)
    let _cleanedDisplayText = messageData.displayText
      ? messageData.displayText.replace(/^__YOY_THINK__\s*/i, "").trim()
      : _cleanedUserText;
    if (hasToolMarkup(_cleanedDisplayText)) _cleanedDisplayText = stripToolMarkup(_cleanedDisplayText);

    // Store attachment metadata in history so LLM remembers files across turns
    const _attachSummary =
      messageData.attachments && messageData.attachments.length > 0
        ? messageData.attachments.map((a) => `${a.name || "file"} (${a.mimeType || a.type || "unknown"})`).join(", ")
        : null;
    // 🔒 ATTACHMENT-BOMB GUARD (2026-09-12): Never persist oversized base64 data URIs
    // into history.json. A single 15MB PPTX base64 blob bloated a topic file to 15MB,
    // causing 60s auto-save rewrites + a runaway ONNX embedder burning 100% CPU for 46h.
    // Files are re-opened via localPath (see buildRehydratedAttachmentsForFollowUp →
    // asset.transport.localPath), so the inline copy is redundant. Keep small inline
    // blobs (<512KB, e.g. compressed thumbnails) for zero-config vision follow-ups.
    const _MAX_INLINE_ATTACH_BYTES = 512 * 1024;
    // chat:inline-attachment-lost-next-turn — this map used to rewrite `url` to
    // `a.localPath || a.fileUrl || null`. For an INLINE-ONLY attachment (desktop paste,
    // Telegram inline upload — anything that never landed on disk) BOTH fallbacks are
    // absent, so url became null: the entry kept a name and a mimeType but no reachable
    // bytes, and the follow-up turn's buildRehydratedAttachmentsForFollowUp()
    // hasManagedReference gate saw nothing and dropped the attachment on turn 2.
    // The payload still never enters history.json — the bytes are spilled to ONE durable
    // file and that pointer is persisted (pure owner: inline-attachment-spill.js).
    // Existing localPath/fileUrl wins unchanged; small blobs stay inline for vision.
    const _sanitizedAttachments = spillInlineAttachments(messageData.attachments || [], {
      maxInlineBytes: _MAX_INLINE_ATTACH_BYTES,
      // 2026-11-24 (row: consolidate #4575/#4573/#4570): ONE owner, both sizes.
      // persistAnySize makes the shared spill owner the only place inline bytes ever hit disk
      // — no second spill module, no second flag vocabulary to drift.
      persistAnySize: true,
      // Small images stay inline: resolveVisionUrl() prefers a data: URI for vision.
      keepInlineMimes: ["image/"],
      ...(this._inlineSpillDeps || {}),
    });
    const msgEntry = {
      role: "user",
      channel: channelName,
      text: _semanticContextHint
        ? `[Context hint: ${_semanticContextHint}]\n\n${_cleanedUserText}`
        : _cleanedUserText + (_attachSummary ? `\n[User attached: ${_attachSummary}]` : ""),
      timestamp: Date.now(),
      _attachments: _sanitizedAttachments,
      // R02-F001 (2026-10-08): event identity for idempotent dedup. Channel
      // messages carry a provider messageId (Telegram message_id etc.).
      // Dedup by identity, never by text — a user legitimately re-sending the
      // same text within 90s (different messageId) must NOT be swallowed.
      ...(messageData.messageId != null && {
        _eventId: `${channelName}:${messageData.messageId}`,
      }),
    };
    // ⚠️ TOPIC BINDING FIX: Push the user message to the topic-BOUND history ref,
    // not this.history — which may have been swapped to another topic by switchToTopic()
    // while this message was queued. Otherwise the user's message lands in the wrong topic.
    // ✦✦ [REPLAY GUARD 2026-11-06] Restart-replay dedup (the 2026-11-05 chatroom
    // doubles: Boss's desktop message re-delivered 350-637s later by a fresh
    // generation, re-appended because desktop messages carry no _eventId and the
    // save-time dedup window is only 90s). During the boot window ONLY, if the
    // last history entry is the same user + same text within 2h, this is a
    // replay -> skip push/save and let the caller skip the turn. Outside the
    // boot window nothing changes: a legitimate re-send is never swallowed.
    const _bootMs = Number(process.env.YOY_REPLAY_GUARD_BOOT_MS) || 600000; // 10 min
    if (process.uptime() * 1000 < _bootMs) {
      const _lastEntry = _requestHistoryRef[_requestHistoryRef.length - 1];
      if (
        _lastEntry &&
        _lastEntry.role === "user" &&
        String(_lastEntry.text || "") === String(msgEntry.text || "") &&
        typeof _lastEntry.timestamp === "number" &&
        msgEntry.timestamp - _lastEntry.timestamp > 0 &&
        msgEntry.timestamp - _lastEntry.timestamp < 2 * 60 * 60 * 1000
      ) {
        ctx.duplicateIntake = true;
        ctx._cleanedUserText = _cleanedUserText;
        ctx._cleanedDisplayText = _cleanedDisplayText;
        ctx.msgEntry = msgEntry;
        return;
      }
    }
    _requestHistoryRef.push(msgEntry);
    // ⚠️ POINTER-IDENTITY FIX (2026-08-25): _requestHistoryRef is a FRESH array
    // loaded from disk by the topic-binding block above — it can NEVER be ===
    // this.history, so the legacy sync below never ran. User messages were
    // silently dropped from every saveHistory() write (topic files became
    // assistant-only from Aug 23 onwards). Fix: when the request topic IS the
    // active topic, re-point this.history at the request array so user AND
    // assistant messages land in the SAME array and persist together.
    if (_requestTopicId === (this._activeTopicId || "home")) {
      this.history = _requestHistoryRef;
      // Defense-in-depth: persist the user message to disk immediately —
      // crash-safe, and protects against parallel same-topic requests.
      if (this.topicManager && typeof this.topicManager.saveTopicHistory === "function") {
        try {
          this.topicManager.saveTopicHistory(_requestTopicId, _requestHistoryRef);
        } catch (_e) {
          if (global.YOY_DEBUG) console.warn("[Topics] immediate user-msg save failed:", _e?.message);
        }
      }
    } else if (_requestHistoryRef === this.history) {
      this.history = _requestHistoryRef; // keep pointer in sync
    }

    ctx._cleanedUserText = _cleanedUserText;
    ctx._cleanedDisplayText = _cleanedDisplayText;
    ctx.msgEntry = msgEntry;
  };
}

module.exports = { applyPmHistoryMethods };
