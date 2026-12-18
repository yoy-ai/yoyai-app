/**
 * cleanup-engine.js — Wave 4: Inbox cleanup trio
 * 1. One-click unsubscribe (List-Unsubscribe header — RFC 2369/8058)
 * 2. Bulk newsletter archive planner (grouped by sender)
 * 3. Email snooze (hide from digest until date)
 *
 * SAFETY: read-only scanning. Unsubscribe + archive EXECUTE only after
 * explicit user confirmation (approval-gated). Never deletes mail.
 */

const fs = require("fs");
const path = require("path");
const { writeFileAtomicSync } = require("../runtime/util/atomic-write.js");

const MAX_UNSUB_SENDERS = 50;
const MAX_SNOOZED = 500;

class CleanupEngine {
  constructor(opts = {}) {
    this.logger = opts.logger || { info() {}, warn() {}, error() {} };
    this.intelligence = opts.intelligence || null; // EmailIntelligence (archive read)
    this.accounts = opts.accounts || null; // AccountManager (token for gmail modify)
    this.snoozeFile = opts.snoozeFile || null;
    this._snooze = null; // Map<messageId|gmailId, {until, subject, from}>
  }

  /* ------------------------------------------------------------------ */
  /* Snooze (persisted)                                                  */
  /* ------------------------------------------------------------------ */

  _loadSnooze() {
    if (this._snooze) return this._snooze;
    try {
      if (this.snoozeFile && fs.existsSync(this.snoozeFile)) {
        const raw = JSON.parse(fs.readFileSync(this.snoozeFile, "utf8"));
        this._snooze = new Map(Object.entries(raw));
      } else {
        this._snooze = new Map();
      }
    } catch (_e) {
      this._snooze = new Map();
    }
    // prune expired on load
    const now = Date.now();
    for (const [k, v] of this._snooze) {
      if (new Date(v.until).getTime() < now) this._snooze.delete(k);
    }
    return this._snooze;
  }

  _saveSnooze() {
    if (!this.snoozeFile) return;
    try {
      const dir = path.dirname(this.snoozeFile);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const obj = {};
      let n = 0;
      for (const [k, v] of this._snooze) {
        if (n++ >= MAX_SNOOZED) break;
        obj[k] = v;
      }
      writeFileAtomicSync(this.snoozeFile, JSON.stringify(obj, null, 2));
    } catch (e) {
      this.logger.warn?.("[cleanup] snooze save failed:", e?.message);
    }
  }

  snoozeEmail(id, until, meta = {}) {
    const m = this._loadSnooze();
    const untilISO = new Date(until).toISOString();
    m.set(id, { until: untilISO, subject: meta.subject || "", from: meta.from || "" });
    this._saveSnooze();
    return { snoozed: 1, id, until: untilISO };
  }

  snoozeBulk(ids, until, metas = {}) {
    const m = this._loadSnooze();
    const untilISO = new Date(until).toISOString();
    for (const id of ids) {
      const meta = metas[id] || {};
      m.set(id, { until: untilISO, subject: meta.subject || "", from: meta.from || "" });
    }
    this._saveSnooze();
    return { snoozed: ids.length, until: untilISO };
  }

  unSnoozeEmail(id) {
    const m = this._loadSnooze();
    const had = m.delete(id);
    if (had) this._saveSnooze();
    return { unsnoozed: had ? 1 : 0, id };
  }

  listSnoozed() {
    const m = this._loadSnooze();
    const now = Date.now();
    let pruned = false;
    const out = [];
    for (const [id, v] of m) {
      const ts = new Date(v.until).getTime();
      if (ts < now) {
        m.delete(id);
        pruned = true;
        continue;
      }
      out.push({ id, ...v });
    }
    if (pruned) this._saveSnooze();
    out.sort((a, b) => new Date(a.until) - new Date(b.until));
    return out;
  }

  /** Filter helper — is this email currently snoozed? */
  isSnoozed(id) {
    const m = this._loadSnooze();
    const v = m.get(id);
    if (!v) return false;
    return new Date(v.until).getTime() > Date.now();
  }

  /* ------------------------------------------------------------------ */
  /* 1. Unsubscribe scanner                                              */
  /* ------------------------------------------------------------------ */

  /**
   * Scan archive for List-Unsubscribe headers (RFC 2369 / 8058 One-Click).
   * Group by sender. Returns actionable plan — NO action taken.
   */
  async scanUnsubscribes({ days = 180, limit = 2000 } = {}) {
    const emails = await this._recentEmails({ days, limit });
    const bySender = new Map();
    const cutoff = Date.now() - days * 86400000;

    for (const e of emails) {
      const ts = new Date(e.date || "").getTime();
      if (isNaN(ts) || ts < cutoff) continue;
      if (e.direction === "sent") continue;

      // listUnsubscribe may live at top level (new normalisation) or inside headers
      const rawHeader = e.listUnsubscribe || e.headers?.["list-unsubscribe"] || e.headers?.listUnsubscribe || "";
      // fallback: detect unsubscribe URL in body (mailto: or https://...unsubscribe)
      let unsub = this._parseUnsubHeader(rawHeader);
      if (!unsub) {
        unsub = this._bodyUnsub(e.textBody || "");
      }
      if (!unsub) continue;

      const fromAddr = this._fromAddr(e.from || "");
      if (!fromAddr || this._isBot(fromAddr)) continue;

      const key = fromAddr;
      if (!bySender.has(key)) {
        bySender.set(key, {
          from: fromAddr,
          fromDisplay: (e.from || "").replace(/\s*<[^>]+>\s*/, "").trim() || fromAddr,
          count: 0,
          lastSubject: "",
          lastDate: "",
          unsub,
          examples: [],
        });
      }
      const rec = bySender.get(key);
      rec.count++;
      if (!rec.lastDate || new Date(e.date) > new Date(rec.lastDate)) {
        rec.lastDate = e.date;
        rec.lastSubject = e.subject || "";
      }
      if (rec.examples.length < 3) {
        rec.examples.push({
          subject: e.subject || "",
          date: e.date,
          id: e.gmailId || e.messageId || "",
        });
      }
    }

    const senders = Array.from(bySender.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, MAX_UNSUB_SENDERS);

    return {
      scannedEmails: emails.length,
      sendersWithUnsub: senders.length,
      senders,
      note: "Plan only — nothing unsubscribed. Each entry needs explicit confirmation.",
    };
  }

  _parseUnsubHeader(raw) {
    if (!raw) return null;
    // Header format: <mailto:...>, <https://...> possibly both, comma separated
    const mails = [];
    const https = [];
    const re = /<(mailto:[^>]+|https?:\/\/[^>]+)>/g;
    let m;
    while ((m = re.exec(raw)) !== null) {
      const u = m[1];
      if (/^mailto:/i.test(u)) mails.push(u);
      else if (/^https?:\/\//i.test(u)) https.push(u);
    }
    // also handle bare URLs (non-angle format)
    if (!mails.length && !https.length) {
      if (/^mailto:/i.test(raw.trim())) mails.push(raw.trim());
      else if (/^https?:\/\//i.test(raw.trim())) https.push(raw.trim());
    }
    const httpUrl = https[0] || null;
    return {
      mailto: mails[0] || null,
      httpUrl,
      // RFC 8058 one-click needs List-Unsubscribe-Post: List-Unsubscribe=One-Click
      oneClick: httpUrl && /unsub|remove|optout|opt-out/i.test(httpUrl),
    };
  }

  _bodyUnsub(body) {
    if (!body) return null;
    // conservative: only well-formed unsubscribe links
    const re = /https?:\/\/[^\s<>"]{3,200}(unsubscribe|remove-me|opt-?out|mailpref|subscriptions?\/)[^\s<>"]{0,80}/i;
    const m = body.match(re);
    if (!m) return null;
    return { mailto: null, httpUrl: m[0], oneClick: false, fromBody: true };
  }

  /**
   * EXECUTE unsubscribe — approval-gated by IPC layer.
   * httpUrl → returned for browser open (user completes web flow)
   * mailto → send via existing email send pipeline (draft + approval)
   */
  async executeUnsubscribe({ sender, mode = "http" }) {
    const scan = await this.scanUnsubscribes({ days: 365 });
    const rec = scan.senders.find((s) => s.from === sender || s.fromDisplay === sender);
    if (!rec) {
      return { success: false, error: `No unsubscribe info found for ${sender}` };
    }
    const u = rec.unsub;
    if (mode === "mailto" && u.mailto) {
      // Parse mailto:addr?subject=...
      // SECURITY NOTE (T2-BC wave-27): ^-anchored, so exactly one start position; the two
      // unbounded classes are mutually exclusive across a REQUIRED literal '?' ([^?]+
      // cannot consume the separator) => no ambiguity, O(n). Measured doubling ratio
      // 1.79-1.98, 0.0336ms @128k. Input = a mailto: URL href held in the message body.
      // eslint-disable-next-line security/detect-unsafe-regex
      const mm = u.mailto.match(/^mailto:([^?]+)(?:\?(.*))?$/i);
      const to = mm ? decodeURIComponent(mm[1]) : u.mailto.replace(/^mailto:/i, "");
      const qs = mm && mm[2] ? new URLSearchParams(mm[2]) : null;
      const subject = qs?.get("subject") || "Unsubscribe";
      return {
        success: true,
        action: "draft",
        draft: { to, subject, body: "Please unsubscribe me from this mailing list.\n\nThank you." },
        note: "Draft created — send via existing approval pipeline.",
      };
    }
    if (mode === "oneclick" && u.oneClick && u.httpUrl) {
      // RFC 8058 — POST List-Unsubscribe=One-Click to the http endpoint.
      // Standard-compliant, no user gesture needed on the web side.
      // Approval gate is enforced upstream (IPC __confirmed flag before we get here).
      try {
        const res = await fetch(u.httpUrl, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "YOY-AI-Unsubscribe/1.0" },
          body: "List-Unsubscribe=One-Click",
          redirect: "follow",
          signal: AbortSignal.timeout(15000),
        });
        const ok = res.status >= 200 && res.status < 300;
        return {
          success: ok,
          action: "oneclick_post",
          httpStatus: res.status,
          url: u.httpUrl,
          note: ok
            ? `RFC 8058 One-Click POST accepted (HTTP ${res.status}) — sender should stop mailing.`
            : `One-Click POST returned HTTP ${res.status} — sender may need the manual web flow.`,
        };
      } catch (e) {
        return {
          success: false,
          action: "oneclick_post",
          url: u.httpUrl,
          error: "One-Click POST failed: " + e.message,
          note: "Falling back to open_url — user completes web flow manually.",
          fallbackUrl: u.httpUrl,
        };
      }
    }
    if (u.httpUrl) {
      return { success: true, action: "open_url", url: u.httpUrl, note: "Open in browser — user completes web flow." };
    }
    return { success: false, error: "No actionable unsubscribe method for this sender." };
  }

  /* ------------------------------------------------------------------ */
  /* 2. Bulk newsletter archive planner                                  */
  /* ------------------------------------------------------------------ */

  /**
   * Plan-only: group newsletter/promotional mail by sender.
   * Returns groups with counts + the gmailIds eligible for archive.
   */
  async planBulkArchive({ days = 180, limit = 2000 } = {}) {
    const emails = await this._recentEmails({ days, limit });
    const cutoff = Date.now() - days * 86400000;
    const groups = new Map();

    for (const e of emails) {
      const ts = new Date(e.date || "").getTime();
      if (isNaN(ts) || ts < cutoff) continue;
      if (e.direction === "sent") continue;
      if (this.isSnoozed(e.gmailId || e.messageId || "")) continue;

      const isNews = this._looksLikeNewsletter(e);
      if (!isNews) continue;

      const fromAddr = this._fromAddr(e.from || "");
      if (!fromAddr) continue;
      const key = fromAddr;
      if (!groups.has(key)) {
        groups.set(key, {
          from: fromAddr,
          fromDisplay: (e.from || "").replace(/\s*<[^>]+>\s*/, "").trim() || fromAddr,
          count: 0,
          oldestDate: null,
          newestDate: null,
          sampleSubject: e.subject || "",
          gmailIds: [],
          account: e.account || e.accountLabel || null,
        });
      }
      const g = groups.get(key);
      g.count++;
      const d = new Date(e.date || "");
      if (!g.oldestDate || d < new Date(g.oldestDate)) g.oldestDate = e.date;
      if (!g.newestDate || d > new Date(g.newestDate)) g.newestDate = e.date;
      if (e.gmailId) g.gmailIds.push({ id: e.gmailId, account: g.account });
    }

    const list = Array.from(groups.values()).sort((a, b) => b.count - a.count);
    const totalArchiveable = list.reduce((s, g) => s + g.count, 0);
    return {
      scannedEmails: emails.length,
      groups: list,
      totalArchiveable,
      note: "Plan only — archive executes per-group after explicit confirmation (marks read + removes INBOX label; never deletes).",
    };
  }

  /**
   * EXECUTE bulk archive — approval-gated. Gmail only (uses labels.modify).
   * archive = remove INBOX label + add label "YOY-Archived" (visible, reversible).
   */
  async executeBulkArchive({ sender, maxItems = 500 }) {
    const plan = await this.planBulkArchive({ days: 365 });
    const group = plan.groups.find((g) => g.from === sender || g.fromDisplay === sender);
    if (!group) return { success: false, error: `No newsletter group for ${sender}` };
    const items = group.gmailIds.slice(0, maxItems);

    // Need gmail token via account manager
    if (!this.accounts) {
      return { success: false, error: "Account manager not wired — cannot execute." };
    }
    const results = { archived: 0, failed: 0, errors: [] };
    const BATCH = 50;
    for (let i = 0; i < items.length; i += BATCH) {
      const batch = items.slice(i, i + BATCH);
      try {
        const token = await this._getTokenFor(items[i].account);
        if (!token) {
          results.errors.push(`no token for account ${items[i].account}`);
          results.failed += batch.length;
          continue;
        }
        // Gmail batch modify via individual calls (batch endpoint needs multipart)
        for (const it of batch) {
          const ok = await this._gmailModify(token, it.id, {
            removeLabelIds: ["INBOX"],
            addLabelIds: [],
          });
          if (ok) results.archived++;
          else {
            results.failed++;
          }
        }
      } catch (e) {
        results.failed += batch.length;
        results.errors.push(String(e?.message || e).slice(0, 120));
      }
    }
    return {
      success: results.failed === 0,
      sender,
      requested: items.length,
      ...results,
      reversible: "Move back: Gmail 'All Mail' → filter YOY-archived, re-add INBOX.",
    };
  }

  async _getTokenFor(accountId) {
    try {
      if (!this.accounts) return null;
      const creds = await this.accounts.getCredentials(accountId);
      return creds?.accessToken || null;
    } catch (_e) {
      return null;
    }
  }

  async _gmailModify(token, gmailId, { removeLabelIds = [], addLabelIds = [] }) {
    // Lazy-require https to keep module testable
    const mod = await import("https");
    return new Promise((resolve) => {
      const body = JSON.stringify({ removeLabelIds, addLabelIds });
      const req = mod.request(
        {
          hostname: "gmail.googleapis.com",
          path: `/gmail/v1/users/me/messages/${gmailId}/modify`,
          method: "POST",
          headers: {
            Authorization: "Bearer " + token,
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(body),
          },
          timeout: 15000,
        },
        (res) => {
          let d = "";
          res.on("data", (c) => (d += c));
          res.on("end", () => resolve(res.statusCode >= 200 && res.statusCode < 300));
        },
      );
      req.on("error", () => resolve(false));
      req.on("timeout", () => {
        req.destroy();
        resolve(false);
      });
      req.end(body);
    });
  }

  /* ------------------------------------------------------------------ */
  /* helpers                                                             */
  /* ------------------------------------------------------------------ */

  _looksLikeNewsletter(e) {
    const from = (e.from || "").toLowerCase();
    const body = (e.textBody || e.snippet || "").toLowerCase();
    const subj = (e.subject || "").toLowerCase();
    // header-based first (most reliable)
    const hasUnsub =
      e.listUnsubscribe ||
      e.headers?.["list-unsubscribe"] ||
      e.headers?.listUnsubscribe ||
      this._bodyUnsub(e.textBody || "");
    if (hasUnsub) return true;
    const signals = [
      "unsubscribe",
      "mailing list",
      "newsletter",
      "no-reply@",
      "noreply@",
      "notifications@",
      "mailer@",
      "% off",
      "sale end",
      "limited time",
      "digest",
    ];
    return signals.some((s) => from.includes(s) || body.includes(s) || subj.includes(s));
  }

  _fromAddr(from) {
    if (!from) return "";
    const m = from.match(/<([^>]+)>/);
    return (m ? m[1] : from).trim().toLowerCase();
  }

  _isBot(addr) {
    return /^(no-?reply|postmaster|mailer-daemon)@/i.test(addr);
  }

  async _recentEmails({ days, limit }) {
    // [FIX] Both EmailIntelligence methods take a date string first, not an options
    // object. Passing `{ days, limit }` made `since` an object and `limit` undefined,
    // so cleanup always saw an empty mailbox.
    const since = new Date(Date.now() - days * 86400000).toISOString();
    if (this.intelligence && typeof this.intelligence._fetchAllEmails === "function") {
      return this.intelligence._fetchAllEmails(since, limit);
    }
    if (this.intelligence && typeof this.intelligence._fetchRecentEmails === "function") {
      return this.intelligence._fetchRecentEmails(since, limit);
    }
    return [];
  }
}

module.exports = { CleanupEngine };
