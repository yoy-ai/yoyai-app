/**
 * imap-retrieval.js — email retrieval part for ImapConnector (two-phase read).
 *
 * Lifted verbatim (2-space indent, object-literal method table) from
 * src/integrations/connectors/imap.js; installed onto ImapConnector.prototype
 * via Object.assign in the host — same pattern as ./imap-smtp-once.js.
 *
 * Members : _presentHeaders / _decodeWords / _toolGetEmail /
 *           _extractBodyLiteral / _decodeMimeBody
 * Tools   : IMAP_RETRIEVAL_TOOLS — get_email tool definition spread into the
 *           host's connector tool list.
 */
"use strict";

const IMAP_RETRIEVAL_TOOLS = [
  {
    name: "get_email",
    description:
      "Get the full body of one email by its sequence number (from read_inbox / search_emails). Uses BODY.PEEK so it never marks the mail as read.",
    parameters: {
      type: "object",
      properties: {
        seq: {
          type: "number",
          description: "The sequence number of the email, from the `seq` field of read_inbox / search_emails results.",
        },
        maxChars: {
          type: "number",
          default: 20000,
          description: "Hard cap on returned body characters, to keep large newsletters from flooding context.",
        },
      },
      required: ["seq"],
    },
  },
  // [HUGO 2026-12-21] EmailMemory is built after every sync (#5314) but NOTHING
  // read it — the 4 IPC handlers had no preload bridge and no LLM tool. This
  // exposes the index to the model so "what do I owe / what did X say" is an
  // index lookup instead of re-scanning the archive.
  {
    name: "email_memory",
    description:
      "Query YOY's long-term email memory (built automatically after every sync). Use this BEFORE re-reading the inbox when the user asks what still needs a reply, what they promised someone, or what was discussed with a contact. Actions: open_items = everything still awaiting a reply/promise; summary = one contact's history (topics, promises, asks, threads); search = keyword across contacts and threads; thread = the FULL back-and-forth of ONE thread (needs threadKey) — every archived message in that thread, oldest first, with body excerpts.",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["open_items", "summary", "search", "thread"],
          description: "Which query to run.",
        },
        address: {
          type: "string",
          description: "Contact email address (required for action=summary).",
        },
        query: {
          type: "string",
          description: "Keyword(s) to look for (required for action=search).",
        },
        threadKey: {
          type: "string",
          description: "Thread key (from email_memory open_items / search hits) — required for action=thread.",
        },
        limit: { type: "number", default: 10, description: "Max results (1-50)." },
        accountId: {
          type: "string",
          description:
            "Optional: restrict the query to ONE email account (mailbox address, e.g. user@example.com) when the user has multiple accounts connected.",
        },
      },
      required: ["action"],
    },
  },
];

const IMAP_RETRIEVAL = {
  /** Escape a value for use inside an IMAP quoted-string (RFC 3501 §4.3). */
  _imapQuote(value) {
    return String(value ?? "")
      .replace(/[\r\n]+/g, " ")
      .replace(/([\\"])/g, "\\$1");
  },

  /**
   * Build the IMAP SEARCH criteria for a free-text query.
   * Quoted-string safe (RFC 3501 §4.3), CHARSET UTF-8 for non-ASCII, and
   * TEXT so the message body is searched too (not just SUBJECT/FROM).
   */
  _imapSearchCmd(query) {
    const q = this._imapQuote(query);
    const cs = /[^\x20-\x7E]/.test(String(query ?? "")) ? "CHARSET UTF-8 " : "";
    return `SEARCH ${cs}OR SUBJECT "${q}" OR FROM "${q}" TEXT "${q}"`;
  },
  // [HUGO 2026-12-21] Reader for the EmailMemory index that PR #5314 builds
  // after every sync. Runs in the main process, so global.__emailMemory is the
  // same instance email-handlers.js created (email-handlers.js:472).
  _toolEmailMemory(args) {
    const mem = typeof global !== "undefined" ? global.__emailMemory : null;
    if (!mem || typeof mem.stats !== "function") return { error: "Email memory is not initialised yet." };
    const st = mem.stats();
    if (!st || !st.processed)
      return {
        error: "Email memory is empty — run an email sync first (the index is built automatically after each sync).",
      };
    const action = String((args && args.action) || "open_items");
    const limit = Math.min(Math.max(parseInt(args && args.limit, 10) || 10, 1), 50);
    const accountId =
      String((args && args.accountId) || "")
        .trim()
        .toLowerCase() || undefined;
    if (action === "open_items") {
      const items = mem.openItems({ limit, accountId }) || [];
      return { action, accountId, stats: st, count: items.length, items };
    }
    if (action === "summary") {
      const address = String((args && args.address) || "").trim();
      if (!address) return { error: "action=summary requires `address` (a contact email)." };
      const summary = mem.summaryFor(address, { accountId }) || "";
      if (!summary) return { action, address, found: false, summary: "", hint: "No memory for this contact yet." };
      return { action, address, found: true, summary };
    }
    if (action === "search") {
      const query = String((args && args.query) || "").trim();
      if (!query) return { error: "action=search requires `query`." };
      const hits = mem.searchMemory(query, { limit, accountId }) || [];
      return { action, query, accountId, count: hits.length, hits };
    }
    if (action === "thread") {
      // [G7 2026-12-22 Hugo] Thread chase — the whole back-and-forth for one
      // thread key, oldest first, so the model answers from the full history.
      const threadKey = String((args && (args.threadKey || args.key)) || "").trim();
      if (!threadKey)
        return { error: "action=thread requires `threadKey` (from email_memory open_items / search hits)." };
      if (typeof mem.threadMessages !== "function")
        return { error: "Email memory is an older build — thread view unavailable." };
      const messages = mem.threadMessages(threadKey, { limit, accountId }) || [];
      const t = typeof mem.getThread === "function" ? mem.getThread(threadKey) : null;
      return {
        action,
        threadKey,
        count: messages.length,
        thread: t
          ? {
              subject: t.subject,
              participants: t.participants,
              messages: t.messages,
              topics: t.topics,
              decisions: (t.decisions || []).slice(-5),
              openItems: (t.openItems || []).slice(-10),
            }
          : null,
        messages,
      };
    }
    return { error: `Unknown action: ${action} (use open_items | summary | search | thread).` };
  },

  // [THREAD 2026-12-22 Hugo] Parse the RFC 5322 thread headers fetched via
  // BODY.PEEK[HEADER.FIELDS (IN-REPLY-TO REFERENCES MESSAGE-ID)]. Header
  // continuation lines (leading whitespace) are unfolded first.
  _parseThreadHeaders(text) {
    const out = {};
    if (!text) return out;
    const unfolded = String(text).replace(/\r?\n[ \t]+/g, " ");
    for (const line of unfolded.split(/\r?\n/)) {
      const m = line.match(/^(In-Reply-To|References|Message-ID):\s*(.+)$/i);
      if (!m) continue;
      const val = m[2].trim();
      const name = m[1].toLowerCase();
      if (name === "in-reply-to") out.inReplyTo = val;
      else if (name === "references") out.references = (val.match(/<[^>]+>/g) || [val]).filter(Boolean);
      else out.messageId = val;
    }
    return out;
  },

  // [THREAD 2026-12-22 Hugo] Join one FETCH block, pull the thread-header
  // literal out of it (stpashed on `this._imapThreadHdr` for the caller) and
  // return the remaining text so the host's ENVELOPE regex still closes on its
  // own paren. Kept in the part so the host stays at its 800-line pin.
  _imapThreadScan(block) {
    let raw = block.join("\n");
    this._imapThreadHdr = {};
    const m = raw.match(/BODY\[HEADER\.FIELDS[^\]]*\]\s*\{(\d+)\}\r?\n/);
    if (m) {
      const start = m.index + m[0].length;
      this._imapThreadHdr = this._parseThreadHeaders(raw.slice(start, start + Number(m[1])));
      raw = raw.slice(0, m.index) + raw.slice(start + Number(m[1]));
    }
    return raw;
  },

  // Phase-1 presentation: decode RFC2047 encoded-words (Gmail encodes any
  // non-ASCII subject, so a CJK subject arrives as =?UTF-8?Q?...?=) and turn
  // the raw IMAP "((NIL NIL "name" "host"))" address into "name@host".
  _presentHeaders(emails) {
    const addr = (a) => {
      if (!a) return a;
      const m = String(a).match(/\(\(NIL NIL "([^"]*)" "([^"]*)"\)\)/);
      if (!m) return a;
      const local = m[1] || "";
      const host = m[2] || "";
      return host ? `${local}@${host}` : local || a;
    };
    return (emails || []).map((e) => ({
      ...e,
      subject: this._decodeWords(e.subject),
      from: addr(e.from),
    }));
  },

  _decodeWords(v) {
    if (typeof v !== "string" || !v.includes("=?")) return v;
    try {
      return v.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_, cs, enc, txt) => {
        if (enc === "B" || enc === "b") return Buffer.from(txt, "base64").toString("utf8");
        return Buffer.from(
          txt.replace(/_/g, " ").replace(/=([0-9A-Fa-f]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16))),
          "binary",
        ).toString("utf8");
      });
    } catch (_) {
      return v;
    }
  },

  async _toolGetEmail(args, creds, host, port) {
    // [HUGO 2026-12-21] Two-phase read, phase 2. read_inbox / search_emails
    // return ENVELOPE only (headers, no body) so a digest of 50 mails costs
    // 50 small fetches. The agent then calls get_email ONLY for the mails it
    // actually needs to read, which keeps a huge mailbox cheap on tokens and
    // time. BODY.PEEK is mandatory: a plain BODY[] would set \Seen on the
    // user's mailbox, i.e. silently mark their mail as read.
    const seq = parseInt(args?.seq, 10);
    if (!Number.isInteger(seq) || seq < 1) return { error: "get_email requires a positive integer `seq`." };
    const maxChars = Math.min(parseInt(args?.maxChars, 10) || 20000, 200000);
    const msgLines = await this._imapFetch(
      host,
      port,
      creds.email,
      creds.password,
      `FETCH ${seq} (FLAGS ENVELOPE BODY.PEEK[])`,
    );
    const emails = this._parseFetchLines(msgLines);
    const meta = this._presentHeaders(emails)[0] || {};
    const raw = this._extractBodyLiteral(msgLines);
    if (raw == null) return { error: "Could not read that email (server returned no body)." };
    const decoded = this._decodeMimeBody(raw);
    const truncated = decoded.length > maxChars;
    return {
      success: true,
      seq,
      ...meta,
      body: truncated ? decoded.slice(0, maxChars) : decoded,
      bodyTruncated: truncated,
    };
  },

  // We take the FIRST literal after the FETCH line — headers included — and
  // never regex the payload, so a body containing `{123}` or ')' cannot
  // desync the parser.
  _extractBodyLiteral(lines) {
    // The FETCH reply carries the RFC822 source as an IMAP literal whose length
    // is declared in curly braces on the line before the payload. We take the
    // FIRST such literal after the FETCH line and consume exactly its declared
    // byte count, so a body that itself contains braces or parens can never
    // desync the parser.
    const start = lines.findIndex((l) => /^\* \d+ FETCH \(/.test(l));
    if (start < 0) return null;
    const literalRe = /\{(\d+)\}\s*$/;
    for (let i = start; i < lines.length; i++) {
      const m = lines[i].match(literalRe);
      if (!m) continue;
      const n = parseInt(m[1], 10);
      if (!Number.isFinite(n) || n <= 0) continue;
      const head = lines[i].replace(literalRe, "");
      const body = [head];
      let remaining = n;
      for (let j = i + 1; j < lines.length && remaining > 0; j++) {
        body.push(lines[j]);
        remaining -= Buffer.byteLength(lines[j], "utf8") + 2;
      }
      return body.join("\n");
    }
    return null;
  },

  // RFC2047 =?UTF-8?B?…?= / =?UTF-8?Q?…?= in Subject / From, and
  // quoted-printable / base64 transfer encodings in the body. Gmail sends
  // non-ASCII subjects encoded, so without this every CJK subject is garbage.
  _decodeMimeBody(raw) {
    let out = raw;
    try {
      out = out.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_, cs, enc, txt) => {
        const charset = "utf8";
        if (enc === "B" || enc === "b") return Buffer.from(txt, "base64").toString(charset);
        return Buffer.from(
          txt.replace(/_/g, " ").replace(/=([0-9A-Fa-f]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16))),
          "binary",
        ).toString(charset);
      });
    } catch (e) {
      // keep raw — bounded: a malformed encoded-word must never break the read path
      if (process.env.YOY_DEBUG) console.warn("[imap-retrieval] rfc2047 decode failed:", e && e.message);
    }
    const cte = (raw.match(/^Content-Transfer-Encoding:\s*(\S+)/im) || [])[1];
    try {
      if (/^quoted-printable$/i.test(cte || "")) {
        const sepIdx = out.search(/\r?\n\r?\n/);
        const headers = sepIdx >= 0 ? out.slice(0, sepIdx) : "";
        const body = sepIdx >= 0 ? out.slice(sepIdx) : out;
        const qp = body
          .replace(/=\r?\n/g, "")
          .replace(/=([0-9A-Fa-f]{2})/g, (m, h) => Buffer.from(h, "hex").toString("binary"));
        const b = Buffer.from(qp, "binary");
        out = headers + "\n\n" + new TextDecoder("utf-8", { fatal: false }).decode(b);
      } else if (/^base64$/i.test(cte || "")) {
        const sepIdx = out.search(/\r?\n\r?\n/);
        const headers = sepIdx >= 0 ? out.slice(0, sepIdx) : "";
        const b64 = (sepIdx >= 0 ? out.slice(sepIdx) : out).replace(/[^A-Za-z0-9+/=]/g, "");
        out = headers + "\n\n" + Buffer.from(b64, "base64").toString("utf8");
      }
    } catch (e) {
      // keep partially decoded — bounded: same contract as above
      if (process.env.YOY_DEBUG) console.warn("[imap-retrieval] CTE decode failed:", e && e.message);
    }
    // Strip the header block: the caller already has ENVELOPE metadata, and
    // raw Received:/DKIM-Signature: lines are pure token noise for the model.
    const sep = out.search(/\r?\n\r?\n/);
    return (sep >= 0 ? out.slice(sep).replace(/^\r?\n\r?\n/, "") : out).replace(/\r\n/g, "\n").trim();
  },

  // [THREAD 2026-12-22 Hugo] RFC 5322 reply threading. reply_to_email used to
  // forward ONLY `args.inReplyTo`, i.e. the model had to remember the parent
  // Message-ID — when it forgot, the reply went out as an orphan that the
  // recipient's client could not pin to the conversation. This resolves the
  // thread headers deterministically:
  //   • model supplied inReplyTo      → keep it
  //   • otherwise, reply only         → look the original up in EmailMemory by
  //     normalised subject + recipient and use its Message-ID
  // `references` = the original's References + its own Message-ID, which is the
  // whole chain RFC 5322 3.6.4 asks for. Pure: no I/O, never throws.
  _replyThreadHeaders(args, toolName) {
    const normId = (v) => String(v || "").trim();
    const cleanId = (v) => {
      const s = normId(v);
      return /^<[^<>\s]+>$/.test(s) ? s : "";
    };
    const ids = (list) =>
      (Array.isArray(list) ? list : String(list || "").match(/<[^<>\s]+>/g) || []).map(cleanId).filter(Boolean);
    const out = {};
    let parent = cleanId(args && args.inReplyTo);
    // A model-supplied References chain is honoured whenever the parent is valid.
    let refs = parent ? ids(args && args.references).filter((r) => r !== parent) : [];
    if (!parent && toolName === "reply_to_email") {
      const mem = typeof global !== "undefined" ? global.__emailMemory : null;
      if (mem && typeof mem.recentThreads === "function" && typeof mem.threadMessages === "function") {
        const subj = stripSubjectPrefixes(String((args && args.subject) || ""))
          .replace(/\s+/g, " ")
          .trim()
          .toLowerCase();
        const to = String((args && args.to) || "").toLowerCase();
        if (subj) {
          const normSubj = (s) =>
            stripSubjectPrefixes(String(s || ""))
              .replace(/\s+/g, " ")
              .trim()
              .toLowerCase();
          const cand = mem.recentThreads({ limit: 60 }) || [];
          const matches = cand.filter(
            (t) =>
              normSubj(t && t.subject) === subj &&
              JSON.stringify((t && t.participants) || [])
                .toLowerCase()
                .includes(to),
          );
          // Only an UNAMBIGUOUS match may be used. Two threads with the same
          // subject and the same contact (e.g. two months of "Invoice") cannot
          // be told apart here — guessing would glue the reply to the wrong one,
          // so the mail is sent unthreaded and the model's next read shows it.
          const pick = matches.length === 1 ? matches[0] : null;
          if (pick) {
            const msgs = mem.threadMessages(pick.key, { limit: 50 }) || [];
            // The mail being answered = the newest message in the thread: its
            // Message-ID is the direct parent, and its References + itself
            // form the chain (valid even when the newest mail is the user's own).
            const next = [...msgs].reverse().find((m) => cleanId(m.messageId));
            if (next) {
              parent = cleanId(next.messageId);
              refs = ids(next.references);
            }
          }
        }
      }
    }
    if (!parent) return out;
    out.inReplyTo = parent;
    out.references = [...refs, parent];
    return out;
  },
};

module.exports = { IMAP_RETRIEVAL, IMAP_RETRIEVAL_TOOLS };

/**
 * [2026-12-24] ReDoS fix. The previous subject-prefix regex (a nested quantifier: an outer
 * + over a group that itself ends in a whitespace star) caused exponential backtracking on
 * subjects such as "re: re: re: ..." taken from UNTRUSTED email headers.
 * Same result in linear time: peel ONE prefix per pass; every pass shortens the string,
 * so the loop always terminates.
 */
function stripSubjectPrefixes(input) {
  let s = String(input == null ? "" : input);
  for (;;) {
    const next = s.replace(/^\s*(?:re|fwd?|aw|sv)\s*:\s*/i, "");
    if (next === s) break;
    s = next;
  }
  return s;
}

module.exports.stripSubjectPrefixes = stripSubjectPrefixes;
