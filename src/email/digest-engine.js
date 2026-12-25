/**
 * Email Digest Engine — Wave 1 of the Email Assistant Upgrade
 * ------------------------------------------------------------
 * Proactive daily briefing: at user-configured time, pulls the latest
 * emails through EmailIntelligence.getSmartSummary(), shapes a
 * human-readable briefing (business-first, action items, new-leads),
 * and pushes it to the chatroom + daily log.
 *
 * Design rules:
 *  - Read-only over the mailbox. Never moves/deletes/sends anything.
 *  - All config under config.json `emailDigest` (created on first save).
 *  - Failure of any layer degrades gracefully — digest never crashes boot.
 *  - [FIX 2026-11-08 C772] Fired-slot de-dup is now persisted AND shared across
 *    app instances (email-digest-fired.json in os.tmpdir()). Previously the
 *    key lived only in memory (`_lastFiredKey`), so an app restart — or the
 *    known dual-Electron-instance setup on this machine — could re-fire the
 *    same slot (duplicate briefing). Write failures degrade to the old
 *    in-memory behavior; the digest never crashes boot.
 */

// loadConfig/saveConfig injected via constructor deps (matches email-handlers pattern)

const DAY_MS = 24 * 60 * 60 * 1000;
// 2026-12-21: missed-slot catch-up window. A slot whose minute passed while the app was
// asleep (lid closed) or the 60s timer drifted used to be lost for the WHOLE day; a slot
// now stays due for up to this many minutes after its own time. The dedup key is still
// the slot's own key, so a slot can never fire twice.
const CATCHUP_MIN = 120;
const FREQUENCIES = ["four", "three", "twice", "daily", "custom", "weekly", "off"];

// Default proactive check times (2026-12-19): 4× a day — 08:00 / 12:00 / 16:00 / 20:00.
// A preset only says HOW MANY slots; `times` (sorted HH:MM list) says WHEN.
const SCHEDULE_PRESETS = {
  four: ["08:00", "12:00", "16:00", "20:00"],
  three: ["08:00", "12:00", "20:00"],
  twice: ["08:00", "20:00"],
};

// [FIX 2026-11-08 C772] Cross-restart + cross-instance de-dup store.
const FIRED_STORE_PATH = require("path").join(require("os").tmpdir(), "email-digest-fired.json");

// 2026-12-19: cross-digest per-email de-dup store. The fired-slot key only stops the
// SAME slot firing twice; the 24h lookback still re-listed emails the earlier slot
// already reported (08:00 digest re-appearing in 12:00). Boss rule: only new items.
// Persisted + shared across instances, same pattern as the fired-slot store.
const REPORTED_STORE_PATH = require("path").join(require("os").tmpdir(), "email-digest-reported.json");

const DEFAULTS = {
  enabled: true,
  frequency: "four", // four | three | twice | daily | custom | weekly | off
  timeOfDay: "08:00", // "HH:MM" 24h local — daily/weekly + legacy configs
  secondTimeOfDay: "12:00", // legacy (pre-2026-12 `twice` configs)
  times: ["08:00", "12:00", "16:00", "20:00"], // canonical slot list (custom + presets)
  maxEmails: 20,
  lookbackHours: 24,
  language: "auto", // auto | en | zh-HK | zh-CN | ...
  includeNewsletters: false,
  vipSenders: [], // ["jack@deicorp.com", ...] — always pinned
  mutedSenders: [], // never shown
  actionSensitivity: "medium", // high | medium | low
  pushToChat: true,
};

// Single owner for this file's best-effort swallows. ROOT CAUSE: six copies of
// one `if (global.YOY_DEBUG) console.warn(...)` line, every one printing the
// identical "[catch][digest]" prefix and nothing else — so a degraded layer
// (corrupt fired-store, dead follow-up pass, a throwing listener, a failed
// daily-log append) logged a line that could NOT be traced to the site that
// swallowed it. One owner = one bound (80) + one label per call site, still
// warn-once-per-site, un-gated 2026-11-17 (census: debug-gated reporter = prod
// swallow). Counter keeps the bound machine-readable: further failures per site
// are counted, not logged — same discipline as atomic-write _noteFailure.
const _swallowOnceSeen = new Set();
let _swallowOnceCount = 0;
function _swallowOnce(site, err) {
  _swallowOnceCount++;
  if (_swallowOnceSeen.has(site)) return;
  _swallowOnceSeen.add(site);
  const detail = err && err.message ? err.message : String(err);
  console.warn(
    "[catch][digest] " + site + ": " + detail.slice(0, 80) + " (warned once per site; further failures counted)",
  );
}

class DigestEngine {
  // listAccounts: optional () => [{ id, email, enabled }] — the connected email accounts.
  // When supplied and it reports zero enabled accounts, the digest is skipped: pushing
  // "no new emails" would read as "mailbox checked and empty", which was never verified.
  // When it is missing, throws, or returns a non-array, the account state is UNKNOWN, which
  // is skipped too: an unverified "no new emails" must never reach chat (launch-backlog row 195).
  constructor({ emailIntelligence, logger, loadConfig, saveConfig, followupEngine, listAccounts, calendar }) {
    this._intel = emailIntelligence;
    this._followup = followupEngine || null; // Wave 3 — optional, degrades gracefully
    this._calendar = calendar || null; // 2026-12-19 — optional today-schedule section, degrades gracefully
    this._log = logger || { info: () => {}, warn: () => {}, error: () => {} };
    this._loadConfig = loadConfig;
    this._saveConfig = saveConfig;
    this._listAccounts = typeof listAccounts === "function" ? listAccounts : null;
    this._timer = null;
    this._lastFiredKey = null; // "2026-10-12T08:00" de-dup per slot (memory fallback)
    this._firedStorePath = null; // [C772] override for tests; default = FIRED_STORE_PATH
    this._reportedStorePath = null; // 2026-12-19 override for tests; default = REPORTED_STORE_PATH
    this._listeners = new Set(); // fn(digestText, payload)
  }

  // Connected (enabled) accounts. An UNKNOWN account state (no source / source threw /
  // non-array) comes back as an empty list on purpose: unverified must never be reported
  // as "mailbox checked, no new emails".
  _connectedAccounts() {
    if (!this._listAccounts) return [];
    try {
      const list = this._listAccounts();
      if (!Array.isArray(list)) return [];
      return list.filter((a) => a && a.enabled !== false);
    } catch (e) {
      _swallowOnce("accounts-source", e);
      return [];
    }
  }

  // ── Settings ────────────────────────────────────────────────────
  getSettings() {
    try {
      const cfg = this._loadConfig();
      const stored = cfg.emailDigest || {};
      return { ...DEFAULTS, ...stored };
    } catch (e) {
      return { ...DEFAULTS };
    }
  }

  saveSettings(partial) {
    const current = this.getSettings();
    const next = { ...current, ...partial };
    if (!FREQUENCIES.includes(next.frequency)) next.frequency = DEFAULTS.frequency;
    if (!/^\d{2}:\d{2}$/.test(next.timeOfDay)) next.timeOfDay = DEFAULTS.timeOfDay;
    // `times` is the single source of truth for WHEN the briefing fires.
    const _validTime = (t) => /^\d{2}:\d{2}$/.test(String(t || ""));
    next.times = Array.from(new Set((Array.isArray(next.times) ? next.times : []).filter(_validTime)))
      .sort()
      .slice(0, 8);
    const _preset = SCHEDULE_PRESETS[next.frequency];
    if (_preset && next.times.length !== _preset.length) next.times = _preset.slice();
    if (next.frequency === "custom" && !next.times.length) next.frequency = DEFAULTS.frequency;
    if (next.frequency === "weekly" && !next.times.length) next.times = [next.timeOfDay];
    if (!next.times.length) next.times = DEFAULTS.times.slice();
    next.maxEmails = Math.min(Math.max(parseInt(next.maxEmails) || 20, 5), 50);
    const cfg = this._loadConfig();
    cfg.emailDigest = next;
    this._saveConfig(cfg);
    this._reschedule();
    return next;
  }

  // Effective slot list for the given settings.
  // Presets say HOW MANY slots; `times` says WHEN. A legacy config (timeOfDay /
  // secondTimeOfDay only, no `times`) resolves to the same clock times as before.
  _slotTimes(s) {
    if (!s.enabled || s.frequency === "off") return [];
    const _validTime = (t) => /^\d{2}:\d{2}$/.test(String(t || ""));
    const arr = Array.from(new Set((Array.isArray(s.times) ? s.times : []).filter(_validTime))).sort();
    const preset = SCHEDULE_PRESETS[s.frequency];
    if (s.frequency === "custom") return arr;
    if (preset && arr.length === preset.length) return arr;
    const t1 = _validTime(s.timeOfDay) ? s.timeOfDay : DEFAULTS.timeOfDay;
    const t2 = _validTime(s.secondTimeOfDay) ? s.secondTimeOfDay : DEFAULTS.secondTimeOfDay;
    if (s.frequency === "twice") return Array.from(new Set([t1, t2])).sort();
    if (preset) return preset.slice();
    return [t1];
  }

  // ── Scheduling ──────────────────────────────────────────────────
  start() {
    this._reschedule();
  }

  stop() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
  }

  _reschedule() {
    this.stop();
    const s = this.getSettings();
    if (!s.enabled || s.frequency === "off") return;
    this._timer = setInterval(() => this._tick(), 60 * 1000); // check every minute
    this._log.info && this._log.info("[EmailDigest] armed — " + s.frequency + " @" + s.timeOfDay);
  }

  _tick() {
    try {
      this._checkVipArrivals && this._checkVipArrivals();
      const s = this.getSettings();
      if (!s.enabled || s.frequency === "off") return;
      const now = new Date();
      const hhmm = String(now.getHours()).padStart(2, "0") + ":" + String(now.getMinutes()).padStart(2, "0");

      // [debt 5.0 digest-engine] three duplicate `slot = hhmm` branches collapsed
      // to a single owner: every arm assigned the same value (hhmm) → one boolean.
      const times = this._slotTimes(s);
      if (!times.length) return;
      if (s.frequency === "weekly" && now.getDay() !== 1) return; // weekly = Monday

      // 2026-12-21: exact-minute match, or catch-up for a slot missed while asleep.
      // `times` is sorted ascending, so the LAST slot inside the window is the one due.
      let slot = times.includes(hhmm) ? hhmm : null;
      if (!slot) {
        const nowMin = now.getHours() * 60 + now.getMinutes();
        for (const t of times) {
          const p = t.split(":");
          const tMin = Number(p[0]) * 60 + Number(p[1]);
          const late = nowMin - tMin;
          if (late > 0 && late <= CATCHUP_MIN) slot = t;
        }
      }
      if (!slot) return;

      const dedupKey = now.toISOString().slice(0, 10) + "T" + slot;
      if (this._fired(dedupKey)) return; // [C772] already fired this slot (persisted)
      this._markFired(dedupKey);

      this.fire();
    } catch (e) {
      this._log.error && this._log.error("[EmailDigest] tick error: " + e.message);
    }
  }

  // ── [FIX 2026-11-08 C772] Cross-restart + cross-instance de-dup ──
  // The fired-slot set lives in a shared file in os.tmpdir() so an app
  // restart, or a second Electron instance (known dual-instance setup),
  // cannot re-fire a slot that already fired. Read-merge-write on mark to
  // stay correct when two instances race; any I/O failure silently
  // degrades to the legacy in-memory key so the digest never crashes boot.
  _firedStoreFile() {
    return this._firedStorePath || FIRED_STORE_PATH;
  }

  _fired(dedupKey) {
    if (this._lastFiredKey === dedupKey) return true; // memory fast-path
    try {
      const raw = require("fs").readFileSync(this._firedStoreFile(), "utf8");
      const keys = JSON.parse(raw).firedKeys || [];
      return keys.includes(dedupKey);
    } catch (_) {
      return false;
    }
  }

  _markFired(dedupKey) {
    this._lastFiredKey = dedupKey;
    try {
      const fs = require("fs");
      let keys = [];
      try {
        keys = JSON.parse(fs.readFileSync(this._firedStoreFile(), "utf8")).firedKeys || [];
      } catch (_) {
        _swallowOnce("fired-store-read", _);
      } // first write or corrupt file — start fresh
      if (!keys.includes(dedupKey)) keys.push(dedupKey);
      if (keys.length > 60) keys = keys.slice(-60); // bounded (≈60 slots of history)
      fs.writeFileSync(this._firedStoreFile(), JSON.stringify({ firedKeys: keys }));
    } catch (e) {
      if (global.YOY_DEBUG) {
        console.log("[EmailDigest] fired-store write degraded to memory-only: " + e.message);
      }
    }
  }

  // ── 2026-12-19: cross-digest per-email de-dup ───────────────────
  // The same email must never be reported in two digests (Boss rule: only
  // NEW items). IDs are the same identity the VIP watcher uses. Store is
  // persisted + read-merge-write like the fired-slot store; any I/O failure
  // degrades to no-filter (a repeat digest is better than a lost one).
  _emailId(e) {
    return e.gmailId || e.messageId || e.id || (e.from || "") + "|" + (e.subject || "") + "|" + (e.date || "");
  }

  _reportedStoreFile() {
    if (this._reportedStorePath) return this._reportedStorePath;
    // Test override present (custom fired-store path): keep the reported store
    // beside it so suites stay hermetic and never touch the shared os.tmpdir file.
    if (this._firedStorePath) {
      const path = require("path");
      return path.join(path.dirname(this._firedStorePath), "email-digest-reported.json");
    }
    return REPORTED_STORE_PATH;
  }

  _reportedIds() {
    try {
      const raw = require("fs").readFileSync(this._reportedStoreFile(), "utf8");
      return new Set(JSON.parse(raw).reportedIds || []);
    } catch (_) {
      return new Set();
    }
  }

  _markReported(emails) {
    try {
      if (!Array.isArray(emails) || !emails.length) return;
      const fs = require("fs");
      let ids = [];
      try {
        ids = JSON.parse(fs.readFileSync(this._reportedStoreFile(), "utf8")).reportedIds || [];
      } catch (_) {
        _swallowOnce("reported-store-read", _);
      }
      const seen = new Set(ids);
      for (const e of emails) {
        const id = this._emailId(e);
        if (id && !seen.has(id)) {
          seen.add(id);
          ids.push(id);
        }
      }
      if (ids.length > 1000) ids = ids.slice(-1000); // bounded
      fs.writeFileSync(this._reportedStoreFile(), JSON.stringify({ reportedIds: ids }));
    } catch (e) {
      if (global.YOY_DEBUG) {
        console.log("[EmailDigest] reported-store write degraded: " + e.message);
      }
    }
  }

  // ── Wave 5: VIP instant push ─────────────────────────────────────
  // VIP emails don't wait for the digest slot — checked every tick (60s).
  setVipWatcher(semantic) {
    this._semantic = semantic;
  }
  setVipPush(fn) {
    this._vipPush = fn;
  }

  async _checkVipArrivals() {
    try {
      const s = this.getSettings();
      if (!s.enabled || !s.vipSenders.length || !this._semantic || !this._vipPush) return;
      const since = new Date(Date.now() - 15 * 60 * 1000).toISOString(); // 15-min window
      const res = await this._intel.getSmartSummary({ since, limit: 30 });
      if (!res.success) return;
      const fresh = this._semantic.filterVip(res.emails || [], s.vipSenders);
      if (!this._seenVipIds) this._seenVipIds = new Set();
      for (const e of fresh) {
        const id = e.gmailId || e.messageId || e.id || e.from + "|" + e.subject + "|" + e.date;
        if (this._seenVipIds.has(id)) continue;
        this._seenVipIds.add(id);
        if (e.direction === "sent") continue; // only received
        const from = (e.from || "").replace(/<.*>/, "").trim() || e.from;
        const subj = (e.subject || "").slice(0, 90);
        try {
          this._vipPush(
            "\ud83d\udd14 **VIP email** \u2014 " +
              from +
              " \u2014 " +
              subj +
              "\n\u21b3 \u5514\u4f7f\u7b49\u7c21\u5831\uff0c\u5373\u523b\u775e\u3002\u56de\u8986\u300cread it\u300d\u6211\u5e6b\u4f60\u6458\u8981\u3002",
          );
        } catch (_) {
          _swallowOnce("vip-push", _);
        }
      }
      if (this._seenVipIds.size > 500) this._seenVipIds = new Set(Array.from(this._seenVipIds).slice(-200));
    } catch (e) {
      _swallowOnce("vip-layer", e);
    } // VIP layer must never break digest
  }

  // ── Digest generation ───────────────────────────────────────────
  async fire() {
    const s = this.getSettings();
    const result = await this.generate(s);
    if (result.success && !result.skipped && s.pushToChat) {
      this._emit(result.briefing, result);
      // 2026-12-19: what we just reported is now "old news" — the next slot
      // must only list NEW mail (the 24h lookback overlaps slots).
      this._markReported(result.emails);
    }
    return result;
  }

  async generate(settings) {
    const s = settings || this.getSettings();
    try {
      // No connected account: there is nothing to check. Reporting "no new emails"
      // here would read as "mailbox checked and empty" — it is not.
      const accounts = this._connectedAccounts();
      if (accounts && accounts.length === 0) {
        return { success: true, skipped: true, reason: "no-account", count: 0, emails: [] };
      }
      const since = new Date(Date.now() - (s.lookbackHours || 24) * 60 * 60 * 1000).toISOString();
      const res = await this._intel.getSmartSummary({
        since,
        limit: s.maxEmails,
      });
      if (!res.success) return { success: false, error: res.error };

      let emails = res.emails || [];
      // Muted senders out
      if (s.mutedSenders.length) {
        emails = emails.filter((e) => !this._matchesAny(e.from, s.mutedSenders));
      }
      // 2026-12-19: only NEW mail — drop anything an earlier digest already reported
      // (the 24h lookback overlaps slots; the fired-slot key alone re-listed them).
      try {
        const reported = this._reportedIds();
        if (reported.size) emails = emails.filter((e) => !reported.has(this._emailId(e)));
      } catch (_) {
        _swallowOnce("reported-filter", _);
      }
      // Wave 4: snoozed emails hidden from digest until expiry.
      // Independent of mutedSenders: a user who muted nobody must still have a
      // working Snooze (it used to be nested inside the mutedSenders branch).
      if (this.cleanup && typeof this.cleanup.isSnoozed === "function") {
        const before = emails.length;
        emails = emails.filter((e) => !this.cleanup.isSnoozed(e.gmailId || e.messageId || ""));
        if (global.YOY_DEBUG && before !== emails.length) {
          console.log("[digest] snooze filtered", before - emails.length);
        }
      }
      // VIPs pinned first
      if (s.vipSenders.length) {
        emails.sort((a, b) => {
          const av = this._matchesAny(b.from, s.vipSenders) ? 1 : 0;
          const bv = this._matchesAny(a.from, s.vipSenders) ? 1 : 0;
          return av - bv;
        });
      }

      // 2026-12-19: today's schedule rides along in the briefing (Boss ask).
      // Optional + best-effort: no calendar connected → the section is simply absent.
      let today = null;
      try {
        if (this._calendar && typeof this._calendar.getTodaySummary === "function") {
          const cal = await this._calendar.getTodaySummary();
          if (cal && cal.success) today = cal;
        }
      } catch (_) {
        _swallowOnce("calendar-section", _);
      }

      const briefing = this._shape(emails, res.counts || {}, s, today);
      return { success: true, briefing, count: emails.length, counts: res.counts, emails, calendar: today };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  // [debt 5.0 digest-engine] zh/en duplicated parts-builders unified to a
  // single owner: one classify pass + one fmt + one push loop; languages
  // differ only via the label table L. zh-only Wave-3 follow-up section and
  // empty-mailbox line preserved verbatim — no behavior change.
  // 2026-12-19: today's schedule block for the briefing (Boss ask: 「remark 佢今日嘅
  // schedule」). Best-effort: null/empty input → empty string, section simply absent.
  _calendarSection(today, useZh) {
    if (!today || !today.success) return "";
    const up = Array.isArray(today.upcomingEvents) ? today.upcomingEvents : [];
    const allDay = Array.isArray(today.allDayEvents) ? today.allDayEvents : [];
    if (!up.length && !allDay.length) return "";
    const n = up.length + allDay.length;
    const title = useZh ? "\n📅 **今日日程（" + n + "）**" : "\n📅 **Today's schedule (" + n + ")**";
    const hhmm = (d) => {
      const t = d ? new Date(d) : null;
      return t && !isNaN(t)
        ? String(t.getHours()).padStart(2, "0") + ":" + String(t.getMinutes()).padStart(2, "0")
        : "";
    };
    const fmtEv = (ev) => {
      const st = hhmm(ev.start);
      const et = hhmm(ev.end);
      return (
        "• " +
        (st ? st + (et ? "–" + et : "") + " — " : "") +
        (ev.title || "?") +
        (ev.location ? " @" + ev.location : "")
      );
    };
    const lines = allDay.map((t) => "• " + (useZh ? "全日" : "All day") + " — " + t).concat(up.map(fmtEv));
    return title + "\n" + lines.join("\n");
  }

  _shape(emails, counts, s, today) {
    const lang = s.language === "auto" ? null : s.language;
    const useZh = lang ? lang.toLowerCase().startsWith("zh") : true; // Boss's default context is Cantonese
    const L = useZh
      ? {
          header: (n) => "📧 **Email 簡報**（" + n + " 封）",
          sections: [
            ["urgent", "\n🔴 **緊急（", "）**"],
            ["action", "\n🟠 **要做嘢（", "）**"],
            ["business", "\n💼 **生意往來（", "）**"],
            ["personal", "\n👤 **個人（", "）**"],
          ],
          news: (n) => "\n📰 **Newsletter（" + n + "）** — 已摺埋",
          empty: "\n冇新郵件，收工。",
        }
      : {
          header: (n) => "📧 **Email Digest** (" + n + ")",
          sections: [
            ["urgent", "\n🔴 **Urgent (", ")**"],
            ["action", "\n🟠 **Action needed (", ")**"],
            ["business", "\n💼 **Business (", ")**"],
            ["personal", "\n👤 **Personal (", ")**"],
          ],
          news: (n) => "\n📰 **Newsletters (" + n + ") — collapsed**",
          empty: "\nNo new emails. Enjoy the quiet.",
        };

    const fmt = (e) => {
      const from = (e.from || "").replace(/<.*>/, "").trim() || e.from || "?";
      const subj = (e.subject || "").slice(0, 90);
      const t = e.date ? new Date(e.date) : null;
      const ts = t ? String(t.getHours()).padStart(2, "0") + ":" + String(t.getMinutes()).padStart(2, "0") : "";
      return "• [" + ts + "] " + from + " — " + subj;
    };

    const parts = [L.header(emails.length)];
    // 2026-12-19: today's schedule right under the header (time-sensitive first).
    const calSec = this._calendarSection(today, useZh);
    if (calSec) parts.push(calSec);
    for (const [cat, pre, post] of L.sections) {
      const bucket = emails.filter((e) => e.classification?.category === cat);
      if (bucket.length) parts.push(pre + bucket.length + post + "\n" + bucket.map(fmt).join("\n"));
    }
    const newsletters = emails.filter((e) => e.classification?.category === "newsletter");
    if (s.includeNewsletters && newsletters.length) parts.push(L.news(newsletters.length));
    // Wave 3 — follow-up section (oldest unanswered first); zh briefing only
    if (useZh) {
      try {
        if (this._followup) {
          const fu = this._followup.buildDigestSection();
          if (fu) parts.push("\n" + fu);
        }
      } catch (_) {
        _swallowOnce("followup-section", _);
      } // follow-up layer must never break digest
    }
    if (!emails.length) parts.push(L.empty);
    return parts.join("\n");
  }

  _matchesAny(from, list) {
    if (!from) return false;
    const f = from.toLowerCase();
    return list.some((x) => f.includes(String(x).toLowerCase()));
  }

  // ── Push to chatroom ────────────────────────────────────────────
  onDigest(cb) {
    this._listeners.add(cb);
    return () => this._listeners.delete(cb);
  }

  _emit(text, payload) {
    for (const cb of this._listeners) {
      try {
        cb(text, payload);
      } catch (_) {
        _swallowOnce("digest-listener", _);
      }
    }
    // Persist to daily log so next-turn context can reference it
    try {
      const { getPath } = require("../runtime/paths");
      const fs = require("fs");
      const path = require("path");
      const dailyDir = getPath("dailyMemory");
      if (dailyDir) {
        const file = path.join(dailyDir, new Date().toISOString().slice(0, 10) + ".md");
        const stamp = new Date().toISOString();
        fs.appendFileSync(file, "\n\n## " + stamp + " — Email Digest (auto)\n" + text + "\n");
      }
    } catch (_) {
      _swallowOnce("daily-log-append", _);
    }
  }
}

// Test/debug introspection for the swallow trail (bounded: one line per site).
module.exports = {
  DigestEngine,
  EMAIL_DIGEST_DEFAULTS: DEFAULTS,
  _swallowStats: () => ({ sites: _swallowOnceSeen.size, total: _swallowOnceCount }),
};
