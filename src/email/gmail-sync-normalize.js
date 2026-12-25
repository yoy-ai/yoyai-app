// gmail-sync-normalize.js — message mapping + parse/skip/normalize family for GmailSync
// Split out of src/email/gmail-sync.js (u313, AME Phase-3 monster clearance, <=800 lines).
// Prototype-wiring mixin, chatroom house style (cf. yoy-link-device-methods.js):
// method BODIES are byte-verbatim from gmail-sync.js; only the header line of each
// method is adapted to assignment form (class method -> prototype = function).
// Deps injected from gmail-sync.js: SKIP_LABELS, SKIP_CATEGORIES.

"use strict";

// [2026-11-20 debt-beat] applyGmailSyncNormalizeMethods 179L -> thin orchestrator +
// six single-owner _wire* helpers; method bodies relocated verbatim, no behaviour change.

function _wireIsAutomated(GmailSync) {
  /**
   * Check if email looks automated (noreply, auto-reply, etc.)
   */
  GmailSync.prototype._isAutomated = function (email) {
    const from = (email.from || "").toLowerCase();
    const subject = (email.subject || "").toLowerCase();
    const autoPatterns = [
      "noreply@",
      "no-reply@",
      "notification@",
      "mailer@",
      "bounce@",
      "do-not-reply@",
      "donotreply@",
      "automated",
      "unsubscribe",
      "maildaemon",
      "postmaster@",
      "mailer-daemon",
    ];
    if (autoPatterns.some((p) => from.includes(p))) return true;
    // Subject-only patterns (from might be a real person but subject says auto)
    if (subject.startsWith("fw:") && subject.includes("auto-reply")) return true;
    if (subject.includes("automatic reply") || subject.includes("out of office")) return true;
    return false;
  };
}

function _wireGapiNormalize(GmailSync) {
  /**
   * Normalize a Gmail API message to our standard email JSON format
   */
  GmailSync.prototype._normalizeGapiMessage = function (msg) {
    const headers = {};
    (msg.payload?.headers || []).forEach((h) => {
      headers[h.name.toLowerCase()] = h.value;
    });

    // Extract body text
    let textBody = "";
    const parts = msg.payload?.parts || [msg.payload];
    for (const part of parts) {
      if (part.mimeType === "text/plain" && part.body?.data) {
        textBody = Buffer.from(part.body.data, "base64").toString("utf8");
        break;
      }
    }
    // Fallback: try HTML body if no plain text
    if (!textBody) {
      for (const part of parts) {
        if (part.mimeType === "text/html" && part.body?.data) {
          const html = Buffer.from(part.body.data, "base64").toString("utf8");
          // Simple HTML to text — strip tags
          textBody = html
            .replace(/<[^>]+>/g, " ")
            .replace(/\s+/g, " ")
            .trim();
          break;
        }
      }
    }

    const dateStr = headers.date || "";
    let dateISO = "";
    try {
      dateISO = new Date(dateStr).toISOString();
    } catch (_) {
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    }

    return {
      type: "email",
      source: "gmail-api",
      gmailId: msg.id,
      threadId: msg.threadId,
      messageId: headers["message-id"] || "",
      subject: headers.subject || "(no subject)",
      from: headers.from || "",
      to: (headers.to || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      cc: (headers.cc || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      date: dateISO,
      dateReadable: dateStr,
      textBody,
      snippet: (textBody || "").slice(0, 300).trim(),
      listUnsubscribe: headers["list-unsubscribe"] || "",
      listUnsubscribePost: headers["list-unsubscribe-post"] || "",
      labels: msg.labelIds || [],
      attachments: (msg.payload?.parts || [])
        .filter((p) => p.filename && p.filename.length > 0)
        .map((p) => ({
          filename: p.filename,
          contentType: p.mimeType,
          size: p.body?.size || 0,
        })),
      syncedAt: new Date().toISOString(),
    };
  };
}

function _wireDateRange(GmailSync) {
  GmailSync.prototype._parseDateRange = function (range) {
    if (!range || range === "all") return null;
    const now = new Date();
    const match = range.match(/^(\d+)([mwy])$/);
    if (!match) {
      const d = new Date(range);
      if (!isNaN(d.getTime())) return d;
      return null;
    }
    const num = parseInt(match[1], 10);
    const unit = match[2];
    switch (unit) {
      case "m":
        return new Date(now.setMonth(now.getMonth() - num));
      case "w":
        return new Date(now.setDate(now.getDate() - num * 7));
      case "y":
        return new Date(now.setFullYear(now.getFullYear() - num));
      default:
        return null;
    }
  };
}

function _wireArrayHelpers(GmailSync) {
  // Normalize IMAP values — imapflow returns Set for labels/flags, not Array.
  // (2026-10-19 AME P1: IMAP sync crashed with "labels.includes is not a function"
  //  because Gmail-extension labels come back as a Set / undefined on non-Gmail servers.)
  GmailSync.prototype._toArray = function (v) {
    if (!v) return [];
    if (Array.isArray(v)) return v;
    if (v instanceof Set) return Array.from(v);
    if (typeof v === "string") return v.split(/[\s,]+/).filter(Boolean);
    return [];
  };
}

function _wireSkipRules(GmailSync, SKIP_LABELS, SKIP_CATEGORIES) {
  GmailSync.prototype._shouldSkip = function (labels, flags) {
    const L = this._toArray(labels);
    const F = this._toArray(flags);
    if (SKIP_LABELS.some((l) => L.includes(l) || F.includes(l))) return true;
    if (SKIP_CATEGORIES.some((l) => L.includes(l))) return true;
    return false;
  };
}

function _wireImapNormalize(GmailSync) {
  GmailSync.prototype._normalizeEmail = function (parsed, imapMsg) {
    const envelope = imapMsg.envelope || {};
    return {
      type: "email",
      source: "gmail-sync",
      messageId: parsed.messageId || envelope.messageId || "",
      subject: parsed.subject || envelope.subject || "(no subject)",
      from: this._formatAddress(parsed.from || envelope.from),
      to: this._formatAddresses(parsed.to || envelope.to),
      cc: this._formatAddresses(parsed.cc),
      date: parsed.date ? parsed.date.toISOString() : envelope.date ? new Date(envelope.date).toISOString() : "",
      dateReadable: parsed.date
        ? parsed.date.toLocaleDateString("en-AU", {
            year: "numeric",
            month: "long",
            day: "numeric",
          })
        : "",
      textBody: parsed.text || "",
      snippet: (parsed.text || "").slice(0, 300).trim(),
      attachments: (parsed.attachments || []).map((a) => ({
        filename: a.filename,
        contentType: a.contentType,
        size: a.size,
      })),
      // [THREAD 2026-12-22 Hugo] RFC 5322 threading headers. simpleParser already
      // decodes both, they were simply never copied into the archive record — so
      // EmailMemory._threadKey() could only guess a thread by subject.
      inReplyTo: parsed.inReplyTo || "",
      references: Array.isArray(parsed.references) ? parsed.references : parsed.references ? [parsed.references] : [],
      flags: this._toArray(imapMsg.flags),
      labels: this._toArray(imapMsg.labels),
      syncedAt: new Date().toISOString(),
      uid: imapMsg.uid,
    };
  };
}

function applyGmailSyncNormalizeMethods(GmailSync, deps = {}) {
  const SKIP_LABELS = deps.SKIP_LABELS || [];
  const SKIP_CATEGORIES = deps.SKIP_CATEGORIES || [];
  _wireIsAutomated(GmailSync); // automation heuristic
  _wireGapiNormalize(GmailSync); // GAPI message -> email JSON
  _wireDateRange(GmailSync); // range string -> Date
  _wireArrayHelpers(GmailSync); // Set/string/Array -> Array
  _wireSkipRules(GmailSync, SKIP_LABELS, SKIP_CATEGORIES); // label/flag skip policy
  _wireImapNormalize(GmailSync); // IMAP parsed -> email JSON
}

module.exports = { applyGmailSyncNormalizeMethods };
