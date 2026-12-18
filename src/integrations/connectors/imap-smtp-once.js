/**
 * AME u265 seam-1 - SMTP send-once method, lifted BYTE-VERBATIM from
 * src/integrations/connectors/imap.js (zone L619-764, 146L).
 *
 * Member  : _sendSmtpOnce - single SMTP transaction over a raw socket
 *           (opportunistic TLS upgrade, [P2c] phase-tagged failures so the
 *           retry wrapper can refuse to re-send once the body hit the wire).
 * Pattern : object-literal method table, installed onto ImapConnector.prototype
 *           via Object.assign in the host. Zero call-site change.
 * Delta   : exactly 1 trailing comma added on the method-closing line and a
 *           2-space dedent (object-literal syntax). No other byte differs
 *           from the host zone.
 * Zone sha1: 866495c1f4ce8edd8d58e1c289c5c19b05abe743
 *
 * ── debt(complexity) beat 2026-11-19: CC 41 -> sequencer ──────────────────
 * sonarjs flagged _sendSmtpOnce at CC 41 (limit 30): the phase state machine
 * plus its inline TLS-upgrade copy duplicated the buffered-line drain twice.
 * The function is now a thin sequencer; every band lives in exactly ONE owner
 * inside ./imap-smtp-once-steps.js (byte-verbatim bodies, closure->mach
 * parameter substitution only, ledger in that file's header):
 *   _smtpFailFactory         phase-tagged [P2c] failure (was: fail closure)
 *   _smtpSendFactory         raw command writer (was: send closure)
 *   _smtpBufferDrain         CRLF line drain - ONE owner (was: 2 copies)
 *   _smtpHandleEarlyLine     connect/ehlo/ehlo2 bands
 *   _smtpHandleStarttlsLine  STARTTLS upgrade band (was: else-if arm)
 *   _smtpHandleTransactionLine auth->quit bands + >=500 fallback
 *   _smtpBuildHeaders        DATA-phase headers (was: inline const block)
 *   _smtpOpenSocket          secure ? TLS : plain open
 * The mutable locals (buf/phase/sock/timeout/msgId) stay owned by THIS
 * Promise closure; steps touch them only via the `mach` accessors.
 * Sanctioned same-PR re-pins: r197 G7 part sha1 + r198 G4/G8 zone sha1
 * (structural consolidation; band boundaries asserted below).
 */
"use strict";

const IMAP_SMTP_ONCE = {
async _sendSmtpOnce(email, password, smtpHost, smtpPort, secure, message) {
  return new Promise((resolve, reject) => {
    let buf = "";
    let phase = "connect";
    let msgId = "";
    let sock;
    let timeout;
    // [P2c] Tag every failure with its phase so the retry wrapper can refuse
    // to re-send once the body may already be on the wire.
    const mach = {
      email, password, smtpHost, smtpPort, secure, message,
      resolve, reject,
      onConnect: () => {
        /* greeting handled by data event */
      },
      handleLine: null,
      send: null,
      fail: null,
      getPhase: () => phase,
      setPhase: (v) => { phase = v; },
      getBuf: () => buf,
      setBuf: (v) => { buf = v; },
      getSock: () => sock,
      getMsgId: () => msgId,
      setMsgId: (v) => { msgId = v; },
      clearTimeout: () => clearTimeout(timeout),
    };
    const {
      _smtpBufferDrain,
      _smtpFailFactory,
      _smtpHandleEarlyLine,
      _smtpHandleStarttlsLine,
      _smtpHandleTransactionLine,
      _smtpOpenSocket,
      _smtpSendFactory,
    } = require("./imap-smtp-once-steps");
    mach.send = _smtpSendFactory(mach);
    mach.fail = _smtpFailFactory(mach);
    timeout = setTimeout(() => mach.fail("SMTP connection timeout"), 20000);

    mach.handleLine = (line) => {
      const code = parseInt(line.slice(0, 3), 10);
      if (_smtpHandleEarlyLine(mach, line, code)) return;
      if (_smtpHandleStarttlsLine(mach, line, code)) return;
      _smtpHandleTransactionLine(mach, line, code);
    };

    sock = _smtpOpenSocket(mach);

    sock.on("data", (d) => {
      buf = _smtpBufferDrain(buf, d, mach.handleLine);
    });
    sock.on("error", (e) => mach.fail("", e));
    // [P2c] A clean peer close (FIN) never fires 'error'. Without these the
    // promise never settles and a send appears to hang. Placed after resolve
    // they are no-ops: a settled promise ignores later rejects.
    sock.on("end", () => mach.fail("SMTP connection ended before completion"));
    sock.on("close", () => mach.fail("SMTP connection closed before completion"));
  });
},
};

module.exports = { IMAP_SMTP_ONCE };
