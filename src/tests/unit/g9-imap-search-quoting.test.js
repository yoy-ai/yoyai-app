/**
 * g9-imap-search-quoting.test.js — IMAP SEARCH quoted-string safety.
 *
 * Before: `_toolSearchEmails` did `args.query.replace(/"/g, "")` and then
 * interpolated the raw text into `SEARCH OR SUBJECT "${q}" FROM "${q}"`.
 *   - a backslash broke the quoted-string (RFC 3501 §4.3 escaping)
 *   - CR/LF could inject an extra IMAP command
 *   - non-ASCII queries were sent without CHARSET UTF-8
 *   - only SUBJECT + FROM were searched (body never matched)
 *
 * After: `_imapQuote()` (imap-retrieval.js part) escapes backslash + quote and
 * collapses CR/LF, the command adds `CHARSET UTF-8` for non-ASCII and searches
 * TEXT (body) as well.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const { IMAP_RETRIEVAL } = require("../../integrations/connectors/imap-retrieval");

describe("G9 — IMAP SEARCH quoted-string escaping", () => {
  test("_imapQuote escapes double-quotes and backslashes", () => {
    expect(IMAP_RETRIEVAL._imapQuote('say "hi"')).toBe('say \\"hi\\"');
    expect(IMAP_RETRIEVAL._imapQuote("a\\b")).toBe("a\\\\b");
  });

  test("_imapQuote strips CR/LF so a query cannot inject a second IMAP command", () => {
    const out = IMAP_RETRIEVAL._imapQuote("foo\r\nA1 DELETE INBOX");
    expect(out).not.toMatch(/[\r\n]/);
    expect(out).toBe("foo A1 DELETE INBOX");
  });

  test("_imapQuote is fail-soft on null/undefined", () => {
    expect(IMAP_RETRIEVAL._imapQuote(null)).toBe("");
    expect(IMAP_RETRIEVAL._imapQuote(undefined)).toBe("");
  });

  test("_toolSearchEmails routes the query through _imapSearchCmd (quote + CHARSET + TEXT)", () => {
    const host = fs.readFileSync(path.join(__dirname, "..", "..", "integrations", "connectors", "imap.js"), "utf8");
    expect(host).toContain("this._imapSearchCmd(args.query)");
    expect(host).not.toContain('args.query.replace(/"/g, "")');
    expect(IMAP_RETRIEVAL._imapSearchCmd("hello")).toBe('SEARCH OR SUBJECT "hello" OR FROM "hello" TEXT "hello"');
    expect(IMAP_RETRIEVAL._imapSearchCmd("發票")).toContain("CHARSET UTF-8");
    expect(IMAP_RETRIEVAL._imapSearchCmd('a"b')).toBe('SEARCH OR SUBJECT "a\\"b" OR FROM "a\\"b" TEXT "a\\"b"');
  });
});
