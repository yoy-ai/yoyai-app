// telegram-media-group-family.js — media-group batching family extracted from
// telegram-media-methods.js (AME C643).
// Methods: _flushMediaGroup, _processMediaGroup
// Prototype-wiring mixin — chatroom house style. Bodies byte-verbatim from
// telegram-media-methods.js; only the family wrapper is new (C639 seam pattern).
// Deps: logger only (this.relay/downloadFile/_startTyping resolve on the handler).

const logger = require("../runtime/logger.js");

// Media part specs — single owner for the five download-or-fail blocks that
// were duplicated inline in _processMediaGroup (photo/document/video/audio/voice).
// Order matters and is preserved from the original inline code: a message
// carrying BOTH a photo and a document downloads both, photo first.
const MEDIA_PART_SPECS = [
  {
    // Photos — take the largest size in the array
    get: (m) => (m.photo && m.photo.length > 0 ? { fileId: m.photo[m.photo.length - 1].file_id } : null),
  },
  {
    // Documents — keep the Telegram file_name
    get: (m) => (m.document ? { fileId: m.document.file_id } : null),
    decorate: (att, m) => {
      att.name = m.document.file_name || att.name || "document";
      att.filename = att.name;
    },
  },
  {
    // Videos
    get: (m) => (m.video ? { fileId: m.video.file_id } : null),
  },
  {
    // Audio
    get: (m) => (m.audio ? { fileId: m.audio.file_id } : null),
  },
  {
    // Voice — normalise to an audio attachment
    get: (m) => (m.voice ? { fileId: m.voice.file_id } : null),
    decorate: (att) => {
      att.type = "audio";
      att.name = "voice-message.ogg";
      att.mimeType = att.mimeType || "audio/ogg";
    },
  },
];

// Download every media part of every message, in original order, counting
// failures per part exactly like the former inline blocks did.
async function collectMediaGroupAttachments(messages, downloadFile) {
  const attachments = [];
  let failedCount = 0;

  for (const message of messages) {
    for (const spec of MEDIA_PART_SPECS) {
      const part = spec.get(message);
      if (!part) continue;

      const att = await downloadFile(part.fileId);
      if (att) {
        if (spec.decorate) spec.decorate(att, message);
        attachments.push(att);
      } else {
        failedCount++;
      }
    }
  }

  return { attachments, failedCount };
}

function applyTelegramMediaGroupMethods(TelegramHandler) {
  // ── Media Group Batching ─────────────────────────────────────────
  // When Telegram delivers messages with the same media_group_id, we
  // buffer them for _mediaGroupTimeout ms, then combine into one message
  // with multiple attachments — so the AI sees "5 photos" not "5 messages".

  TelegramHandler.prototype._flushMediaGroup = function (bufferKey) {
    const group = this._mediaGroupBuffers.get(bufferKey);
    if (!group) return;
    this._mediaGroupBuffers.delete(bufferKey);
    if (group.timer) clearTimeout(group.timer);

    if (group.messages.length === 0) return;
    logger.debug("[Telegram] Flushing media group: " + bufferKey + " (" + group.messages.length + " items)");

    // Process all messages in the group as one batch
    this._processMediaGroup(group.messages);
  };

  TelegramHandler.prototype._processMediaGroup = async function (messages) {
    // Merge text from caption of first message (or empty)
    const firstWithText = messages.find((m) => (m.text || m.caption || "").trim());
    let text = firstWithText ? (firstWithText.text || firstWithText.caption || "").trim() : "";

    // Download all attachments from all messages (single owner: spec table
    // + collectMediaGroupAttachments — formerly five inline blocks)
    const { attachments, failedCount } = await collectMediaGroupAttachments(messages, (fileId) =>
      this.downloadFile(fileId),
    );

    // Build default text if no caption
    if (!text && attachments.length > 0) {
      const imgCount = attachments.filter((a) => a.type === "image").length;
      text =
        imgCount > 0
          ? "[Sent " + imgCount + " image" + (imgCount > 1 ? "s" : "") + " in a batch]"
          : "[Sent " + attachments.length + " file" + (attachments.length > 1 ? "s" : "") + " in a batch]";
    }

    // Add note about failed downloads
    if (failedCount > 0) {
      text += " [Note: " + failedCount + " file(s) could not be downloaded]";
    }

    if (!text && attachments.length === 0) return;

    const senderChatId = String(messages[0].chat.id);
    const msgId = String(messages[0].message_id);

    logger.debug(
      "[Telegram] Media group from " + senderChatId + ": " + text + " + " + attachments.length + " attachment(s)",
    );

    this._startTyping(senderChatId);

    if (this.relay) {
      await this.relay.receiveMessage("telegram", {
        text: text,
        chatId: senderChatId,
        messageId: msgId,
        userId: String(messages[0].from?.id),
        // P4: stamp channel so AttachmentRegistry can scope assets per channel (design §5.5)
        attachments:
          attachments.length > 0
            ? attachments.map((a) => ({ ...a, channel: a.channel || "telegram", messageId: a.messageId || msgId }))
            : undefined,
      });
    }
  };
}

module.exports = { applyTelegramMediaGroupMethods };
