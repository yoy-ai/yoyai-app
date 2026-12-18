// scheduler/time-cadence-family.js — [AME C555] time-cadence family
//
// Verbatim lift of the L1077-1346 tail band of scheduler/index.js (267L, 10 methods):
//   _parseScheduleText / _normaliseTime / _parseTimeToDate / _todayAt /
//   _repairStoredCadence / _nextFireTime / _noticeNextFire / _humanDelay /
//   _humanInterval / _notify
// Bug-history preserved verbatim: BUG-J (day/week unit + re-arm cadence),
// RUNTIM-04 (double-advance), K FIX (notice never shows a passed instant).
//
// Deps contract (r121/C554 idiom): ZERO module-scope captures, ZERO apply-time deps.
// Everything resolves at call time:
//   - this._notifyFn    (instance field, ctor-set)
//   - this.emit(...)    (EventEmitter base class)
//   - logger            (lazy call-time require("../logger.js"), same-dir — the single
//                       documented insertion per logger-using method, C520 idiom)
//
// ctx in:  TaskScheduler (class reference)
// ctx out: prototype methods — pure time math, fire notices, notify fan-out.
// SECURITY NOTE (T2-BC wave-4, #3109/#3112/#3114/#3117 documented-suppression precedent):
// The 6 regexes flagged by security/detect-unsafe-regex in this file are
// schedule-phrase parsers with literal-anchored structure: single-level bounded
// quantifiers (\d{1,2}, \d{2}, \s+), literal-prefixed optional groups
// ((?:at\s+)?, (?:\s+at\s+...)?), and literal alternations (am|pm; 7 day
// names). No nested quantified-ambiguous groups, no backreferences -> no
// exponential backtracking is possible; worst case is a linear attempt per
// start position (polynomial, not catastrophic). Input is the task scheduling
// prompt -- a human-authored natural-language phrase parsed once at task
// creation (see parse-schedule-family.js createFromText), not unbounded
// programmatic data. Option (b) bounded-suppression per the T2-BC
// exploitable/bounded/dead split. If you edit these patterns, re-derive the
// bounds and update this note.
/* eslint-disable security/detect-unsafe-regex -- 6 schedule-phrase regexes: literal-anchored, single-level quantifiers, no backrefs, polynomial worst case, not exponential (see SECURITY NOTE above) */

function applyTimeCadenceFamily(TaskScheduler) {
  TaskScheduler.prototype._parseScheduleText = function (text) {
    const lower = text.toLowerCase();

    // Monitor patterns
    if (/monitor|watch for|alert me when|notify me (when|if)|keep track/i.test(lower)) {
      const intervalMatch = lower.match(/every (\d+) ?(min|hour|hr|h\b)/);
      const intervalMs = intervalMatch
        ? intervalMatch[2].startsWith("h")
          ? parseInt(intervalMatch[1], 10) * 3600000
          : parseInt(intervalMatch[1], 10) * 60000
        : 3600000;
      return { type: "monitor", message: text.slice(0, 80), query: text, condition: null, intervalMs };
    }

    // Recurring patterns — enhanced to support more natural language
    if (
      /every (day|morning|night|hour|week|minute|min)|daily at|each (morning|evening)|every \d+ ?(day|days|week|weeks|wk|hour|hours|hr|h|min|minute|minutes)\b|every (monday|tuesday|wednesday|thursday|friday|saturday|sunday)|weekday|weekdays/i.test(
        lower,
      )
    ) {
      // Support: "3am", "3 am", "3:00am", "3:00 am", "at 3am", "at 3 am"
      const timeMatch =
        lower.match(/(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i) ||
        lower.match(/at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
      const timeOfDay = timeMatch ? this._normaliseTime(timeMatch[1], timeMatch[2], timeMatch[3]) : null;
      // Parse interval: "every N minutes", "every N hours", "every N min"
      const minuteMatch = lower.match(/every (\d+) ?(min(?:ute)?s?\b)/);
      const hourlyMatch = lower.match(/every (\d+) ?(hour|hr|h\b)/);
      // BUG-J FIX (2026-10-26): there was NO day/week unit here. Phrasings like
      // "every 30 days at 9am" matched neither minuteMatch nor hourlyMatch and fell
      // through to the 86400000 default -- a monthly job silently became DAILY.
      // Live proof: task mvntggky-te7i7one stored intervalMs = 86400000 while its own
      // label reads "every 30 days at 9am". Also adds "every N weeks" (>24h had no unit).
      const dayMatch = lower.match(/every (\d+) ?(day|days)\b/);
      const weekMatch = lower.match(/every (\d+) ?(week|weeks|wk)\b/);
      let intervalMs;
      if (minuteMatch) {
        intervalMs = parseInt(minuteMatch[1], 10) * 60000;
      } else if (hourlyMatch) {
        intervalMs = parseInt(hourlyMatch[1], 10) * 3600000;
      } else if (dayMatch) {
        intervalMs = parseInt(dayMatch[1], 10) * 86400000;
      } else if (weekMatch) {
        intervalMs = parseInt(weekMatch[1], 10) * 7 * 86400000;
      } else {
        intervalMs = 86400000; // default: daily
      }
      const weekdaysOnly = /weekday/i.test(lower);
      // DAY-OF-WEEK FIX (2026-09-17): "every Monday" must fire on Mondays.
      // Previously the weekday word was ignored -> task degraded to daily.
      const DOW = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };
      const dowMatch = lower.match(/every (sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/);
      const dayOfWeek = dowMatch ? DOW[dowMatch[1]] : null;
      if (dayOfWeek !== null) intervalMs = 86400000; // weekly cadence = daily tick + day filter
      return { type: "recurring", message: text.slice(0, 80), intervalMs, timeOfDay, weekdaysOnly, dayOfWeek };
    }

    // One-shot: "remind me in X minutes/hours"
    const inMatch = lower.match(/in (\d+) ?(min|minutes?|hour|hours?|hr|h\b)/);
    if (inMatch) {
      const delayMs = inMatch[2].startsWith("h")
        ? parseInt(inMatch[1], 10) * 3600000
        : parseInt(inMatch[1], 10) * 60000;
      const msg = text.replace(/remind me in .+? (to|that)/i, "").trim() || text;
      return { type: "one-shot", message: msg, delayMs };
    }

    // One-shot: "tomorrow at 3pm"
    const tomorrowMatch = lower.match(/tomorrow\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
    if (tomorrowMatch) {
      // Base on today's slot + advance exactly once (never _parseTimeToDate's roll):
      // "tomorrow at 3pm" said after 3pm is +1 day, not +2. See _todayAt.
      const fireAt = this._todayAt(tomorrowMatch[1], tomorrowMatch[2], tomorrowMatch[3]);
      fireAt.setDate(fireAt.getDate() + 1);
      const msg =
        text
          .replace(/remind me\s+/i, "")
          .replace(/tomorrow\s+at\s+\S+/i, "")
          .trim() || text;
      return { type: "one-shot", message: msg.slice(0, 80), fireAt: fireAt.getTime() };
    }

    // One-shot: "next <dayofweek> [at time]"
    const dayNames = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
    const nextDayMatch = lower.match(
      /next\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)(?:\s+at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?)?/i,
    );
    if (nextDayMatch) {
      const targetDay = dayNames.indexOf(nextDayMatch[1].toLowerCase());
      const now = new Date();
      let daysAhead = targetDay - now.getDay();
      if (daysAhead <= 0) daysAhead += 7;
      // Same rule: today's slot + daysAhead, never _parseTimeToDate's roll.
      const fireAt = nextDayMatch[2]
        ? this._todayAt(nextDayMatch[2], nextDayMatch[3], nextDayMatch[4])
        : new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 0);
      fireAt.setDate(fireAt.getDate() + daysAhead);
      const msg =
        text
          .replace(/remind me\s+/i, "")
          .replace(/next\s+\S+\s*(at\s+\S+)?/i, "")
          .trim() || text;
      return { type: "one-shot", message: msg.slice(0, 80), fireAt: fireAt.getTime() };
    }

    // At a specific time (standalone)
    const atMatch = lower.match(/(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i);
    if (atMatch) {
      const fireAt = this._parseTimeToDate(atMatch[1], atMatch[2], atMatch[3]);
      return { type: "one-shot", message: text, delayMs: Math.max(60000, fireAt.getTime() - Date.now()) };
    }

    return { type: "unknown", message: text };
  };

  /** am/pm -> 24h, single owner. RUNTIM-04: only _parseTimeToDate may roll the day. */
  TaskScheduler.prototype._hm24 = function (hStr, mStr, ampm) {
    let h = parseInt(hStr, 10);
    const m = parseInt(mStr || "0", 10);
    if (ampm) {
      if (ampm.toLowerCase() === "pm" && h < 12) h += 12;
      if (ampm.toLowerCase() === "am" && h === 12) h = 0;
    }
    return { h, m };
  };

  /** Normalise time parts to HH:MM 24h format */
  TaskScheduler.prototype._normaliseTime = function (hStr, mStr, ampm) {
    const { h, m } = this._hm24(hStr, mStr, ampm);
    return String(h).padStart(2, "0") + ":" + String(m).padStart(2, "0");
  };

  /** Next occurrence of H:MM — the ONLY method here that rolls to tomorrow. */
  TaskScheduler.prototype._parseTimeToDate = function (hStr, mStr, ampm) {
    const { h, m } = this._hm24(hStr, mStr, ampm);
    const next = new Date();
    next.setHours(h, m, 0, 0);
    if (next.getTime() < Date.now()) next.setDate(next.getDate() + 1);
    return next;
  };

  /** Today at H:MM, NO roll-over — the only safe base for "tomorrow"/"next <day>". */
  TaskScheduler.prototype._todayAt = function (hStr, mStr, ampm) {
    const { h, m } = this._hm24(hStr, mStr, ampm);
    const d = new Date();
    d.setHours(h, m, 0, 0);
    return d;
  };

  /**
   * BUG-J repair path (2026-10-27).
   *
   * The parser fix only helps tasks created AFTER it ships. Anything already on disk
   * keeps its wrong intervalMs forever, so the job keeps firing at the wrong rate.
   * Live evidence (2026-10-27 07:17): ~/workspace/scheduled.json
   *   mvntggky-te7i7one  message "every 30 days at 9am ..."  intervalMs = 86400000
   *   nextFireAt = 1793052000000 = 2026-10-27 09:00 AEDT  (= 2h after the read)
   *
   * Conservative by design: only repairs when the task's own text carries an EXPLICIT
   * multi-day cadence ("every 30 days" / "every 2 weeks") that disagrees with the
   * stored value. "daily at 9am", "every morning", "every Monday" etc. are left alone.
   *
   * nextFireAt is set to now + N days, aligned to timeOfDay — so a repaired job does
   * NOT fire immediately just because the repair happened.
   *
   * @returns {object|null} store patch that was (also) applied to `task`, or null
   */
  TaskScheduler.prototype._repairStoredCadence = function (task) {
    const logger = require("../logger.js"); // [AME C555] lazy call-time require (C520 idiom)
    try {
      if (!task || task.type !== "recurring") return null;
      const text = String(task.message || "");
      const explicit = /every\s+(\d+)\s*(day|days|week|weeks)\b/i.exec(text);
      if (!explicit) return null;
      const count = parseInt(explicit[1], 10);
      if (!Number.isFinite(count) || count < 2) return null;
      const unitMs = /week/i.test(explicit[2]) ? 7 * 86400000 : 86400000;
      const expected = count * unitMs;
      const stored = Number(task.intervalMs) || 0;
      if (stored === expected) return null;

      const next = new Date(Date.now() + expected);
      if (task.timeOfDay) {
        const [h, m] = String(task.timeOfDay).split(":").map(Number);
        if (Number.isFinite(h) && Number.isFinite(m)) next.setHours(h, m, 0, 0);
      }
      const patch = { intervalMs: expected, nextFireAt: next.getTime() };
      logger.debug(
        `[Scheduler] BUG-J repair: "${text.slice(0, 40)}" intervalMs ${stored} -> ${expected} (${count} x ${unitMs / 86400000}d)`,
      );
      task.intervalMs = patch.intervalMs;
      task.nextFireAt = patch.nextFireAt;
      return patch;
    } catch (e) {
      logger.debug("[Scheduler] BUG-J repair skipped:", e?.message || e);
      return null;
    }
  };

  TaskScheduler.prototype._nextFireTime = function (intervalMs, timeOfDay, dayOfWeek = null) {
    if (timeOfDay && intervalMs >= 86400000) {
      const [h, m] = timeOfDay.split(":").map(Number);
      const next = new Date();
      next.setHours(h, m, 0, 0);
      if (dayOfWeek !== null && dayOfWeek !== undefined) {
        // Target-day mode: next occurrence of that weekday at the given time.
        const delta = (dayOfWeek - next.getDay() + 7) % 7;
        if (delta > 0 || next.getTime() <= Date.now()) next.setDate(next.getDate() + (delta || 7));
      } else if (next.getTime() < Date.now()) {
        // BUG-J (2026-10-27): this branch used to add exactly 1 day, ignoring
        // intervalMs entirely. A "every 30 days at 9am" task therefore re-armed for
        // TOMORROW 9am after every fire — the job became daily no matter what
        // intervalMs said. Step forward by the real cadence (whole days).
        next.setDate(next.getDate() + Math.max(1, Math.round(intervalMs / 86400000)));
      }
      return next.getTime();
    }
    return Date.now() + intervalMs;
  };

  /**
   * K FIX (2026-10-27): the "Next fire" line of a fire notice.
   * A notice must never advertise a time that has already passed — which is
   * exactly what happened: _fireRecurring() called _tryExecute(task) BEFORE
   * recomputing nextFireAt, so the notice printed the instant that had just
   * fired ("Fired at 07:20:26 / Next fire: 07:20:26"). If the stored value is
   * not strictly in the future we recompute forward from the cadence; if even
   * that fails we omit the line. Wrong or absent — never wrong and present.
   */
  TaskScheduler.prototype._noticeNextFire = function (task, nowMs = Date.now()) {
    const at = Number(task && task.nextFireAt);
    if (Number.isFinite(at) && at > nowMs) return new Date(at).toLocaleString();
    const intervalMs = Number(task && task.intervalMs);
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) return null;
    const fresh = this._nextFireTime(intervalMs, task.timeOfDay, task.dayOfWeek);
    if (!Number.isFinite(fresh) || fresh <= nowMs) return null;
    return new Date(fresh).toLocaleString();
  };

  TaskScheduler.prototype._humanDelay = function (ms) {
    if (ms < 3600000) return Math.round(ms / 60000) + " minutes";
    if (ms < 86400000) return Math.round(ms / 3600000) + " hours";
    return Math.round(ms / 86400000) + " days";
  };

  TaskScheduler.prototype._humanInterval = function (ms) {
    if (ms < 3600000) return "every " + Math.round(ms / 60000) + " minutes";
    if (ms < 86400000) return "every " + Math.round(ms / 3600000) + " hours";
    return "daily";
  };

  TaskScheduler.prototype._notify = function (message) {
    const logger = require("../logger.js"); // [AME C555] lazy call-time require (C520 idiom)
    logger.debug('[Scheduler] 🔔 Firing: "' + (message || "").slice(0, 60) + '"');
    if (this._notifyFn) {
      try {
        this._notifyFn(message);
      } catch (e) {
        logger.debug("[Scheduler] Notify error: " + e.message);
      }
    }
    this.emit("notify", { message, timestamp: Date.now() });
  };
}

module.exports = { applyTimeCadenceFamily };
