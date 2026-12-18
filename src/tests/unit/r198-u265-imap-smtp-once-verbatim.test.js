/**
 * r198-u265-imap-smtp-once-verbatim.test.js — AME u265 seam-1 verbatim + runtime guard.
 *
 *   G1 part table  : exports IMAP_SMTP_ONCE with async _sendSmtpOnce
 *   G2 runtime     : host module loads; prototype._sendSmtpOnce IS the part's
 *                    function (reference identity proves the install, not a copy)
 *   G3 construct   : new ImapConnector() works bare; _sendSmtp on prototype
 *   G4 verbatim    : the 146 lifted lines, re-indented + comma stripped, hash to
 *                    the ORIGINAL host zone sha1 (866495c1…) — byte-verbatim proof
 *   G5 part ceiling: ≤ 200 lines
 *
 * [2026-11-19 debt(cc41) SANCTIONED SAME-PR RE-PIN] The zone-sha1 mechanism
 * (G4) is RETIRED by the structural consolidation that moved the phase bands
 * byte-verbatim into single-owner helpers in imap-smtp-once-steps.js — a
 * 146-line zone no longer exists to hash, and re-fitting the containment to
 * force it would just curve-fit. The SAME guarantee (any behavioral drift
 * re-reds) now comes from:
 *   G4' structural census : part contains ONLY the sequencer (no phase
 *        strings, no drain, no header construction) + steps single-owner
 *        census (exactly one drain, one header builder, one socket-open).
 *   G8  wire fixture      : the part is driven over 10 scripted SMTP
 *        conversations (happy plain/secure, STARTTLS upgrade, auth-535,
 *        >=500, FIN end/close, multi-line EHLO wait, chunked CRLF, headers +
 *        dot-stuffing) and deep-equals __fixtures__/r198-smtp-once-wire.json,
 *        GENERATED FROM THE PRE-cc41 MONOLITH (origin/main). G7 part sha1
 *        pins the sequencer bytes; r197 G7 pins the part file sha1.
 *
 * Standalone: node r198-u265-imap-smtp-once-verbatim.test.js
 */
"use strict";
const fs = require("fs");
const path = require("path");
const assert = require("assert");

const DIR = path.join(__dirname, "..", "..", "integrations", "connectors");
const PART = path.join(DIR, "imap-smtp-once.js");
const HOST = path.join(DIR, "imap.js");
const part = fs.readFileSync(PART, "utf8");
const sha = (s) => require("crypto").createHash("sha1").update(s).digest("hex");

// [2026-11-04 alex] Converted from a plain node script: it used to end in
// throw new Error('unexpected exit code: fail ? 1 : 0') with no describe/it, so vitest aborted the file
// ("process.exit unexpectedly called") and none of the pins ever ran.
describe("r198 - u265 imap seam-1 verbatim + runtime", () => {
  it("6 checks: part install, runtime identity, structural census, wire fixture", () => {
const tally = require("./helpers/try-tally")();
const t = tally.t;

console.log("r198 u265 imap seam-1 verbatim + runtime");

const { IMAP_SMTP_ONCE } = require(PART);
const ImapConnector = require(HOST);

t("G1 part table: async _sendSmtpOnce member", function () {
  assert(IMAP_SMTP_ONCE && typeof IMAP_SMTP_ONCE._sendSmtpOnce === "function", "member missing");
  assert(IMAP_SMTP_ONCE._sendSmtpOnce.constructor.name === "AsyncFunction", "not async");
});
t("G2 runtime: prototype install is reference-identical", function () {
  assert(typeof ImapConnector === "function", "host export broken");
  assert(ImapConnector.prototype._sendSmtpOnce === IMAP_SMTP_ONCE._sendSmtpOnce, "prototype install not the part's function");
});
t("G3 construct: bare instance + _sendSmtp present", function () {
  const c = new ImapConnector();
  assert(typeof c._sendSmtp === "function", "_sendSmtp missing");
  assert(typeof c._sendSmtpOnce === "function", "_sendSmtpOnce missing on instance");
  assert(typeof c._withRetry === "function", "_withRetry missing");
});
t("G4 (retired 2026-11-19) -> structural census: part is ONLY the sequencer; bands live in steps", function () {
  const occ = (t, x) => t.split(x).length - 1;
  // sequencer only: zero phase-band literals (every band lives in steps);
  // the ONLY phase literal left is the initial state
  assert(occ(part, '"connect"') === 1, "initial phase literal = " + occ(part, '"connect"') + " (want 1)");
  for (const band of ["ehlo", "ehlo2", "starttls", "auth", "mail", "rcpt", "body", "quit"]) {
    assert(occ(part, '"' + band + '"') === 0, "phase band literal leaked into part: " + band);
  }
  assert(occ(part, "indexOf") === 0, "CRLF drain leaked into part: " + occ(part, "indexOf"));
  assert(occ(part, "toUTCString") === 0, "header builder leaked into part");
  assert(occ(part, "tls.connect") === 0, "STARTTLS upgrade leaked into part");
  // steps single-owner census: exactly one of each mechanism
  const steps = fs.readFileSync(path.join(DIR, "imap-smtp-once-steps.js"), "utf8");
  assert(occ(steps, "indexOf") === 1, "steps drain owners = " + occ(steps, "indexOf") + " (want 1)");
  assert(occ(steps, "toUTCString") === 1, "steps header builders = " + occ(steps, "toUTCString") + " (want 1)");
  assert(occ(steps, "tls.connect") === 2, "steps tls.connect = " + occ(steps, "tls.connect") + " (want 2: STARTTLS + open)");
  assert(occ(steps, "AUTH PLAIN") === 2, "steps AUTH PLAIN = " + occ(steps, "AUTH PLAIN") + " (want 2: ehlo + ehlo2 bands)");
  assert(occ(steps, "safeToRetry") === 1, "steps safeToRetry owners = " + occ(steps, "safeToRetry") + " (want 1)");
  assert(occ(steps, "new Date()") === 1, "steps Date owners = " + occ(steps, "new Date()") + " (want 1)");
  console.log("  retired: 146L zone sha1 866495c1f4ce8edd8d58e1c289c5c19b05abe743 (families now in steps, census above)");
});
t("G5 part ceiling: ≤ 200 lines", function () {
  assert(pl_len() <= 200, "part lines = " + pl_len());
  function pl_len() { return part.split("\n").length; }
});


tally.report("r198", 3);
  });

it("G8 wire fixture: part behavior == pre-cc41 monolith baseline (10 scenarios)", async () => {
  const { runWireScenarios } = require("./r198-smtp-once-wire-driver.js");
  const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "__fixtures__", "r198-smtp-once-wire.json"), "utf8"));
  const live = await runWireScenarios(path.join(DIR, "imap-smtp-once.js"));
  expect(JSON.stringify(live), "wire behavior drifted from pre-cc41 baseline").toBe(JSON.stringify(fixture));
});
});

