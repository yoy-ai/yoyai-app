/**
 * Email Memory — m-mvf4iq6c P4
 * Per-contact and per-thread long-term memory over the local email archive.
 *
 * What it answers (across sessions, after restart):
 *   - Who is this person, what have we discussed, when did we last speak?
 *   - What did I promise them? What did they ask of me that is still open?
 *   - What was decided in this thread? What is the next step?
 *
 * Design principles:
 *  - READ-ONLY on the mailbox: never sends, moves or deletes anything.
 *  - Incremental: every message is fingerprinted; only new messages are
 *    parsed on later runs, so a 90k-message archive stays cheap to refresh.
 *  - Fail-soft: a malformed email, a missing dir or a corrupt state file can
 *    never throw out of buildIndex() — memory degrades, email never breaks.
 *  - Bounded: per-contact topic/promise/ask lists are capped, so a noisy
 *    newsletter sender cannot grow the state file without limit.
 *  - CJK aware: topic tokenisation splits Latin words AND CJK runs, so
 *    Chinese/Japanese mail yields usable topics instead of one giant token.
 *  - State persists to email-memory-state.json (survives restarts).
 */
const fs = require("fs");
const path = require("path");
const { getPath } = require("../runtime/paths");

const DEFAULTS = {
  maxEmailsPerRun: 4000,
  maxContacts: 2000,
  maxThreads: 4000,
  maxTopics: 24,
  maxOpenPromises: 25,
  maxOpenAsks: 25,
  maxOpenItems: 40,
  maxSnippet: 220,
  maxBodyScan: 6000,
  staleAskDays: 60,
  stalePromiseDays: 60,
  staleItemDays: 14,
};

const NO_REPLY_RX =
  /no-?reply|donotreply|newsletter|notifications|mailer-daemon|postmaster|bounce|jetbrains|github|linkedin/i;
const AUTO_SUBJ_RX = /^auto[- ]?(reply|response)|out of office|vacation/i;

const PROMISE_RX =
  /\b(i will|i'll|i shall|i'm going to|i am going to|will send|will get|will share|will prepare|will follow up|will revert|let me (?:send|check|prepare|confirm)|send you|share with you)\b|我會|我幫你|我寄|我發|我準備|我會再|我稍後/i;
const ASK_RX =
  /\b(could you|can you|would you|please|kindly|need you to|waiting for|waiting on|let me know|send me|share the|confirm the|approve|sign the)\b|回覆|麻煩你|請你|可以幫我|需要你|等你|請提供|請確認/i;
const RESOLVED_RX =
  /\b(here (?:is|are)|attached|as promised|as discussed|sent you|just sent|done|completed)\b|已完成|已經發|已寄|附件/i;
const DECISION_RX = /\b(agreed|approved|confirmed|decided|sign off|go ahead)\b|確認|同意|決定|批核|通過/i;

const STOPWORDS = new Set(
  (
    "the a an and or but if then than that this these those to of in on at for with from by as is are was were be been being it its " +
    "i you he she they we me my your our their his her them us not no yes do does did done have has had will would can could should " +
    "about into over under again very just so such only own same too also more most other some any all each few both out up down " +
    "what when where which who whom why how there here please thanks thank hi hello dear regards best kind"
  ).split(/\s+/),
);

function nowMs() {
  return Date.now();
}

/** Split text into lowercase tokens: Latin words + CJK runs (2+ chars). */
function tokenize(text) {
  const out = [];
  if (!text) return out;
  const latin =
    String(text)
      .toLowerCase()
      .match(/[a-z][a-z0-9'+-]{1,}/g) || [];
  for (const w of latin) {
    if (w.length > 2 && !STOPWORDS.has(w)) out.push(w);
  }
  const cjk = String(text).match(/[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g) || [];
  for (const run of cjk) {
    if (run.length <= 6) {
      out.push(run);
      continue;
    }
    for (let i = 0; i + 4 <= run.length && i < 60; i += 2) out.push(run.slice(i, i + 4));
  }
  return out;
}

/** Sentences of a body, trimmed and length-capped for snippet storage. */
function sentences(text, cap) {
  const max = cap || DEFAULTS.maxSnippet;
  if (!text) return [];
  const flat = String(text).replace(/\s+/g, " ").trim();
  const parts = flat
    .split(/(?<=[.!?。！？；;])\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
  const out = [];
  for (const s of parts) {
    const t = s.length > max ? s.slice(0, max) + "\u2026" : s;
    if (t.length >= 8) out.push(t);
    if (out.length >= 400) break;
  }
  return out;
}

function bodyOf(email) {
  const raw = email.body || email.text || email.textBody || email.snippet || "";
  const s = typeof raw === "string" ? raw : "";
  return s.slice(0, DEFAULTS.maxBodyScan);
}

function subjectOf(email) {
  return String(email.subject || "").trim();
}

function addrOf(email) {
  const m = String(email.from || "").match(/<([^>]+)>/);
  return (m ? m[1] : String(email.from || "")).toLowerCase().trim();
}

function nameOf(email) {
  const raw = String(email.from || "").trim();
  const m = raw.match(/^"?([^"<]+?)"?\s*</);
  return (m ? m[1] : raw.replace(/<[^>]*>/, "")).trim();
}

function recipientsOf(email) {
  const raw = [].concat(email.to || [], email.cc || []).join(", ");
  return (raw.match(/[^\s,<>"]+@[^\s,<>"]+/g) || []).map((a) => a.toLowerCase());
}

// [THREAD 2026-12-22 Hugo] RFC 5322 thread root. `references` is the ordered
// chain (root first); `inReplyTo` names the direct parent. The root id is the
// stable thread identity — every reply in the chain resolves to the same key.
function threadRootOf(email) {
  const norm = (v) =>
    String(v || "")
      .trim()
      .replace(/^<|>$/g, "")
      .toLowerCase();
  const refs = Array.isArray(email.references)
    ? email.references
    : String(email.references || "").match(/<[^>]+>|[^\s]+@[^\s]+/g) || [];
  for (const r of refs) {
    const id = norm(r);
    if (id) return id;
  }
  const parent = norm(email.inReplyTo);
  return parent || "";
}

class EmailMemory {
  constructor(opts = {}) {
    this._deps = opts;
    this._state = null;
    this._statePath = null;
    this._log = typeof opts.log === "function" ? opts.log : () => {};
  }

  _settings() {
    const cfg = (typeof this._deps.getConfig === "function" && this._deps.getConfig()) || {};
    const s = (cfg.emailIntelligence && cfg.emailIntelligence.memory) || {};
    return { ...DEFAULTS, ...s };
  }

  _emailArchiveDir() {
    if (typeof this._deps.getEmailArchiveDir === "function") return this._deps.getEmailArchiveDir();
    return null;
  }

  _userEmails() {
    const cfg = (typeof this._deps.getConfig === "function" && this._deps.getConfig()) || {};
    const out = new Set();
    const em = cfg.emailMemory || {};
    if (em.email) out.add(String(em.email).toLowerCase());
    for (const acct of cfg.emailAccounts || []) if (acct.email) out.add(String(acct.email).toLowerCase());
    return out;
  }

  _emptyState() {
    return { version: 1, updatedAt: null, processed: {}, contacts: {}, threads: {} };
  }

  _ensureState() {
    if (this._state) return this._state;
    try {
      const dataDir = this._deps.dataDir || this._emailArchiveDir();
      this._statePath = dataDir ? path.join(getPath("data", dataDir), "email-memory-state.json") : null;
    } catch (_) {
      /* expected: data dir unavailable — state tracking disabled, in-memory email index still serves */
      this._statePath = null;
    }
    this._state = this._emptyState();
    if (this._statePath && fs.existsSync(this._statePath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(this._statePath, "utf-8"));
        this._state = {
          version: 1,
          updatedAt: raw.updatedAt || null,
          processed: raw.processed || {},
          contacts: raw.contacts || {},
          threads: raw.threads || {},
        };
      } catch (_) {
        /* expected: corrupt/unreadable state file -> start fresh, never throw (atomic-write lane handles quarantine) */
      }
    }
    return this._state;
  }

  _saveState() {
    if (!this._statePath || !this._state) return false;
    try {
      fs.mkdirSync(path.dirname(this._statePath), { recursive: true });
      this._state.updatedAt = new Date().toISOString();
      fs.writeFileSync(this._statePath, JSON.stringify(this._state, null, 2));
      return true;
    } catch (e) {
      this._log("email-memory: state save failed: " + e.message);
      return false;
    }
  }

  _loadArchiveEmails(limit) {
    const dir = this._emailArchiveDir();
    if (!dir || !fs.existsSync(dir)) return [];
    const out = [];
    const stack = [dir];
    while (stack.length && out.length < limit) {
      const cur = stack.pop();
      let entries = [];
      try {
        entries = fs.readdirSync(cur, { withFileTypes: true });
      } catch (_) {
        /* expected: unreadable archive dir skipped — remaining tree still scanned */
        continue;
      }
      for (const ent of entries) {
        if (out.length >= limit) break;
        const p = path.join(cur, ent.name);
        if (ent.isDirectory()) {
          stack.push(p);
          continue;
        }
        if (!ent.name.endsWith(".json")) continue;
        if (/^(email-memory-state|followup-state)\.json$/.test(ent.name)) continue;
        try {
          const email = JSON.parse(fs.readFileSync(p, "utf-8"));
          if (!email || typeof email !== "object") continue;
          email.__file = ent.name;
          out.push(email);
        } catch (_) {
          /* expected: skip malformed archive email file — scan continues */
        }
      }
    }
    return out;
  }

  _emailMs(email) {
    const d = email.date || email.internalDate;
    const t = d ? new Date(d).getTime() : NaN;
    return Number.isFinite(t) ? t : null;
  }

  _fingerprint(email) {
    return String(
      email.gmailId ||
        email.messageId ||
        email.id ||
        this._threadKey(email) +
          "|" +
          (this._emailMs(email) || 0) +
          "|" +
          subjectOf(email) +
          "|" +
          addrOf(email) +
          "|" +
          (email.__file || ""),
    );
  }

  _threadKey(email) {
    if (email.threadId) return "t:" + email.threadId;
    // [THREAD 2026-12-22 Hugo] The RFC 5322 References root is the true thread
    // identity — use it BEFORE the subject guess. The subject fallback merged
    // unrelated "Invoice" mails into one thread and split "Re:" replies from
    // their originals.
    const root = threadRootOf(email);
    if (root) return "r:" + root;
    const subj = subjectOf(email)
      .toLowerCase()
      .replace(/^(re|fwd|fw|aw)\s*:\s*/gi, "")
      .replace(/^(re|fwd|fw|aw)\s*:\s*/gi, "")
      .trim();
    return "s:" + subj;
  }

  _isSentByUser(email, userEmails) {
    const from = addrOf(email);
    if (!from) return false;
    for (const ue of userEmails) if (from.includes(ue)) return true;
    return false;
  }

  // [GAP2 2026-12-22] Per-account memory isolation helpers.
  // Which mailbox does this message belong to? Sent mail -> the From address is
  // the mailbox; received mail -> the user address among To/Cc. null = unknown.
  _accountOf(email, userEmails) {
    if (!userEmails || typeof userEmails.has !== "function" || !userEmails.size) return null;
    const from = addrOf(email);
    if (from && userEmails.has(from)) return from;
    for (const r of recipientsOf(email)) {
      if (userEmails.has(r)) return r;
    }
    return null;
  }

  _stampAccount(st, email, accountId, isSent) {
    const add = (arr) => {
      const cur = Array.isArray(arr) ? arr : [];
      if (cur.includes(accountId)) return cur;
      return this._capList([...cur, accountId], 6);
    };
    const t = st.threads[this._threadKey(email)];
    if (t) t.accountIds = add(t.accountIds);
    const counterparty = isSent ? recipientsOf(email)[0] || "" : addrOf(email);
    const c = counterparty ? st.contacts[counterparty] : null;
    if (c) c.accountIds = add(c.accountIds);
  }

  // Visible under an accountId filter when the record belongs to that mailbox,
  // or when it is legacy (never stamped) — legacy is never hidden.
  _matchAccount(rec, accountId) {
    if (!accountId) return true;
    const ids = Array.isArray(rec && rec.accountIds) ? rec.accountIds : [];
    if (!ids.length) return true;
    return ids.includes(String(accountId).toLowerCase());
  }

  _extract(email, isSent) {
    const body = bodyOf(email);
    const subj = subjectOf(email);
    const sents = sentences(body);
    const promises = [];
    const asks = [];
    const decisions = [];

    for (const s of sents) {
      if (PROMISE_RX.test(s)) promises.push(s);
      if (!isSent && ASK_RX.test(s)) asks.push(s);
      if (DECISION_RX.test(s)) decisions.push(s);
      if (promises.length >= 6 && asks.length >= 6 && decisions.length >= 4) break;
    }

    const topics = [...new Set(tokenize(subj + " " + body))].slice(0, DEFAULTS.maxTopics);
    return { promises: promises.slice(0, 6), asks: asks.slice(0, 6), decisions: decisions.slice(0, 4), topics };
  }

  _capList(arr, max) {
    if (!Array.isArray(arr)) return [];
    return arr.length > max ? arr.slice(arr.length - max) : arr;
  }

  _mergeTopics(existing, incoming, max) {
    const seen = new Set(existing || []);
    const out = (existing || []).slice();
    for (const t of incoming || []) {
      if (seen.has(t)) continue;
      seen.add(t);
      out.push(t);
    }
    return this._capList([...new Set(out)], max);
  }

  _touchSeen(rec, iso) {
    if (!iso) return;
    if (!rec.firstSeen || iso < rec.firstSeen) rec.firstSeen = iso;
    if (!rec.lastSeen || iso > rec.lastSeen) rec.lastSeen = iso;
  }

  _apply(email, userEmails, settings) {
    const st = this._ensureState();
    const fp = this._fingerprint(email);
    const isSent = this._isSentByUser(email, userEmails);
    // [GAP2 2026-12-22] Per-account memory isolation: which mailbox owns this
    // message (sent -> From address, received -> the user address in To/Cc).
    // null = unknown (legacy) — legacy records are never hidden by a filter.
    const accountId = this._accountOf(email, userEmails);
    if (st.processed[fp]) {
      // Legacy backfill: records built before the account dimension existed get
      // stamped on the next build pass — no re-extraction, nothing deleted.
      if (accountId) this._stampAccount(st, email, accountId, isSent);
      return false;
    }

    const ts = this._emailMs(email);
    const iso = ts ? new Date(ts).toISOString() : null;
    const threadKey = this._threadKey(email);
    const subj = subjectOf(email);
    const from = addrOf(email);
    if (!from) return false;
    if (NO_REPLY_RX.test(from) || AUTO_SUBJ_RX.test(subj)) {
      st.processed[fp] = nowMs();
      return false;
    }

    const ex = this._extract(email, isSent);
    const counterparty = isSent ? recipientsOf(email)[0] || "" : from;
    if (!counterparty) return false;

    const ctx = {
      email,
      isSent,
      iso,
      threadKey,
      subj,
      from,
      counterparty,
      settings,
      promises: ex.promises,
      asks: ex.asks,
      topics: ex.topics,
      decisions: ex.decisions,
      accountId: accountId,
    };
    this._applyContact(st, ctx);
    this._applyThread(st, ctx);

    st.processed[fp] = nowMs();
    return true;
  }

  _applyContact(st, ctx) {
    const { email, isSent, iso, threadKey, settings } = ctx;
    let c = st.contacts[ctx.counterparty];
    if (!c) {
      c = {
        address: ctx.counterparty,
        name: isSent ? ctx.counterparty : nameOf(email),
        firstSeen: iso,
        lastSeen: iso,
        messages: 0,
        sent: 0,
        received: 0,
        topics: [],
        openPromises: [],
        openAsks: [],
        threads: [],
      };
      st.contacts[ctx.counterparty] = c;
    }
    c.messages += 1;
    if (ctx.accountId) {
      const accts = Array.isArray(c.accountIds) ? c.accountIds : [];
      if (!accts.includes(ctx.accountId)) c.accountIds = this._capList([...accts, ctx.accountId], 6);
    }
    if (isSent) c.sent += 1;
    else c.received += 1;
    this._touchSeen(c, iso);
    if (!isSent && nameOf(email)) c.name = nameOf(email);
    c.topics = this._mergeTopics(c.topics, ctx.topics, settings.maxTopics);
    if (!c.threads.includes(threadKey)) c.threads = this._capList([...c.threads, threadKey], 50);

    if (isSent) {
      for (const p of ctx.promises) {
        c.openPromises.push({ text: p, at: iso, threadKey: threadKey, resolved: false });
      }
    }
    if (!isSent) {
      for (const a of ctx.asks) {
        c.openAsks.push({ text: a, at: iso, threadKey: threadKey, resolved: false });
      }
    }
    if (isSent && RESOLVED_RX.test(bodyOf(email))) {
      for (const p of c.openPromises) {
        if (!p.resolved && p.threadKey === threadKey) {
          p.resolved = true;
          p.resolvedAt = iso;
          break;
        }
      }
    }
    c.openPromises = this._capList(c.openPromises, settings.maxOpenPromises);
    c.openAsks = this._capList(c.openAsks, settings.maxOpenAsks);
    return c;
  }

  _applyThread(st, ctx) {
    const { email, isSent, iso, threadKey, subj, settings } = ctx;
    let t = st.threads[threadKey];
    if (!t) {
      t = {
        key: threadKey,
        subject: subj,
        participants: [],
        firstSeen: iso,
        lastSeen: iso,
        messages: 0,
        topics: [],
        decisions: [],
        openItems: [],
      };
      st.threads[threadKey] = t;
    }
    t.messages += 1;
    if (ctx.accountId) {
      const accts = Array.isArray(t.accountIds) ? t.accountIds : [];
      if (!accts.includes(ctx.accountId)) t.accountIds = this._capList([...accts, ctx.accountId], 6);
    }
    this._touchSeen(t, iso);
    if (!t.subject && subj) t.subject = subj;
    for (const p of [ctx.from].concat(recipientsOf(email))) {
      if (p && !t.participants.includes(p)) t.participants = this._capList([...t.participants, p], 12);
    }
    t.topics = this._mergeTopics(t.topics, ctx.topics, settings.maxTopics);
    for (const d of ctx.decisions)
      t.decisions = this._capList([...t.decisions, { text: d, at: iso, by: isSent ? "user" : ctx.counterparty }], 20);
    for (const a of ctx.asks)
      t.openItems = this._capList(
        [...t.openItems, { text: a, at: iso, kind: "ask", from: ctx.counterparty }],
        settings.maxOpenItems,
      );
    for (const p of ctx.promises)
      t.openItems = this._capList(
        [...t.openItems, { text: p, at: iso, kind: "promise", from: isSent ? "user" : ctx.counterparty }],
        settings.maxOpenItems,
      );
    return t;
  }

  _prune(settings) {
    const st = this._ensureState();
    const cutoff = nowMs() - settings.staleAskDays * 86400000;
    const promiseCutoff = nowMs() - (settings.stalePromiseDays || settings.staleAskDays) * 86400000;
    for (const c of Object.values(st.contacts)) {
      c.openAsks = (c.openAsks || []).filter((a) => {
        if (a.resolved) return false;
        const ms = a.at ? new Date(a.at).getTime() : 0;
        return !ms || ms >= cutoff;
      });
      c.openPromises = (c.openPromises || []).filter((p) => {
        if (p.resolved) return false;
        const ms = p.at ? new Date(p.at).getTime() : 0;
        return !ms || ms >= promiseCutoff;
      });
    }
    const trimMap = (map, max) => {
      const keys = Object.keys(map);
      if (keys.length <= max) return map;
      const keep = keys
        .sort((a, b) => String(map[b].lastSeen || "").localeCompare(String(map[a].lastSeen || "")))
        .slice(0, max);
      const out = {};
      for (const k of keep) out[k] = map[k];
      return out;
    };
    st.contacts = trimMap(st.contacts, settings.maxContacts);
    st.threads = trimMap(st.threads, settings.maxThreads);
    return st;
  }

  async buildIndex(opts = {}) {
    const settings = this._settings();
    const st = this._ensureState();
    let scanned = 0;
    let added = 0;
    let skipped = 0;
    try {
      const userEmails = opts.userEmails ? new Set(opts.userEmails) : this._userEmails();
      const limit = Math.min(opts.limit || settings.maxEmailsPerRun, settings.maxEmailsPerRun);
      let emails = opts.emails || this._loadArchiveEmails(limit);
      emails = emails
        .map((e) => ({ e: e, ms: this._emailMs(e) || 0 }))
        .sort((a, b) => a.ms - b.ms)
        .map((x) => x.e);
      for (const email of emails) {
        scanned += 1;
        try {
          if (this._apply(email, userEmails, settings)) added += 1;
          else skipped += 1;
        } catch (e) {
          skipped += 1;
          this._log("email-memory: skip malformed message: " + e.message);
        }
      }
      this._prune(settings);
    } catch (e) {
      this._log("email-memory: buildIndex failed: " + e.message);
      return {
        scanned: scanned,
        added: added,
        skipped: skipped,
        contacts: 0,
        threads: 0,
        saved: false,
        error: e.message,
      };
    }
    const saved = opts.dryRun ? false : this._saveState();
    return {
      scanned: scanned,
      added: added,
      skipped: skipped,
      contacts: Object.keys(st.contacts).length,
      threads: Object.keys(st.threads).length,
      saved: saved,
    };
  }

  getContact(address) {
    const st = this._ensureState();
    return st.contacts[String(address || "").toLowerCase()] || null;
  }

  getThread(key) {
    const st = this._ensureState();
    return st.threads[key] || null;
  }

  /**
   * G6 (2026-12-22) — most recently active threads, newest lastSeen first.
   * Used by the morning briefing email hard-read.
   */
  recentThreads(opts = {}) {
    const st = this._ensureState();
    const all = Object.values(st.threads || {}).filter((t) => this._matchAccount(t, opts.accountId));
    all.sort((a, b) => String(b.lastSeen || "").localeCompare(String(a.lastSeen || "")));
    return opts.limit ? all.slice(0, opts.limit) : all;
  }

  /**
   * G7 (2026-12-22 Hugo) — thread chase. Every archived message that resolves to
   * the same thread key (RFC 5322 References root, see threadRootOf), oldest
   * first, so the model reads the whole back-and-forth instead of one orphan
   * mail. Bounded: newest `limit` messages, each with a body excerpt.
   */
  threadMessages(threadKey, opts = {}) {
    const key = String(threadKey || "").trim();
    if (!key) return [];
    const limit = Math.min(Math.max(parseInt(opts.limit, 10) || 20, 1), 50);
    const snip = Math.min(Math.max(parseInt(opts.snippetChars, 10) || 600, 0), 2000);
    const all = this._loadArchiveEmails(opts.scanLimit || 5000);
    // The root mail carries no References header, so its own _threadKey() is a
    // subject guess — match it by Message-ID against the r:<root> key too, or
    // the chain would load without the message that started it.
    const normId = (v) =>
      String(v || "")
        .trim()
        .replace(/^<|>$/g, "")
        .toLowerCase();
    const rootId = key.startsWith("r:") ? key.slice(2).toLowerCase() : "";
    const hits = [];
    for (const e of all) {
      if (this._threadKey(e) === key || (rootId && normId(e.messageId) === rootId)) hits.push(e);
    }
    if (opts.accountId) {
      const ue = this._userEmails();
      const wanted = String(opts.accountId).toLowerCase();
      const filtered = hits.filter((e) => this._accountOf(e, ue) === wanted);
      if (filtered.length) {
        hits.length = 0;
        for (const x of filtered) hits.push(x);
      }
    }
    hits.sort((a, b) => (this._emailMs(a) || 0) - (this._emailMs(b) || 0));
    return hits.slice(-limit).map((e) => ({
      at: e.date || e.internalDate || null,
      from: e.from || "",
      to: e.to || "",
      subject: subjectOf(e),
      messageId: e.messageId || null,
      inReplyTo: e.inReplyTo || null,
      snippet: bodyOf(e).replace(/\s+/g, " ").trim().slice(0, snip),
    }));
  }

  openItems(opts = {}) {
    const st = this._ensureState();
    const settings = this._settings();
    const staleDays = settings.staleItemDays || 14;
    const now = nowMs();
    const decorate = (it) => {
      const ms = it.at ? new Date(it.at).getTime() : 0;
      const ageDays = ms ? Math.max(0, Math.floor((now - ms) / 86400000)) : null;
      return { ...it, ageDays, stale: ageDays !== null && ageDays >= staleDays };
    };
    const out = [];
    for (const c of Object.values(st.contacts)) {
      if (!this._matchAccount(c, opts.accountId)) continue;
      for (const p of c.openPromises || []) {
        if (!p.resolved)
          out.push({ kind: "promise", address: c.address, text: p.text, at: p.at, threadKey: p.threadKey });
      }
      for (const a of c.openAsks || []) {
        if (!a.resolved) out.push({ kind: "ask", address: c.address, text: a.text, at: a.at, threadKey: a.threadKey });
      }
    }
    out.sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
    const decorated = out.map(decorate);
    return opts.limit ? decorated.slice(0, opts.limit) : decorated;
  }

  searchMemory(query, opts = {}) {
    const q = String(query || "")
      .toLowerCase()
      .trim();
    if (!q) return [];
    const terms = tokenize(q);
    if (!terms.length) terms.push(q);
    const st = this._ensureState();
    const hits = [];

    const score = (hay) => {
      const h = String(hay || "").toLowerCase();
      if (!h) return 0;
      let s = 0;
      if (h.includes(q)) s += 5;
      for (const t of terms) if (h.includes(t)) s += 1;
      return s;
    };

    for (const c of Object.values(st.contacts)) {
      if (!this._matchAccount(c, opts.accountId)) continue;
      const hay = [c.address, c.name]
        .concat(
          c.topics || [],
          (c.openPromises || []).map((p) => p.text),
          (c.openAsks || []).map((a) => a.text),
        )
        .join(" ");
      const s = score(hay);
      if (s > 0)
        hits.push({
          type: "contact",
          address: c.address,
          name: c.name,
          lastSeen: c.lastSeen,
          messages: c.messages,
          score: s,
        });
    }
    for (const t of Object.values(st.threads)) {
      if (!this._matchAccount(t, opts.accountId)) continue;
      const hay = [t.subject]
        .concat(
          t.topics || [],
          (t.decisions || []).map((d) => d.text),
          (t.openItems || []).map((i) => i.text),
        )
        .join(" ");
      const s = score(hay);
      if (s > 0)
        hits.push({
          type: "thread",
          key: t.key,
          subject: t.subject,
          lastSeen: t.lastSeen,
          messages: t.messages,
          score: s,
        });
    }
    hits.sort((a, b) => b.score - a.score);
    return opts.limit ? hits.slice(0, opts.limit) : hits;
  }

  summaryFor(address, opts = {}) {
    const c = this.getContact(address);
    if (!c) return "";
    const st = this._ensureState();
    const lines = [];
    lines.push((c.name || c.address) + " (" + c.address + ")");
    lines.push(
      "Messages: " +
        c.messages +
        " (sent " +
        c.sent +
        " / received " +
        c.received +
        "); first " +
        (c.firstSeen || "?") +
        " -> last " +
        (c.lastSeen || "?"),
    );
    if (c.topics && c.topics.length) lines.push("Topics: " + c.topics.slice(0, 12).join(", "));
    const openP = (c.openPromises || []).filter((p) => !p.resolved);
    const openA = (c.openAsks || []).filter((a) => !a.resolved);
    if (openP.length)
      lines.push(
        "I promised: " +
          openP
            .slice(0, 5)
            .map((p) => p.text)
            .join(" | "),
      );
    if (openA.length)
      lines.push(
        "They asked: " +
          openA
            .slice(0, 5)
            .map((a) => a.text)
            .join(" | "),
      );
    const threads = (c.threads || [])
      .map((k) => st.threads[k])
      .filter((t) => t && this._matchAccount(t, opts.accountId))
      .sort((a, b) => String(b.lastSeen || "").localeCompare(String(a.lastSeen || "")))
      .slice(0, opts.maxThreads || 5);
    for (const t of threads) {
      const dec = (t.decisions || []).slice(-2).map((d) => d.text);
      lines.push(
        "- " +
          (t.subject || t.key) +
          " (" +
          t.messages +
          " msgs, last " +
          (t.lastSeen || "?") +
          ")" +
          (dec.length ? " -- decided: " + dec.join(" / ") : ""),
      );
    }
    return lines.join("\n");
  }

  stats() {
    const st = this._ensureState();
    const accts = new Set();
    for (const t of Object.values(st.threads || {})) for (const a of t.accountIds || []) accts.add(a);
    return {
      contacts: Object.keys(st.contacts).length,
      threads: Object.keys(st.threads).length,
      processed: Object.keys(st.processed).length,
      updatedAt: st.updatedAt,
      accounts: [...accts],
    };
  }
}

module.exports = { EmailMemory, tokenize, sentences, DEFAULTS };
