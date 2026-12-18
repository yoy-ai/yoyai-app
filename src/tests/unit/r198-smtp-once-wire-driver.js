/**
 * r198-smtp-once-wire-driver.js — scripted-socket wire driver for
 * IMAP_SMTP_ONCE._sendSmtpOnce.
 *
 * Drives the part against fake SMTP sockets (tls/net.connect monkeypatched
 * BEFORE the part is required; connect callbacks scheduled via setImmediate
 * to mirror real async socket semantics) and returns one normalized outcome
 * per scenario. Used by r198 G8 to deep-equal the CURRENT part against
 * __fixtures__/r198-smtp-once-wire.json — the fixture was generated from the
 * PRE-cc41 part (origin/main _sendSmtpOnce monolith, CC 41) and is the
 * behavioral-verbatim baseline for the single-owner refactor.
 *
 * The real tls/net.connect are RESTORED in finally so the driver never leaks
 * fakes into other tests in the same vitest worker.
 *
 * CLI: node r198-smtp-once-wire-driver.js <part.js> <out.json>
 */
"use strict";
const path = require("path");
const fs = require("fs");
const { EventEmitter } = require("events");

const tick = () => new Promise((r) => setImmediate(() => setImmediate(r)));

async function runWireScenarios(partPath) {
  class FakeSock extends EventEmitter {
    constructor(label, sockets) {
      super();
      this.label = label;
      this.writes = [];
      this.destroyed = false;
      sockets.push(this);
    }
    write(d) { this.writes.push(String(d)); return true; }
    destroy() { this.destroyed = true; }
  }

  const sockets = [];
  const tls = require("tls");
  const net = require("net");
  const tlsOrig = tls.connect;
  const netOrig = net.connect;
  tls.connect = (opts, cb) => { const s = new FakeSock("tls", sockets); if (cb) setImmediate(cb); return s; };
  net.connect = (opts, cb) => { const s = new FakeSock("net", sockets); if (cb) setImmediate(cb); return s; };

  try {
    const { IMAP_SMTP_ONCE } = require(path.resolve(partPath));
    const send = IMAP_SMTP_ONCE._sendSmtpOnce;

    const CREDS = ["user@example.com", "app-pw", "smtp.example.com"];
    const norm = (s) => String(s)
      .replace(/Message-ID: <[^>]*>/g, "Message-ID: <MSGID>")
      .replace(/<\d+\.[a-z0-9]+@yoy\.ai>/g, "<MSGID>")
      .replace(/Date: [^\r\n]+/g, "Date: <DATE>");

    const dump = (r, rej) => ({
      resolved: r ? { success: r.success, messageId: norm(r.messageId) } : null,
      rejected: rej ? { message: norm(rej.message), phase: rej.phase, safeToRetry: rej.safeToRetry } : null,
      writes: sockets.map((s) => ({ label: s.label, writes: s.writes.map(norm), destroyed: s.destroyed })),
    });

    const results = {};

    async function scenario(name, args, drive) {
      sockets.length = 0;
      let res = null, rej = null;
      const p = send.call(null, ...CREDS, ...args);
      p.then((v) => { res = v; }, (e) => { rej = e; });
      await tick();
      await drive();
      await tick();
      results[name] = dump(res, rej);
    }

    await scenario("S1_happy_plain_port465", [465, false, { to: "dest@example.com", subject: "Hi", body: "line one\r\n.dot\r\n" }], async () => {
      sockets[0].emit("data", Buffer.from("220 smtp.example.com ESMTP\r\n250-smtp.example.com\r\n250-PIPELINING\r\n250 OK\r\n235 2.7.0 accepted\r\n250 2.1.0 OK\r\n250 2.1.5 OK\r\n354 go ahead\r\n250 2.0.0 queued\r\n221 2.0.0 bye\r\n"));
    });
    await scenario("S2_happy_secure", [465, true, { to: "dest@example.com", subject: "Hi", body: "hello" }], async () => {
      sockets[0].emit("data", Buffer.from("220 ready\r\n250-x\r\n250 OK\r\n235\r\n250\r\n250\r\n354\r\n250\r\n221\r\n"));
    });
    await scenario("S3_starttls_upgrade", [587, false, { to: "dest@example.com", subject: "S", body: "b" }], async () => {
      const s = sockets[0];
      s.emit("data", Buffer.from("220 ready\r\n"));
      await tick();
      s.emit("data", Buffer.from("250-STARTTLS\r\n250 OK\r\n"));
      await tick();
      s.emit("data", Buffer.from("220 2.0.0 ready to start TLS\r\n"));
      await tick();
      sockets[1].emit("data", Buffer.from("250-x\r\n250 OK\r\n235\r\n250\r\n250\r\n354\r\n250\r\n221\r\n"));
    });
    await scenario("S4_auth_535", [465, false, { to: "d@e.com", subject: "x", body: "y" }], async () => {
      const s = sockets[0];
      s.emit("data", Buffer.from("220 hi\r\n250-a\r\n250 b\r\n"));
      s.emit("data", Buffer.from("535 5.7.8 bad credentials\r\n"));
    });
    await scenario("S5_proto_500_connect", [465, false, { to: "d@e.com", subject: "x", body: "y" }], async () => {
      sockets[0].emit("data", Buffer.from("500 go away\r\n"));
    });
    await scenario("S6_end_before_completion", [465, false, { to: "d@e.com", subject: "x", body: "y" }], async () => {
      sockets[0].emit("end");
    });
    await scenario("S7_close_before_completion", [465, false, { to: "d@e.com", subject: "x", body: "y" }], async () => {
      sockets[0].emit("close");
    });
    await scenario("S8_multiline_ehlo_wait", [465, false, { to: "d@e.com", subject: "x", body: "y" }], async () => {
      const s = sockets[0];
      s.emit("data", Buffer.from("220 hi\r\n"));
      await tick();
      s.emit("data", Buffer.from("250-SIZE 35648000\r\n"));
      s.emit("data", Buffer.from("250-8BITMIME\r\n"));
      const afterTwo = s.writes.length; // must still be 1 (just EHLO)
      s.emit("data", Buffer.from("250 SMTPUTF8\r\n"));
      const afterThree = s.writes.length; // AUTH PLAIN now sent
      results._probe = { afterTwo, afterThree };
      s.emit("data", Buffer.from("235 ok\r\n250\r\n250\r\n354\r\n250\r\n221\r\n"));
    });
    await scenario("S9_chunked_lines", [465, false, { to: "d@e.com", subject: "x", body: "y" }], async () => {
      const s = sockets[0];
      s.emit("data", Buffer.from("220 sm"));
      s.emit("data", Buffer.from("tp.example\r"));
      s.emit("data", Buffer.from("\n250-a\r\n250 b\r\n235\r\n250\r\n250\r\n354\r\n250\r\n221\r\n"));
    });
    await scenario("S10_headers_and_dotstuffing", [465, false, { to: "d@e.com", cc: "cc@e.com", inReplyTo: "<prev@x>", subject: "x", body: ".hidden\r\n" }], async () => {
      sockets[0].emit("data", Buffer.from("220 hi\r\n250-a\r\n250 b\r\n235\r\n250\r\n250\r\n354\r\n250\r\n221\r\n"));
    });
    return results;
  } finally {
    tls.connect = tlsOrig;
    net.connect = netOrig;
  }
}

if (require.main === module) {
  runWireScenarios(process.argv[2]).then((results) => {
    fs.writeFileSync(process.argv[3], JSON.stringify(results, null, 1));
    console.log("scenarios written:", Object.keys(results).length, "->", process.argv[3]);
  }).catch((e) => { console.error("DRIVER FAIL:", e); process.exitCode = 1; });
}

module.exports = { runWireScenarios };
