"use strict";
/**
 * w-imap-client-error-listener-1225 — [2026-12-25 ROOT FIX]
 * Brian crashed 06:36 with "uncaughtException: Error: Socket timeout"
 * (stack: TLSSocket → Socket._onTimeout). `Error: Socket timeout` is imapflow's
 * socket timeout; the ImapFlow client EventEmitter had NO 'error' listener, so
 * the async socket error became an uncaughtException and killed the process
 * (auto-restart blocked → Brian DOWN) — right after a GmailSync tick.
 *
 * Every ImapFlow client is now built via _makeImapClient(), which attaches an
 * 'error' listener (noteSwallowed). The sync try/catch only sees awaited
 * rejections — never an async socket error event.
 */
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..", "..", "..");
const src = fs.readFileSync(path.join(ROOT, "src/email/gmail-sync.js"), "utf8");

describe("gmail-sync ImapFlow clients always carry an error listener", () => {
  it("a single constructor helper attaches client.on('error')", () => {
    expect(src).toMatch(/function _makeImapClient\(opts\)\s*\{/);
    const i = src.indexOf("function _makeImapClient");
    const block = src.slice(i, i + 500);
    expect(block).toMatch(/client\.on\("error"/);
    expect(block).toMatch(/noteSwallowed\(/);
  });

  it("no bare `new ImapFlow(` remains outside the helper", () => {
    const occurrences = src.split("new ImapFlow(").length - 1;
    expect(occurrences).toBe(1); // only inside _makeImapClient
  });

  it("both client creation sites go through the helper", () => {
    const calls = src.split("_makeImapClient(").length - 1;
    expect(calls).toBe(3); // 1 definition + testConnection + _beginImapRun
  });
});
