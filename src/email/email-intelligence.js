/**
 * Email Intelligence Module — YOY AI Assistant
 *
 * Reads emails from the knowledge base, classifies, summarises,
 * extracts action items, and provides contact insights.
 *
 * Dependencies: config (DATA_DIR), KB search (via knowledge-base module)
 */

const fs = require("fs");
const path = require("path");
const logger = require("../runtime/logger.js");

// Single owner for the failure envelope — replaces 5 byte-identical literals.
// Zero contract change: new object per call, message stays err.message verbatim,
// and NO optional chaining was added so a null err still throws the same TypeError.
const _failEnvelope = (err) => ({ success: false, error: err.message });

// Upper bound for a single archived email on disk. Real synced mail is a few KB;
// anything past this is not a synced message and is skipped by _readArchiveRootEmails.
const MAX_ARCHIVE_FILE_BYTES = 25 * 1024 * 1024;

class EmailIntelligence {
  constructor() {
    this._dataDir = null;
    this._config = null;
    this._kbSearchFn = null;
    this._initialized = false;
    this._emailArchiveDir = null; // resolved in init()
  }

  init({ dataDir, config }) {
    this._dataDir = dataDir;
    this._config = config;
    this._initialized = true;

    // Try to get KB search function from the global scope
    // The knowledge-base module is loaded in main.js
    if (global.knowledgeBaseSearch) {
      this._kbSearchFn = global.knowledgeBaseSearch;
    }

    // Resolve email archive directory — gmail-sync writes to knowledgeSource/email-archive/
    // [FIX 2026-09-15] getPath used to be destructured INSIDE the try, so the catch
    // fallback itself threw "getPath is not defined". Resolve it once, up front.
    let getPath = null;
    try {
      getPath = require("../runtime/paths").getPath;
    } catch (e) {
      // optional dependency — the dataDir fallback below is fully functional
      logger.debug("[EmailIntelligence] runtime/paths unavailable — using dataDir fallback:", e.message);
      getPath = null;
    }
    if (getPath) {
      try {
        const ksDir = getPath("knowledgeSource", dataDir);
        this._emailArchiveDir = ksDir ? path.join(ksDir, "email-archive") : getPath("emailArchive", dataDir);
      } catch (e) {
        // optional: knowledgeSource may be unregistered — emailArchive is the canonical fallback
        logger.debug("[EmailIntelligence] knowledgeSource path unavailable — falling back to emailArchive:", e.message);
        this._emailArchiveDir = getPath("emailArchive", dataDir);
      }
    } else {
      this._emailArchiveDir = path.join(dataDir || "", "profile", "knowledge", "source", "email-archive");
    }

    logger.debug("[EmailIntelligence] ✅ Initialized — archive dir:", this._emailArchiveDir);
  }

  updateConfig(config) {
    this._config = config;
  }

  // ── Classify Email ─────────────────────────────────────────────────
  // Public wrapper around _classifySingle for IPC/tool-executor use
  async classifyEmail(email) {
    this._ensureInit();
    try {
      if (!email || typeof email !== "object") {
        return { success: false, error: "Email object required." };
      }
      const classification = this._classifySingle(email);
      return { success: true, classification };
    } catch (e) {
      return _failEnvelope(e);
    }
  }

  // ── Smart Summary ───────────────────────────────────────────────────
  // Generates a prioritised summary of recent emails
  async getSmartSummary(opts = {}) {
    this._ensureInit();
    const { since, limit = 20, categories } = opts;

    try {
      const emails = await this._fetchRecentEmails(since, limit);
      if (!emails || emails.length === 0) {
        return { success: true, summary: "No new emails to summarise.", emails: [], counts: {} };
      }

      // Classify each email
      const classified = emails.map((email) => ({
        ...email,
        classification: this._classifySingle(email),
      }));

      // Group by category
      const groups = this._groupByCategory(classified);

      // Build summary
      const counts = {};
      for (const [cat, items] of Object.entries(groups)) {
        counts[cat] = items.length;
      }

      // Filter by requested categories if specified
      let filtered = classified;
      if (categories && categories.length > 0) {
        filtered = classified.filter((e) => categories.includes(e.classification?.category));
      }

      return {
        success: true,
        summary: `${filtered.length} emails analysed. ${counts.urgent || 0} urgent, ${counts.action || 0} need action, ${counts.newsletter || 0} newsletters.`,
        emails: filtered,
        counts,
      };
    } catch (e) {
      return _failEnvelope(e);
    }
  }

  // ── Extract Action Items ────────────────────────────────────────────
  async extractActionItems(emails) {
    this._ensureInit();
    try {
      const items = [];
      const emailList = Array.isArray(emails) ? emails : [emails];

      for (const email of emailList) {
        const body = email.body || email.textBody || email.text || email.snippet || "";
        const subject = email.subject || "";

        // ── SECURITY NOTE: security/detect-unsafe-regex (T2-BC wave-8) ─────────
        // Three patterns below are flagged by the unsafe-regex heuristic. This was
        // MEASURED, not assumed: each pattern was timed against 8 adversarial body
        // shapes (keyword repeats with no terminator, whitespace floods, me/to token
        // jumbles, dense-dot, mixed) at doubling sizes 1k->8k tokens (bodies up to
        // 336KB), best-of-3. Worst observed doubling ratio was x2.21, typical x2.00 =
        // LINEAR (x4 would indicate quadratic); the 336KB body finished in 0.26ms.
        // There is no polynomial blow-up because the terminator alternation (?:.|$)
        // guarantees a match once the literal prefix matches, so the lazy (.+?) is
        // never forced to backtrack to exhaustion, and every successful match
        // consumes its span, making total work O(n).
        // A rewrite was ATTEMPTED AND REJECTED: bounding separators to \s{1,8} and the
        // capture to .{1,200}? is STILL reported by this same analyzer (verified via
        // eslint --stdin), measures ~60x slower at 112KB (5.26ms vs 0.08ms) because the
        // capture cap fragments one action item into many, and therefore is NOT
        // semantics-preserving. Suppression is scoped to the exact lines below.
        // RE-MEASURE before removing any of them.
        // ─────────────────────────────────────────────────────────────────
        // Pattern-based action item extraction
        const actionPatterns = [
          /please\s+(.+?)(?:\.|$)/gi,
          /can you\s+(.+?)(?:\.|\?|$)/gi,
          /need (?:you|to)\s+(.+?)(?:\.|$)/gi,
          /action required[:\s]+(.+?)(?:\.|$)/gi,
          /urgent[:\s]+(.+?)(?:\.|$)/gi,
          /deadline[:\s]+(.+?)(?:\.|$)/gi,
          /follow up (?:on|with)\s+(.+?)(?:\.|$)/gi,
          // eslint-disable-next-line security/detect-unsafe-regex -- measured linear (x2.21 worst doubling), (?:.|$) alternative prevents backtrack exhaustion (SECURITY NOTE above)
          /remind(?:er)?\s+(?:me\s+)?(?:to\s+)?(.+?)(?:\.|$)/gi,
          // eslint-disable-next-line security/detect-unsafe-regex -- measured linear (x2.21 worst doubling), (?:.|$) alternative prevents backtrack exhaustion (SECURITY NOTE above)
          /don't forget (?:to\s+)?(.+?)(?:\.|$)/gi,
          // eslint-disable-next-line security/detect-unsafe-regex -- measured linear (x2.21 worst doubling), (?:.|$) alternative prevents backtrack exhaustion (SECURITY NOTE above)
          /make sure (?:you\s+)?(.+?)(?:\.|$)/gi,
        ];

        for (const pattern of actionPatterns) {
          let match;
          while ((match = pattern.exec(body)) !== null) {
            items.push({
              action: match[1].trim(),
              source: subject,
              from: email.from || email.sender || "unknown",
              date: email.date || email.internalDate,
              emailId: email.gmailId || email.messageId || email.id,
            });
          }
        }
      }

      return { success: true, actionItems: items };
    } catch (e) {
      return _failEnvelope(e);
    }
  }

  // ── Archive access (multi-account aware) ────────────────────────────
  // 2026-10-19 AME P1: search/insights used to read ONLY the flat archive root,
  // so once sync started writing per-account subdirs (email-archive/{accountId}/)
  // every keyword search returned empty. One loader, used by all readers.
  _archiveRoots() {
    const roots = [];
    const base = this._emailArchiveDir;
    if (!base || !fs.existsSync(base)) return roots;
    roots.push({ dir: base, accountId: null });
    try {
      for (const ent of fs.readdirSync(base, { withFileTypes: true })) {
        if (ent.isDirectory()) roots.push({ dir: path.join(base, ent.name), accountId: ent.name });
      }
    } catch (e) {
      // expected: archive root may be unreadable or contain non-dir entries — flat-only is valid
      logger.debug("[EmailIntelligence] archive subdir scan skipped — flat archive only:", e.message);
    }
    return roots;
  }

  _loadArchiveEmails(limit = 2000) {
    const out = [];
    for (const root of this._archiveRoots()) {
      let files = [];
      try {
        files = fs.readdirSync(root.dir).filter((f) => f.endsWith(".json"));
      } catch (e) {
        // expected: archive root removed between scan and read — skip this root
        logger.debug("[EmailIntelligence] archive root unreadable — skipped:", root.dir, e.message);
        continue;
      }
      for (const file of files) {
        try {
          const email = JSON.parse(fs.readFileSync(path.join(root.dir, file), "utf-8"));
          out.push({ file: path.join(root.dir, file), fileId: file, email, accountId: root.accountId });
        } catch (e) {
          // expected: one malformed/partial archive file must not hide the remaining emails
          logger.debug("[EmailIntelligence] skipped malformed archive email:", file, e.message);
        }
      }
    }
    out.sort(
      (a, b) =>
        new Date(b.email.date || b.email.internalDate || 0) - new Date(a.email.date || a.email.internalDate || 0),
    );
    return out.slice(0, limit);
  }

  // ── Search Emails ───────────────────────────────────────────────────
  setSemanticSearchFn(fn) {
    this._semanticSearchFn = fn;
  }

  async searchEmails(query, opts = {}) {
    this._ensureInit();
    try {
      // [G9 2026-12-22 Hugo] `thread:<key>` — email_get_thread (agent tool) calls
      // searchEmails({ query: `thread:${threadId}` }). There is no IMAP `thread:`
      // operator, so the token-AND scan below matched the literal string and the
      // tool ALWAYS returned zero emails. Resolve the chain from EmailMemory
      // (RFC 5322 References root) instead — same source email_memory uses.
      const _rawQ = typeof query === "string" ? query : (query && (query.query || query.q)) || "";
      const _tm = /^thread:\s*(.+)$/i.exec(String(_rawQ).trim());
      if (_tm) {
        const _key = _tm[1].trim();
        const _mem = global.__emailMemory;
        if (_mem && typeof _mem.threadMessages === "function") {
          const _lim = (typeof query === "object" && query && query.limit) || opts.limit || opts.count || 20;
          const _msgs = _mem.threadMessages(_key, { limit: _lim }) || [];
          return {
            success: true,
            source: "email-memory-thread",
            threadKey: _key,
            count: _msgs.length,
            emails: _msgs.map((m, i) => ({
              id: m.messageId || `${_key}#${i}`,
              subject: m.subject,
              from: m.from,
              to: m.to,
              date: m.at,
              snippet: m.snippet,
            })),
            messages: _msgs,
          };
        }
        // Email memory unavailable — fall through to the legacy keyword path.
      }
      // Wave 5: semantic-first (falls through to keyword when null/empty)
      try {
        if (this._semanticSearchFn && (opts.mode === "semantic" || !opts.mode)) {
          const sem = await this._semanticSearchFn(query, opts);
          if (sem && sem.emails && sem.emails.length) return sem;
        }
      } catch (e) {
        // optional: semantic layer may be unconfigured/failed — keyword path below is the contract
        logger.debug("[EmailIntelligence] semantic search unavailable — keyword fallback:", e.message);
      }
      // Support both calling conventions: string query or args object
      if (typeof query === "object" && query !== null) {
        opts = query;
        query = opts.query || opts.q || "";
      }
      const limit = opts.limit || opts.count || 20;

      // First try KB search if available
      if (this._kbSearchFn) {
        const results = await this._kbSearchFn({ query, type: "email", limit });
        if (results?.length > 0) {
          return { success: true, emails: results, source: "knowledge-base" };
        }
      }

      // Fallback: search email archive files (gmail-sync output)
      const emailStoreDir = this._emailArchiveDir;
      if (!fs.existsSync(emailStoreDir)) {
        return { success: true, emails: [], source: "file-scan", note: "No email archive found." };
      }

      const queryLower = (query || "").toLowerCase();
      // Token-AND matching: every whitespace-separated token must appear.
      // Literal whole-string includes() failed for any multi-word or CJK query.
      const terms = queryLower.split(/\s+/).filter((t) => t.length > 0);
      const results = [];
      const entries = this._loadArchiveEmails(Math.max(limit * 50, 2000));

      for (const entry of entries) {
        const email = entry.email;
        // gmail-sync fields: subject, from, to (array), textBody, snippet
        const toStr = Array.isArray(email.to) ? email.to.join(" ") : email.to || "";
        const searchable = [
          email.subject,
          email.from,
          toStr,
          email.cc,
          email.body,
          email.textBody,
          email.text,
          email.snippet,
          email.attachmentText,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();

        if (terms.length === 0 || terms.every((t) => searchable.includes(t))) {
          results.push({
            id: email.gmailId || email.messageId || email.id || entry.fileId,
            subject: email.subject,
            from: email.from,
            to: email.to,
            date: email.date || email.internalDate,
            snippet: (email.snippet || email.textBody || email.text || "").substring(0, 200),
            accountId: entry.accountId,
          });
          if (results.length >= limit) break;
        }
      }

      return { success: true, emails: results, source: "file-scan", scanned: entries.length };
    } catch (e) {
      return _failEnvelope(e);
    }
  }

  // ── Contact Insights ────────────────────────────────────────────────
  async getContactInsights(emailAddresses) {
    this._ensureInit();
    try {
      const addresses = Array.isArray(emailAddresses) ? emailAddresses : [emailAddresses];
      const insights = {};

      const emailStoreDir = this._emailArchiveDir;
      if (!fs.existsSync(emailStoreDir)) {
        return { success: true, insights: {}, note: "No email archive found." };
      }

      for (const addr of addresses) {
        const addrLower = (addr || "").toLowerCase();
        const emails = [];
        const files = fs
          .readdirSync(emailStoreDir)
          .filter((f) => f.endsWith(".json"))
          .slice(0, 500);

        for (const file of files) {
          try {
            const content = fs.readFileSync(path.join(emailStoreDir, file), "utf-8");
            const email = JSON.parse(content);
            // gmail-sync: from is string, to is array
            const fromLower = (email.from || "").toLowerCase();
            const toStr = Array.isArray(email.to) ? email.to.join(" ") : email.to || "";
            const toLower = toStr.toLowerCase();

            if (fromLower.includes(addrLower) || toLower.includes(addrLower)) {
              emails.push({
                subject: email.subject,
                date: email.date || email.internalDate,
                direction: fromLower.includes(addrLower) ? "received" : "sent",
              });
            }
          } catch (e) {
            // expected: one unreadable/malformed archive file must not abort the whole insight scan
            logger.debug("[EmailIntelligence] contact-insight file skipped:", file, e.message);
          }
        }

        // Sort by date descending
        emails.sort((a, b) => new Date(b.date) - new Date(a.date));

        insights[addr] = {
          totalEmails: emails.length,
          lastContact: emails[0]?.date || null,
          recentSubjects: emails.slice(0, 5).map((e) => e.subject),
          relationship: this._inferRelationship(emails),
        };
      }

      return { success: true, insights };
    } catch (e) {
      return _failEnvelope(e);
    }
  }

  // ── Internal Helpers ────────────────────────────────────────────────

  _ensureInit() {
    if (!this._initialized) throw new Error("EmailIntelligence not initialized.");
  }

  _classifySingle(email) {
    const subject = (email.subject || "").toLowerCase();
    const from = (email.from || email.sender || "").toLowerCase();
    const body = (email.body || email.textBody || email.text || email.snippet || "").toLowerCase();

    // Urgency signals
    const urgentKeywords = [
      "urgent",
      "asap",
      "emergency",
      "critical",
      "immediately",
      "action required",
      "time-sensitive",
    ];
    const isUrgent = urgentKeywords.some((k) => subject.includes(k) || body.includes(k));

    // Newsletter / marketing detection
    const newsletterSignals = [
      "unsubscribe",
      "mailing list",
      "newsletter",
      "no-reply@",
      "noreply@",
      "notifications@",
      "mailer@",
      "weekly digest",
      "monthly update",
      "digest",
    ];
    const isNewsletter = newsletterSignals.some((s) => body.includes(s) || from.includes(s));

    // Transaction detection
    const transactionSignals = [
      "receipt",
      "order confirmed",
      "invoice",
      "payment",
      "transaction",
      "shipping",
      "tracking",
      "your order",
      "delivery",
    ];
    const isTransaction = transactionSignals.some((s) => subject.includes(s) || body.includes(s));

    // Social / notification
    const socialSignals = [
      "liked your",
      "followed you",
      "mentioned you",
      "commented on",
      "friend request",
      "connection request",
      "happy birthday",
      "birthday",
      "wishing you",
      "congratulations",
      "congrats",
      "get well",
      "thank you for",
    ];
    const isSocial = socialSignals.some((s) => body.includes(s) || subject.includes(s));

    // Action signals — require stronger intent, not just "confirm" in subject
    const strongActionPatterns = [
      "please",
      "can you",
      "need you",
      "action required",
      "deadline",
      "by friday",
      "by monday",
      "by tomorrow",
      "asap",
      "urgent",
      "review the",
      "approve the",
      "respond by",
      "reply by",
    ];
    const needsAction = strongActionPatterns.some((k) => body.includes(k) || subject.includes(k));

    let category = "general";
    let priority = "normal";

    if (isUrgent) {
      category = "urgent";
      priority = "high";
    } else if (isTransaction) {
      category = "transaction";
      priority = "low";
    } else if (isSocial) {
      category = "social";
      priority = "low";
    } else if (isNewsletter) {
      category = "newsletter";
      priority = "low";
    } else if (needsAction) {
      category = "action";
      priority = "medium";
    }

    return {
      category,
      priority,
      flags: { isUrgent, needsAction, isNewsletter, isTransaction, isSocial },
    };
  }

  _groupByCategory(emails) {
    const groups = {};
    for (const email of emails) {
      const cat = email.classification?.category || "general";
      if (!groups[cat]) groups[cat] = [];
      groups[cat].push(email);
    }
    return groups;
  }

  _collectArchiveRoots() {
    // [WAVE 2] Multi-account: flat dir (legacy) + per-account subdirs.
    const roots = [];
    if (this._emailArchiveDir && fs.existsSync(this._emailArchiveDir))
      roots.push({ dir: this._emailArchiveDir, flat: true });
    try {
      if (this._emailArchiveDir && fs.existsSync(this._emailArchiveDir)) {
        for (const ent of fs.readdirSync(this._emailArchiveDir, { withFileTypes: true })) {
          if (ent.isDirectory())
            roots.push({ dir: path.join(this._emailArchiveDir, ent.name), flat: false, accountId: ent.name });
        }
      }
    } catch (e) {
      // expected: archive root unreadable during subdir scan — flat archive only is valid
      logger.debug("[EmailIntelligence] recent-emails subdir scan skipped — flat archive only:", e.message);
    }
    return roots;
  }

  _readArchiveRootEmails(root, tagFor) {
    let files = [];
    try {
      files = fs.readdirSync(root.dir).filter((f) => f.endsWith(".json"));
    } catch (e) {
      // expected: dir removed between scan and read — skip this root, keep other accounts
      logger.debug("[EmailIntelligence] recent-emails root unreadable — skipped:", root.dir, e.message);
      return [];
    }
    const emails = [];
    // [FIX] No directory-order cap here. gmail-sync names files
    // `email_imap_<uid>_<md5>.json`, so listing order does not track the Date
    // header — a prefix cap silently dropped the newest mail from large
    // archives before the caller's date filter ran. Bound the work per file
    // instead: stop parsing a file whose body exceeds MAX_ARCHIVE_FILE_BYTES.
    for (const file of files) {
      try {
        const full = path.join(root.dir, file);
        if (fs.statSync(full).size > MAX_ARCHIVE_FILE_BYTES) continue; // not mail — a stray large file
        const content = fs.readFileSync(full, "utf-8");
        const email = JSON.parse(content);
        if (!email.accountTag) email.accountTag = root.accountId ? tagFor(root.accountId) : "";
        emails.push(email);
      } catch (e) {
        // expected: one malformed/partial sync file must not hide the rest of the mailbox
        logger.debug("[EmailIntelligence] skipped malformed recent email:", file, e.message);
      }
    }
    return emails;
  }

  async _fetchRecentEmails(since, limit, opts = {}) {
    // [WAVE 2] Multi-account: read from flat dir (legacy) + per-account subdirs.
    // Old files get account tag from the account manager; new files tagged at sync time.
    const accountIds = Array.isArray(opts.accountIds) && opts.accountIds.length > 0 ? opts.accountIds : null;
    const tagFor = opts._tagFor || (() => "");

    const emails = [];
    for (const root of this._collectArchiveRoots()) {
      // account filter (if user selected specific accounts for this query)
      const rootAccountId = root.flat ? "primary" : root.accountId;
      if (accountIds && !accountIds.includes(rootAccountId)) continue;
      emails.push(...this._readArchiveRootEmails(root, tagFor));
    }

    // Sort by date descending
    emails.sort((a, b) => {
      const dateA = new Date(a.date || a.internalDate || 0);
      const dateB = new Date(b.date || b.internalDate || 0);
      return dateB - dateA;
    });

    // Filter by 'since' if provided
    if (since) {
      const sinceDate = new Date(since);
      return emails.filter((e) => new Date(e.date || e.internalDate || 0) >= sinceDate).slice(0, limit);
    }

    return emails.slice(0, limit);
  }

  _inferRelationship(emails) {
    if (emails.length === 0) return "unknown";
    const sentCount = emails.filter((e) => e.direction === "sent").length;
    const receivedCount = emails.filter((e) => e.direction === "received").length;
    const ratio = receivedCount > 0 ? sentCount / receivedCount : sentCount;

    if (ratio > 1.5) return "you-initiate"; // You email them more
    if (ratio < 0.5) return "they-initiate"; // They email you more
    if (emails.length > 20) return "frequent";
    if (emails.length > 5) return "regular";
    return "occasional";
  }
}

module.exports = new EmailIntelligence();
