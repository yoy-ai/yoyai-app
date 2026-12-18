const logger = require('../runtime/logger.js');
// ============================================
// YOYAI Heartbeat System
// Periodic checks for emails, calendar, notifications
// ============================================

/**
 * [D18-F001] Resolve an event's start time in ms.
 * Timed events use start.dateTime (RFC3339); all-day events use start.date.
 * Returns NaN when neither is present/parseable.
 */
function _eventStartMs(e) {
  const raw = e?.start?.dateTime || e?.start?.date;
  return raw ? new Date(raw).getTime() : NaN;
}

/**
 * [D18-F001] Select only genuinely UPCOMING events: those that START after
 * `now` and within `windowMs`. The previous inline filter
 * (`eventTime - now < windowMs`) also matched every PAST event (negative diff),
 * so an event that already started/ended was announced as upcoming with a
 * negative "in -N minutes"; and the notification then read start.dateTime only,
 * rendering "in NaN minutes" for all-day events. Sorted ascending, malformed
 * events dropped.
 */
function _selectUpcoming(events, now, windowMs = 2 * 60 * 60 * 1000) {
  if (!Array.isArray(events)) return [];
  return events
    .map((e) => ({ e, t: _eventStartMs(e) }))
    .filter((x) => Number.isFinite(x.t) && x.t > now && x.t - now <= windowMs)
    .sort((a, b) => a.t - b.t)
    .map((x) => x.e);
}

class Heartbeat {
  constructor(relay) {
    this.relay = relay;
    this.lastChecks = {
      email: 0,
      calendar: 0,
      notifications: 0,
    };
    this.interval = null;
  }

  // Start heartbeat (every 30 minutes)
  start(intervalMs = 30 * 60 * 1000) {
    logger.debug("[Heartbeat] Starting heartbeat system...");

    // Initial run
    this._safeRun();

    // Regular interval
    this.interval = setInterval(() => {
      this._safeRun();
    }, intervalMs);
  }

  // [TAIL-061] Fire-and-forget runner. A rejected check (auth expired, DNS down,
  // relay throwing) must never escape as an unhandled rejection — that takes the
  // whole process down under strict Node settings, and nothing was even logged.
  _safeRun() {
    return Promise.resolve()
      .then(() => this.runChecks())
      .catch((e) =>
        logger.debug("[Heartbeat] runChecks failed:", e?.message || String(e)),
      );
  }

  // Run all checks
  async runChecks() {
    const now = Date.now();
    const hour = new Date().getHours();

    // Don't run during night (11PM - 8AM)
    if (hour >= 23 || hour < 8) {
      logger.debug("[Heartbeat] Sleeping (night time)");
      return;
    }

    logger.debug("[Heartbeat] Running periodic checks...");

    // Check email (every 30 min)
    if (now - this.lastChecks.email > 30 * 60 * 1000) {
      await this.checkEmail();
      this.lastChecks.email = now;
    }

    // Check calendar (every 30 min)
    if (now - this.lastChecks.calendar > 30 * 60 * 1000) {
      await this.checkCalendar();
      this.lastChecks.calendar = now;
    }

    // Check notifications (every 15 min)
    if (now - this.lastChecks.notifications > 15 * 60 * 1000) {
      await this.checkNotifications();
      this.lastChecks.notifications = now;
    }
  }

  // Check email
  async checkEmail() {
    try {
      // Load integrations
      const { Gmail } = require("../integrations");

      // Get recent emails
      const result = await Gmail.list({ maxResults: 5 });

      if (result.success && result.emails) {
        // Check for urgent emails
        const _urgentRx = /urgent|important|緊急|紧急|重要|救命|即刻|立即/i;
        const urgent = result.emails.filter(
          (e) => _urgentRx.test(e.from || "") || _urgentRx.test(e.subject || ""),
        );

        if (urgent.length > 0) {
          logger.debug("[Heartbeat] Found", urgent.length, "urgent emails");
          // Notify via relay if available
          if (this.relay) {
            await this.relay.broadcastToDesktop({
              text: `📧 Urgent email from ${urgent[0].from}: ${urgent[0].subject}`,
              sender: "Heartbeat",
              isNotification: true,
            });
          }
        }
      }
    } catch (e) {
      // [D18-F002] Was an empty catch — a real failure (auth/network) was
      // indistinguishable from "not configured". Log it for observability.
      logger.debug("[Heartbeat] Email check skipped:", e?.message || String(e));
    }
  }

  // Check calendar
  async checkCalendar() {
    try {
      const { Calendar } = require("../integrations");

      const result = await Calendar.list({ timeMin: new Date().toISOString() });

      if (result.success && result.events) {
        // Check for upcoming events (next 2 hours) — [D18-F001] only events that
        // START inside the window count; past/ongoing events never announce.
        const now = Date.now();
        const upcoming = _selectUpcoming(result.events, now, 2 * 60 * 60 * 1000);

        if (upcoming.length > 0) {
          logger.debug("[Heartbeat] Upcoming:", upcoming.length, "events");
          if (this.relay) {
            const next = upcoming[0];
            const mins = Math.max(0, Math.round((_eventStartMs(next) - Date.now()) / 60000));
            await this.relay.broadcastToDesktop({
              text: `📅 Upcoming: ${next.summary} in ${mins} minutes`,
              sender: "Heartbeat",
              isNotification: true,
            });
          }
        }
      }
    } catch (e) {
      // [D18-F002] Was an empty catch — a real failure (auth/network) was
      // indistinguishable from "not configured". Log it for observability.
      logger.debug("[Heartbeat] Calendar check skipped:", e?.message || String(e));
    }
  }

  // Check notifications
  async checkNotifications() {
    // This could check various sources:
    // - Discord mentions
    // - Slack mentions
    // - Custom webhooks
    // For now, just log
    logger.debug("[Heartbeat] Notification check (placeholder)");
  }

  // Stop heartbeat
  stop() {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
      logger.debug("[Heartbeat] Stopped");
    }
  }
}

module.exports = { Heartbeat, _eventStartMs, _selectUpcoming };
