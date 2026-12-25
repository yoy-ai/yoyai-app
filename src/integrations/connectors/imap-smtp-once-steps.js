/**
 * imap-smtp-once-steps.js — single-owner step helpers for
 * IMAP_SMTP_ONCE._sendSmtpOnce (debt cc41 beat, 2026-11-19).
 *
 * Provenance: every function below is lifted BYTE-VERBATIM from the
 * _sendSmtpOnce zone of src/integrations/connectors/imap-smtp-once.js — which
 * was itself lifted byte-verbatim from imap.js (u265 seam-1, original zone
 * sha1 866495c1f4ce8edd8d58e1c289c5c19b05abe743) — modulo (a) a mechanical
 * 2-space dedent to top level and (b) closure-identifier -> mach-parameter
 * substitutions, listed per function. NO logic changed, NO branch reordered.
 *
 * State contract: the mutable locals of _sendSmtpOnce (buf, phase, sock,
 * timeout, msgId) remain owned by its Promise closure; steps touch them ONLY
 * through the `mach` accessors passed in. Single owner = the closure.
 *
 * Substitution ledger (mechanical, no semantic edits):
 *   phase     -> mach.getPhase() / mach.setPhase(v)
 *   buf       -> mach.getBuf() / mach.setBuf(v)  (via _smtpBufferDrain return)
 *   sock      -> mach.getSock()
 *   msgId     -> mach.getMsgId() / mach.setMsgId(v) (const inside _smtpBuildHeaders)
 *   timeout   -> mach.clearTimeout()
 *   reject/send/fail -> mach.reject(e) / mach.send(...) / mach.fail(...)
 *   handleLine -> mach.handleLine (dispatcher wired in the part)
 *   d (chunk)  -> chunk param of _smtpBufferDrain
 */
"use strict";

const tls = require("tls");
const net = require("net");

// zone L26-35 verbatim: phase-tagged failure (P2c) factory.
const _smtpFailFactory = (mach) => {
  const fail = (msg, cause) => {
    const e = cause instanceof Error ? cause : new Error(msg);
    e.phase = mach.getPhase();
    e.safeToRetry = !["body", "quit"].includes(mach.getPhase());
    mach.clearTimeout();
    try {
      if (mach.getSock()) mach.getSock().destroy();
    } catch (_) {
      if (global.YOY_DEBUG) console.warn("[IMAP] socket destroy during fail skipped: " + (_ && _.message));
    }
    mach.reject(e);
  };
  return fail;
};

// zone L37-40 verbatim: raw command writer factory.
const _smtpSendFactory = (mach) => {
  const send = (cmd) => {
    mach.getSock().write(cmd + "\r\n");
  };
  return send;
};

// zone L54-59 + L95-100 verbatim (single owner — the duplicated TLS copy is
// retired by this extraction): buffered CRLF line drain. Returns the
// remaining buffer so the caller's closure stays the single state owner.
const _smtpBufferDrain = (buf, chunk, onLine) => {
  buf += chunk.toString();
  let idx;
  // biome-ignore lint/suspicious/noAssignInExpressions: classic buffered-stream read pattern
  while ((idx = buf.indexOf("\r\n")) !== -1) {
    onLine(buf.slice(0, idx));
    buf = buf.slice(idx + 2);
  }
  return buf;
};

// zone L74-93 verbatim: STARTTLS upgrade band (fires only on starttls+220).
const _smtpHandleStarttlsLine = (mach, line, code) => {
  if (mach.getPhase() === "starttls" && code === 220) {
    // Upgrade to TLS
    const tlsSock = tls.connect(
      { socket: mach.getSock(), servername: mach.smtpHost, rejectUnauthorized: false },
      () => {
        mach.setPhase("ehlo2");
        tlsSock.write("EHLO yoy.ai\r\n");
        // Replace sock reference — redirect writes to the TLS socket
        Object.defineProperty(mach.getSock(), "write", {
          value: (d) => tlsSock.write(d),
          configurable: true,
        });
        tlsSock.on("data", (d) => {
          mach.setBuf(_smtpBufferDrain(mach.getBuf(), d, mach.handleLine));
        });
      },
    );
    tlsSock.on("error", (e) => mach.fail("", e));
    return true;
  }
  return false;
};

// zone L71-73 + L94-100 verbatim: greeting/capability bands (connect, ehlo,
// ehlo2), original if/else-if order. Returns true when one of these bands
// handled the line (same dispatch cut-off as the original else-if chain).
const _smtpHandleEarlyLine = (mach, line, code) => {
  if (mach.getPhase() === "connect" && code === 220) {
    mach.setPhase("ehlo");
    mach.send(`EHLO yoy.ai`);
    return true;
  }
  if (mach.getPhase() === "ehlo" && code === 250) {
    if (!line.includes("250 ") && !line.includes("250-")) return true; // multi-line, wait for last
    if (line.startsWith("250-SIZE") || line.startsWith("250-STARTTLS") || line.startsWith("250-")) return true;
    if (line.startsWith("250 ")) {
      if (!mach.secure && mach.smtpPort === 587) {
        mach.setPhase("starttls");
        mach.send("STARTTLS");
      } else {
        mach.setPhase("auth");
        const authUser = Buffer.from("\x00" + mach.email + "\x00" + mach.password).toString("base64");
        mach.send("AUTH PLAIN " + authUser);
      }
    }
    return true;
  }
  if (mach.getPhase() === "ehlo2" && code === 250) {
    if (!line.startsWith("250 ")) return true;
    mach.setPhase("auth");
    const plain = Buffer.from("\x00" + mach.email + "\x00" + mach.password).toString("base64");
    mach.send("AUTH PLAIN " + plain);
    return true;
  }
  return false;
};

// zone L101-131 verbatim: transaction bands (auth -> quit) + the >=500
// fallback, original if/else-if order, in ONE owner.
const _smtpHandleTransactionLine = (mach, line, code) => {
  if (mach.getPhase() === "auth" && code === 235) {
    mach.setPhase("mail");
    mach.send(`MAIL FROM:<${mach.email}>`);
  } else if (mach.getPhase() === "auth" && (code === 535 || code === 534)) {
    mach.fail("SMTP authentication failed. Check email/password. For Gmail/Yahoo/iCloud, use an App Password.");
  } else if (mach.getPhase() === "mail" && code === 250) {
    mach.setPhase("rcpt");
    mach.send(`RCPT TO:<${mach.message.to}>`);
  } else if (mach.getPhase() === "rcpt" && code === 250) {
    mach.setPhase("data");
    mach.send("DATA");
  } else if (mach.getPhase() === "data" && code === 354) {
    mach.setPhase("body");
    const built = _smtpBuildHeaders(mach.email, mach.message);
    mach.setMsgId(built.msgId);
    mach.send(built.headers + "\r\n" + mach.message.body.replace(/^\./gm, "..") + "\r\n.");
  } else if (mach.getPhase() === "body" && code === 250) {
    mach.setPhase("quit");
    mach.send("QUIT");
  } else if (mach.getPhase() === "quit" && code === 221) {
    mach.clearTimeout();
    mach.getSock().destroy();
    mach.resolve({ success: true, messageId: mach.getMsgId() });
  } else if (code >= 500) {
    mach.fail(`SMTP error ${code}: ${line.slice(4)}`);
  }
};

// zone L109-127 verbatim: DATA-phase message headers (date, msgId, headers).
const _smtpBuildHeaders = (email, message) => {
  const date = new Date().toUTCString();
  const msgId = `<${Date.now()}.${Math.random().toString(36).slice(2)}@yoy.ai>`;
  const headers = [
    `From: ${email}`,
    `To: ${message.to}`,
    message.cc ? `Cc: ${message.cc}` : null,
    `Subject: ${message.subject}`,
    `Date: ${date}`,
    `Message-ID: ${msgId}`,
    message.inReplyTo ? `In-Reply-To: ${message.inReplyTo}` : null,
    // [THREAD 2026-12-22 Hugo] RFC 5322 3.6.4 — References carries the WHOLE
    // chain (parent's References + its Message-ID), so Gmail/Outlook pin the
    // reply inside the original conversation. In-Reply-To alone names only
    // the direct parent; some clients drop a reply whose References is absent.
    Array.isArray(message.references) && message.references.length
      ? `References: ${message.references.join(" ")}`
      : null,
    `MIME-Version: 1.0`,
    `Content-Type: text/plain; charset=UTF-8`,
    `Content-Transfer-Encoding: 7bit`,
    ``,
  ]
    .filter((h) => h !== null)
    .join("\r\n");
  return { headers, msgId };
};

// zone L133-151 verbatim: socket open (secure ? TLS : plain).
const _smtpOpenSocket = (mach) => {
  // [FIX 2026-12-21] IPv4-first dial — same reason as imap.js _dialTls: on networks that
  // advertise IPv6 but cannot route it, the default dial hung and SMTP send failed.
  if (mach.secure) {
    return tls.connect(
      {
        host: mach.smtpHost,
        port: mach.smtpPort,
        servername: mach.smtpHost,
        rejectUnauthorized: false,
        family: 4,
      },
      mach.onConnect,
    );
  }
  return net.connect({ host: mach.smtpHost, port: mach.smtpPort, family: 4 }, mach.onConnect);
};

module.exports = {
  _smtpBufferDrain,
  _smtpBuildHeaders,
  _smtpFailFactory,
  _smtpHandleEarlyLine,
  _smtpHandleStarttlsLine,
  _smtpHandleTransactionLine,
  _smtpOpenSocket,
  _smtpSendFactory,
};
