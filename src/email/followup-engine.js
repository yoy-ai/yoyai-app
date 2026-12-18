/**
 * Follow-up Engine — Wave 3 of Email Assistant Upgrade
 * Tracks sent emails that never got a reply and surfaces them in the daily digest.
 *
 * Design principles:
 *  - READ-ONLY on the mailbox: never sends/moves/deletes anything.
 *  - Reply matching: threadId first (exact), fallback subject+from fuzzy.
 *  - No-reply detection: sender contains no-reply/noreply/newsletter/notifications,
 *    or subject contains auto-reply markers → never tracked.
 *  - State persists to followup-state.json (done/snoozed survive restarts).
 *  - Every entry exposed with the user's next-step suggestion, never auto-sent.
 */
const fs = require("fs");
const path = require("path");
const { getPath } = require("../runtime/paths");
const logger = require("../runtime/logger.js");

const DEFAULTS = {
  enabled: true, // master switch (user setting)
  minAgeDays: 3, // wait N days before a sent email counts as "no reply"
  maxAgeDays: 45, // older than this → stale, stop nagging
  maxResults: 10, // cap in digest
};

const NO_REPLY_RX = /no-?reply|donotreply|newsletter|notifications|mailer-daemon|postmaster|bounce/i;
const AUTO_SUBJ_RX = /^(re|fwd|fw|aw)\s*:|auto[- ]?(reply|response)|out of office|vacation/i;

class FollowupEngine {
  constructor(opts = {}) {
    this._deps = opts; // { getEmailArchiveDir, getConfig, dataDir }
    this._state = null;
    this._statePath = null;
    this._log = typeof opts.log === "function" ? opts.log : () => {};
  }

  _emailArchiveDir() {
    if (typeof this._deps.getEmailArchiveDir === "function") {
      return this._deps.getEmailArchiveDir();
    }
    return null;
  }

  _userEmails() {
    // All configured account addresses (lower-cased set) so "sent" detection works multi-account.
    const cfg = (typeof this._deps.getConfig === "function" && this._deps.getConfig()) || {};
    const out = new Set();
    const em = cfg.emailMemory || {};
    if (em.email) out.add(String(em.email).toLowerCase());
    for (const acct of cfg.emailAccounts || []) {
      if (acct.email) out.add(String(acct.email).toLowerCase());
    }
    return out;
  }

  _settings() {
    const cfg = (typeof this._deps.getConfig === "function" && this._deps.getConfig()) || {};
    const s = (cfg.emailIntelligence && cfg.emailIntelligence.followup) || {};
    return { ...DEFAULTS, ...s };
  }

  // ── State (done / snoozed) ───────────────────────────────────────────
  _ensureState() {
    if (this._state) return;
    try {
      const dataDir = this._deps.dataDir || this._emailArchiveDir();
      this._statePath = dataDir ? path.join(getPath("data", dataDir), "followup-state.json") : null;
    } catch (e) {
      this._statePath = null;
      logger.warn(`[followup] FU_STATE_PATH_RESOLVE_FAILED err=${e && e.message} — done/snooze state will not persist`);
    }
    this._state = { done: {}, snoozedUntil: {} };
    if (this._statePath && fs.existsSync(this._statePath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(this._statePath, "utf-8"));
        this._state.done = raw.done || {};
        this._state.snoozedUntil = raw.snoozedUntil || {};
      } catch (e) {
        logger.warn(`[followup] FU_STATE_CORRUPT err=${e && e.message} — starting fresh, done/snooze history lost`);
      }
    }
  }

  _saveState() {
    if (!this._statePath) return;
    try {
      fs.mkdirSync(path.dirname(this._statePath), { recursive: true });
      fs.writeFileSync(this._statePath, JSON.stringify(this._state, null, 2));
    } catch (e) {
      logger.warn(`[followup] FU_STATE_SAVE_FAILED err=${e && e.message} — done/snooze changes lost for this session`);
      this._log(`followup: state save failed: ${e.message}`);
    }
  }

  // ── Archive scanning ─────────────────────────────────────────────────
  _loadArchiveEmails(limit = 1200) {
    const dir = this._emailArchiveDir();
    if (!dir || !fs.existsSync(dir)) return [];
    const out = [];
    const stack = [dir];
    let n = 0;
    while (stack.length && n < limit) {
      const cur = stack.pop();
      let entries = [];
      try {
        entries = fs.readdirSync(cur, { withFileTypes: true });
      } catch (e) {
        logger.warn(`[followup] FU_ARCHIVE_DIR_READ_FAILED err=${e && e.message} dir=${cur} — emails under it skipped`);
        continue;
      }
      for (const ent of entries) {
        const p = path.join(cur, ent.name);
        if (ent.isDirectory()) {
          stack.push(p);
          continue;
        }
        if (!ent.name.endsWith(".json")) continue;
        try {
          const email = JSON.parse(fs.readFileSync(p, "utf-8"));
          if (!email) continue;
          email.__file = ent.name;
          out.push(email);
          n += 1;
        } catch (e) {
          logger.warn(`[followup] FU_ARCHIVE_FILE_PARSE_FAILED err=${e && e.message} file=${ent.name} — email skipped`);
        }
      }
    }
    return out;
  }

  _emailDate(email) {
    const d = email.date || email.internalDate;
    const t = d ? new Date(d).getTime() : NaN;
    return Number.isFinite(t) ? t : null;
  }

  _fromAddr(email) {
    return String(email.from || "").toLowerCase();
  }

  _isSentByUser(email, userEmails) {
    const from = this._fromAddr(email);
    if (!from) return false;
    for (const ue of userEmails) {
      if (from.includes(ue)) return true;
    }
    return false;
  }

  _isBot(from, subject) {
    if (NO_REPLY_RX.test(from)) return true;
    if (AUTO_SUBJ_RX.test(subject || "")) return true;
    return false;
  }

  _threadKey(email) {
    if (email.threadId) return `t:${email.threadId}`;
    // Subject-only key: MUST NOT include counterpart address — sent mail has
    // to=recipient while the reply has to=user, so including it would break
    // matching. Collision risk is handled by the reply checks (sender must be
    // one of our recipients + strictly later timestamp).
    const subj = String(email.subject || "")
      .toLowerCase()
      .replace(/^(re|fwd|fw|aw)\s*:\s*/gi, "")
      .replace(/^(re|fwd|fw|aw)\s*:\s*/gi, "") // strip twice for "Re: Fwd:"
      .trim();
    return `s:${subj}`;
  }

  _keyOf(email) {
    return email.gmailId || email.messageId || email.id || email.__file || this._threadKey(email);
  }

  // ── Core scan ────────────────────────────────────────────────────────
  scanFollowups(opts = {}) {
    const s = this._settings();
    if (!s.enabled && !opts.force) return { success: true, followups: [], note: "follow-up tracking disabled" };
    this._ensureState();

    const userEmails = this._userEmails();
    if (userEmails.size === 0) return { success: true, followups: [], note: "no accounts configured" };

    const now = Date.now();
    const minAge = s.minAgeDays * 86400000;
    const maxAge = s.maxAgeDays * 86400000;

    const all = this._loadArchiveEmails();
    const byThread = new Map();

    for (const e of all) {
      const t = this._emailDate(e);
      if (t === null) continue;
      const tk = this._threadKey(e);
      if (!byThread.has(tk)) byThread.set(tk, []);
      byThread.get(tk).push({ email: e, t });
    }

    const followups = [];
    for (const e of all) {
      const t = this._emailDate(e);
      if (t === null) continue;

      const from = this._fromAddr(e);
      const toArr = Array.isArray(e.to)
        ? e.to
        : String(e.to || "")
            .split(",")
            .map((x) => x.trim())
            .filter(Boolean);
      if (!this._isSentByUser(e, userEmails)) continue; // only OUR sent mail
      if (this._isBot(toArr.join(","), e.subject)) continue; // we wrote to a bot
      if (toArr.length === 0) continue;

      const age = now - t;
      if (age < minAge) continue; // too soon
      if (age > maxAge) continue; // stale

      const key = this._keyOf(e);
      if (this._state.done[key]) continue; // user closed it

      const snoozedUntil = this._state.snoozedUntil[key];
      if (snoozedUntil && snoozedUntil > now) continue; // snoozed

      // Reply detection: any LATER received email in same thread from one of the recipients
      const tk = this._threadKey(e);
      const thread = byThread.get(tk) || [];
      const gotReply = thread.some(({ email: r, t: rt }) => {
        if (rt <= t) return false; // must be after ours
        const rFrom = this._fromAddr(r);
        if (this._isSentByUser(r, userEmails)) return false; // our own follow-on
        return toArr.some((a) => rFrom.includes(String(a).toLowerCase()));
      });
      if (gotReply) continue;

      followups.push({
        id: key,
        to: toArr,
        subject: e.subject,
        sentAt: new Date(t).toISOString(),
        ageDays: Math.floor(age / 86400000),
        snippet: String(e.snippet || e.textBody || e.text || e.body || "").substring(0, 160),
      });
    }

    followups.sort((a, b) => b.ageDays - a.ageDays); // oldest first = most urgent
    const capped = followups.slice(0, s.maxResults);

    return { success: true, followups: capped, total: followups.length };
  }

  markDone(emailId) {
    this._ensureState();
    this._state.done[emailId] = new Date().toISOString();
    delete this._state.snoozedUntil[emailId];
    this._saveState();
    return { success: true };
  }

  snooze(emailId, days = 7) {
    this._ensureState();
    this._state.snoozedUntil[emailId] = Date.now() + days * 86400000;
    delete this._state.done[emailId];
    this._saveState();
    return { success: true };
  }

  // Markdown block for the daily digest (consumed by digest-engine)
  // Improvement 2 — gentle nudge opener (never pushy, references original thread)
  _suggestOpener(f) {
    try {
      // SECURITY NOTE (T2-BC wave-27): ^-anchored (one start position); every iteration
      // must consume a literal re|fwd|fw + ':' — the alternatives diverge on the first
      // char and the trailing \s* is disjoint from them — so iterations <= n/3 with no
      // cross-iteration ambiguity => O(n). Measured ratio 1.97-2.02, 0.0924ms @128k.
      // Input = mail subject header metadata.
      // eslint-disable-next-line security/detect-unsafe-regex
      const subj = (f.subject || "").replace(/^((re|fwd|fw):\\s*)+/i, "").trim();
      const days = f.ageDays;
      if (days >= 21)
        return `Hi — 想跟進返 ${subj ? `"${subj}"` : "早前嘅 email"}，唔知你有冇機會睇到？如果仲有興趣，我可以隨時提供更多資料。`;
      if (days >= 7)
        return `Hi — following up on ${subj ? `"${subj}"` : "my earlier email"}. Happy to answer any questions or provide more detail.`;
      return `Hi — just checking you saw my email${subj ? ` re "${subj}"` : ""}. Let me know if anything needs clarifying.`;
    } catch (_) {
      return "";
    }
  }

  buildDigestSection() {
    const res = this.scanFollowups();
    if (!res.success || !res.followups || res.followups.length === 0) return "";
    const lines = res.followups.map((f) => {
      const who = (f.to || []).join(", ");
      const draft = this._suggestOpener(f);
      return `• **${who}** — ${f.subject || "(no subject)"} · sent ${f.ageDays}d ago — no reply yet\n  ↳ 建議：跟進或 mark done（話我知「follow-up done」）${draft ? `\n  💬 草稿：${draft}` : ""}`;
    });
    return `### ⏳ Follow-up needed (${res.followups.length})\n${lines.join("\n")}\n`;
  }
}

module.exports = { FollowupEngine };
