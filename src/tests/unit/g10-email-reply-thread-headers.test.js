/**
 * g10-email-reply-thread-headers.test.js — RFC 5322 reply threading.
 *
 * Contract
 *   H1 _smtpBuildHeaders emits `References` (the whole chain) next to
 *      In-Reply-To, and emits NEITHER when the message has no parent.
 *   H2 _replyThreadHeaders keeps a model-supplied parent id untouched.
 *   H3 When the model forgets `inReplyTo`, reply_to_email resolves the parent
 *      from EmailMemory (normalised subject + recipient) and builds the chain.
 *   H4 A brand-new send_email / forward_email never gets threading headers —
 *      even when a same-subject thread exists (it must not be glued to it).
 *   H5 Malformed ids are dropped, the parent is never duplicated in
 *      References, and the helper never throws on junk input.
 *
 * Standalone: node g10-email-reply-thread-headers.test.js
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
const fs = require("fs");
const path = require("path");

const DIR = path.join(__dirname, "..", "..", "integrations", "connectors");
const HOST = path.join(DIR, "imap.js");
const { IMAP_RETRIEVAL } = require(path.join(DIR, "imap-retrieval.js"));

// The steps file exports the header builder directly — exercise the SAME code
// the real send path runs (r198 G8 drives it end to end), never a copy.
const { _smtpBuildHeaders: buildHeaders } = require(path.join(DIR, "imap-smtp-once-steps.js"));

const THREAD_MEM = {
  recentThreads: () => [
    { key: "r:decoy", subject: "Quarterly invoice", participants: ["billing@other.com"] },
    { key: "r:orig", subject: "Re: Quarterly   invoice", participants: ["billing@vendor.com", "me@yoy.ai"] },
  ],
  threadMessages: (key) =>
    key === "r:orig"
      ? [
          { messageId: "<root@vendor.com>", references: [], snippet: "first" },
          { messageId: "<mine@yoy.ai>", references: ["<root@vendor.com>"], snippet: "my earlier reply" },
          {
            messageId: "<latest@vendor.com>",
            references: ["<root@vendor.com>", "<mine@yoy.ai>"],
            snippet: "answer this",
          },
        ]
      : [],
};

describe("G10 — RFC 5322 reply threading (In-Reply-To + References)", () => {
  let savedMem;
  beforeEach(() => {
    savedMem = global.__emailMemory;
  });
  afterEach(() => {
    global.__emailMemory = savedMem;
  });

  it("H1 _smtpBuildHeaders emits References alongside In-Reply-To, and neither without a parent", () => {
    expect(typeof buildHeaders).toBe("function");
    const plain = buildHeaders("me@yoy.ai", { to: "a@b.com", subject: "Hi", body: "x" }).headers;
    expect(plain).not.toMatch(/^In-Reply-To:/m);
    expect(plain).not.toMatch(/^References:/m);

    const chained = buildHeaders("me@yoy.ai", {
      to: "a@b.com",
      subject: "Re: Hi",
      body: "x",
      inReplyTo: "<p@x>",
      references: ["<r@x>", "<p@x>"],
    }).headers;
    expect(chained).toMatch(/^In-Reply-To: <p@x>$/m);
    expect(chained).toMatch(/^References: <r@x> <p@x>$/m);
    // RFC 5322 order: In-Reply-To precedes References, both before MIME-Version.
    expect(chained.indexOf("In-Reply-To:")).toBeLessThan(chained.indexOf("References:"));
    expect(chained.indexOf("References:")).toBeLessThan(chained.indexOf("MIME-Version:"));

    // A present-but-empty references array must not emit a bare "References:" line.
    const emptyRefs = buildHeaders("me@yoy.ai", {
      to: "a@b.com",
      subject: "Re: Hi",
      body: "x",
      inReplyTo: "<p@x>",
      references: [],
    }).headers;
    expect(emptyRefs).not.toMatch(/^References:/m);
  });

  it("H2 keeps a model-supplied parent id (no memory lookup needed)", () => {
    global.__emailMemory = null;
    const out = IMAP_RETRIEVAL._replyThreadHeaders(
      { to: "a@b.com", subject: "Re: Hi", inReplyTo: "<p@x>" },
      "reply_to_email",
    );
    expect(out).toEqual({ inReplyTo: "<p@x>", references: ["<p@x>"] });
  });

  it("H3 model forgot inReplyTo -> parent resolved from EmailMemory by subject + recipient (recipient-mismatched decoy skipped)", () => {
    global.__emailMemory = THREAD_MEM;
    const out = IMAP_RETRIEVAL._replyThreadHeaders(
      { to: "billing@vendor.com", subject: "Re: quarterly INVOICE" },
      "reply_to_email",
    );
    expect(out.inReplyTo).toBe("<latest@vendor.com>");
    expect(out.references).toEqual(["<root@vendor.com>", "<mine@yoy.ai>", "<latest@vendor.com>"]);
  });

  it("H3b recipient mismatch -> no parent (a same-subject thread with someone else is not the one)", () => {
    global.__emailMemory = THREAD_MEM;
    const out = IMAP_RETRIEVAL._replyThreadHeaders(
      { to: "someone-else@other.com", subject: "Re: Quarterly invoice" },
      "reply_to_email",
    );
    expect(out).toEqual({});
  });

  it("H3c ambiguity guard: two threads with the same subject + same contact -> NO parent (never guess)", () => {
    // e.g. two months of "Invoice" from the same vendor — gluing the reply to
    // the wrong one is worse than sending it unthreaded.
    global.__emailMemory = {
      recentThreads: () => [
        { key: "r:dec", subject: "Invoice", participants: ["billing@vendor.com"] },
        { key: "r:nov", subject: "Invoice", participants: ["billing@vendor.com"] },
      ],
      threadMessages: () => [{ messageId: "<wrong@vendor.com>", references: [] }],
    };
    expect(
      IMAP_RETRIEVAL._replyThreadHeaders({ to: "billing@vendor.com", subject: "Re: Invoice" }, "reply_to_email"),
    ).toEqual({});
  });

  it("H4 send_email / forward_email never get threading headers even when a same-subject thread exists", () => {
    global.__emailMemory = THREAD_MEM;
    for (const tool of ["send_email", "forward_email"]) {
      const out = IMAP_RETRIEVAL._replyThreadHeaders({ to: "billing@vendor.com", subject: "Quarterly invoice" }, tool);
      expect(out).toEqual({});
    }
  });

  it("H5 junk input: malformed ids dropped, parent not duplicated, never throws", () => {
    global.__emailMemory = null;
    expect(IMAP_RETRIEVAL._replyThreadHeaders({ inReplyTo: "not-an-id" }, "reply_to_email")).toEqual({});
    const dup = IMAP_RETRIEVAL._replyThreadHeaders(
      { inReplyTo: "<p@x>", references: ["<p@x>", "<q@x>"] },
      "reply_to_email",
    );
    expect(dup.references).toEqual(["<q@x>", "<p@x>"]);
    for (const junk of [undefined, null, 42, "str", { to: { a: 1 }, subject: { b: 2 } }]) {
      expect(() => IMAP_RETRIEVAL._replyThreadHeaders(junk, "reply_to_email")).not.toThrow();
    }
  });

  it("H3c no memory / unknown subject / old build -> no headers (reply still sends, unthreaded)", () => {
    global.__emailMemory = { recentThreads: () => [], threadMessages: () => [] };
    expect(IMAP_RETRIEVAL._replyThreadHeaders({ to: "z@z.com", subject: "Re: never seen" }, "reply_to_email")).toEqual(
      {},
    );
    global.__emailMemory = { stats() {} };
    expect(IMAP_RETRIEVAL._replyThreadHeaders({ to: "z@z.com", subject: "Re: x" }, "reply_to_email")).toEqual({});
    global.__emailMemory = {
      recentThreads: () => [{ key: "r:o", subject: "Empty thread", participants: ["z@z.com"] }],
      threadMessages: () => [],
    };
    expect(
      IMAP_RETRIEVAL._replyThreadHeaders({ to: "z@z.com", subject: "Re: Empty thread" }, "reply_to_email"),
    ).toEqual({});
  });

  it("host wiring: _toolSendEmail routes the message through _replyThreadHeaders (installed on the prototype)", () => {
    const ImapConnector = require(HOST);
    expect(ImapConnector.prototype._replyThreadHeaders).toBe(IMAP_RETRIEVAL._replyThreadHeaders);
    const host = fs.readFileSync(HOST, "utf8");
    expect(host).toContain("...this._replyThreadHeaders(args, toolName),");
    expect(host).not.toMatch(/inReplyTo:\s*args\.inReplyTo/);
  });
});
