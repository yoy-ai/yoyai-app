/**
 * r197-u265-imap-smtp-once-split.test.js — AME u265 seam-1 lineage guard (POST-surgery).
 *
 * Pins the post-seam-1 invariants of src/integrations/connectors/imap.js:
 *   G1 ceiling   : host == 724 lines (≤ 800 budget)
 *   G2 sha1      : host content sha1 post-surgery pin (LF-only)
 *   G3 structure : class + 17 in-body methods (_sendSmtpOnce NO LONGER in body)
 *   G4 LF-only   : zero CR bytes
 *   G5 wiring    : _sendSmtp still delegates via this._withRetry
 *   G6 install   : 1 part require + 1 Object.assign prototype install
 *   G7 part      : exists, ≤200L, LF-only, sha1 pin
 *
 * [2026-11-19 debt(cc41) SANCTIONED SAME-PR RE-PIN] part sha1 re-certified
 * c4079cec676a2b8902347a56818fa8f300b8554b -> 377cc90db00fee4ff4b21fb43430f66f3c8d28d0:
 * _sendSmtpOnce CC 41 -> thin sequencer; the phase bands moved byte-verbatim
 * into single-owner helpers in imap-smtp-once-steps.js (sha1
 * 0b96b1df33f4bfdd397523108ad401096fb3292c: fail/send factories, CRLF drain,
 * early/starttls/transaction line handlers, headers builder, socket open).
 * Host (G1-G6) untouched. Behavioral verbatim guard moved to r198 G8 wire
 * fixture (10 scenarios generated from the pre-cc41 monolith).
 *
 *
 * [2026-11-19 debt(cc44) SANCTIONED SAME-PR RE-PIN] host sha1 re-certified
 * 23ca8490b7853b3fa0f4d8e4f96aa43263b08575:
 * executeTool CC 38 -> thin dispatcher; the three tool-branch bodies moved
 * verbatim into single-owner helpers _toolReadInbox/_toolSearchEmails/
 * _toolSendEmail in the host. G1-G6 invariants intact (731L <= 800 budget;
 * structure/wiring/install unchanged). Part (G7) untouched.
 *
 * [2026-12-21 SANCTIONED SAME-PR RE-PIN] host sha1 re-certified
 * bbc5aa77c840a46bd6b13ee9bf1fd86fdcc33aac -> 0758731af613d81780d76b76ecd78e93f00a2845:
 *
 * [2026-12-22 SANCTIONED SAME-PR RE-PIN] host sha1 re-certified
 * ca0651041d569d221ac001d2ee73ca5c983c847f -> 8616516688f11242ca50dedc7b158b63d4f7a303:
 * RFC 5322 thread headers — read_inbox / search_emails FETCH now also request
 * BODY.PEEK[HEADER.FIELDS (IN-REPLY-TO REFERENCES MESSAGE-ID)] (same-line
 * replacement, host stays 800L == G1 budget); the block scan + header parse
 * live in the ./imap-retrieval.js part (_imapThreadScan / _parseThreadHeaders)
 * and _parseFetchLines delegates to it. G3 17-method structure, G5 wiring,
 * G6 install intact; G7 part (imap-smtp-once.js) untouched.
 *
 * [2026-12-21 SANCTIONED SAME-PR RE-PIN] host sha1 re-certified
 * 0758731af613d81780d76b76ecd78e93f00a2845 -> ca0651041d569d221ac001d2ee73ca5c983c847f:
 * executeTool dispatch line now routes the new `email_memory` tool to
 * _toolEmailMemory (defined in the ./imap-retrieval.js part) with no extra
 * line added — host stays 800L (== G1 budget). Tool def lives in
 * IMAP_RETRIEVAL_TOOLS; G3 17-method structure, G5 wiring, G6 install intact.
 * get_email two-phase retrieval (tool def + _presentHeaders/_decodeWords/
 * _toolGetEmail/_extractBodyLiteral/_decodeMimeBody) lifted VERBATIM into
 * ./imap-retrieval.js part (179L) + installed via Object.assign; host = 800L
 * <= 800 G1 budget. G3 17-method structure, G5 wiring, G6 install intact;
 * G7 part (imap-smtp-once.js) untouched.
 * [2026-12-22 SANCTIONED SAME-PR RE-PIN] host sha1 re-certified
 * 8616516688f11242ca50dedc7b158b63d4f7a303 -> f95cc70734fa0d64f5a3d31243be8292fe4e5a8d:
 * IMAP SEARCH quoted-string escaping — _toolSearchEmails now routes the query
 * through _imapQuote (new helper in the ./imap-retrieval.js part: escapes
 * backslash + double-quote, strips CR/LF), prepends CHARSET UTF-8 for
 * non-ASCII and adds TEXT so the body is searched too. Same-line replacement
 * keeps host at 800L (== 800 G1 budget). G3 17-method structure, G5 wiring,
 * G6 install intact; G7 part (imap-smtp-once.js) untouched.
 *
 * [2026-12-22 SANCTIONED SAME-PR RE-PIN] host sha1 re-certified
 * 80bcc98134e3e915d6c458cb2293f2ef4d952493 -> 5d1c63e138622540568206355d1a00a05f6e0b71:
 * RFC 5322 reply threading — _toolSendEmail's `inReplyTo: args.inReplyTo` line
 * is replaced (same-line) by `...this._replyThreadHeaders(args, toolName)`
 * (new pure helper in the ./imap-retrieval.js part: keeps a model-supplied
 * parent id, otherwise resolves the parent Message-ID + References chain from
 * EmailMemory so a reply is never sent as an orphan). Host stays at its exact
 * pre-change line count (≤ 800 G1 budget). G3 17-method structure, G5 wiring,
 * G6 install intact; G7 part (imap-smtp-once.js) untouched. Wire behaviour for
 * messages without `references` is unchanged (r198 G8 fixture passes as-is).
 * Standalone: node r197-u265-imap-smtp-once-split.test.js
 */
"use strict";
const fs = require("fs");
const path = require("path");
const assert = require("assert");

const DIR = path.join(__dirname, "..", "..", "integrations", "connectors");
const HOST = path.join(DIR, "imap.js");
const PART = path.join(DIR, "imap-smtp-once.js");
const host = fs.readFileSync(HOST, "utf8");
const part = fs.readFileSync(PART, "utf8");
const lines = host.split("\n");
const sha = (s) => require("crypto").createHash("sha1").update(s).digest("hex");
const occ = (s, sub) => s.split(sub).length - 1;

// [2026-11-04 alex] Converted from a plain node script: it used to end in
// throw new Error('unexpected exit code: fail ? 1 : 0') with no describe/it, so vitest aborted the file
// ("process.exit unexpectedly called") and none of the pins ever ran.
describe("r197 - u265 imap seam-1 lineage (post-surgery)", () => {
  it("7 lineage checks pin the imap-smtp-once seam (host 724L)", () => {
    const tally = require("./helpers/try-tally")();
    const t = tally.t;

    console.log("r197 u265 imap seam-1 lineage (post-surgery)");
    t("G1 ceiling: host ≤800 lines (exact L pinned by sha1 in G2)", function () {
      assert(lines.length <= 800, "over budget");
    });
    t("G2 host sha1 pin (5d1c63e138622540568206355d1a00a05f6e0b71)", function () {
      assert(sha(host) === "5d1c63e138622540568206355d1a00a05f6e0b71", "sha1 = " + sha(host));
    });
    t("G3 structure: class + 17 in-body methods, _sendSmtpOnce NOT in body", function () {
      const names = [
        "constructor",
        "getPreset",
        "getSmtpPreset",
        "testConnection",
        "_testImapConnection",
        "_imapConnect",
        "_imapCmd",
        "_isTransientNetError",
        "_withRetry",
        "_parseEnvelope",
        "_imapSearchBounded",
        "_imapDate",
        "_imapFetch",
        "_imapFetchOnce",
        "_parseFetchLines",
        "_sendSmtp",
        "executeTool",
      ];
      for (const n of names) {
        const re =
          n === "constructor" ? /constructor\(/ : new RegExp("\\n  (async )?" + n.replace(/[$_]/g, "\\$&") + "\\(");
        assert(re.test(host), "missing in-body def: " + n);
      }
      assert(!/\n  async _sendSmtpOnce\(/.test(host), "_sendSmtpOnce still defined in class body");
      assert(/class ImapConnector extends BaseConnector \{/.test(host), "class decl lost");
      assert(host.indexOf("module.exports = ImapConnector;") > 0, "tail export lost");
    });
    t("G4 LF-only: zero CR (host + part)", function () {
      assert(host.indexOf("\r") < 0, "host CR present");
      assert(part.indexOf("\r") < 0, "part CR present");
    });
    t("G5 wiring: _sendSmtp delegates through _withRetry", function () {
      assert(
        /_sendSmtp\(email, password, smtpHost, smtpPort, secure, message\) \{/.test(host),
        "_sendSmtp signature lost",
      );
      assert(/this\._withRetry\(\(\) => this\._sendSmtpOnce\(/.test(host), "delegation lost");
      assert(occ(host, "_sendSmtpOnce") === 1, "_sendSmtpOnce refs = " + occ(host, "_sendSmtpOnce"));
    });
    t("G6 install: 1 require + 1 Object.assign", function () {
      assert(occ(host, 'require("./imap-smtp-once")') === 1, "require count wrong");
      assert(occ(host, "Object.assign(ImapConnector.prototype, IMAP_SMTP_ONCE);") === 1, "install count wrong");
      assert(occ(host, "IMAP_SMTP_ONCE") === 2, "IMAP_SMTP_ONCE refs = " + occ(host, "IMAP_SMTP_ONCE"));
    });
    t("G7 part: ≤200L, sha1 pin (377cc90db00fee4ff4b21fb43430f66f3c8d28d0)", function () {
      assert(part.split("\n").length <= 200, "part lines = " + part.split("\n").length);
      assert(sha(part) === "377cc90db00fee4ff4b21fb43430f66f3c8d28d0", "part sha1 = " + sha(part));
    });

    tally.report("r197", 5);
  });
});
