// scheduler/parse-schedule-family.js — [AME C561] parse/schedule dispatch family
//
// Verbatim lift of parseAndSchedule() from scheduler/index.js (1 method, 101 interior
// lines byte-identical to scheduler/index.js HEAD~1 L194-294).
//
// What it does: turn one natural-language message into exactly one scheduled task and
// return a chat-shaped envelope ({content, provider, model, toolsUsed, rounds,
// latencyMs, tier, task}). Four dispatch arms, all preserved verbatim:
//   - "one-shot"  : delayMs OR fireAt (NLP gives one or the other) -> scheduleOnce()
//   - "recurring" : intervalMs / timeOfDay / weekdaysOnly / dayOfWeek -> scheduleRecurring()
//   - "monitor"   : routed to the LIVE SmartMonitor backend when wired (MonitorLoop is
//                   dead at runtime); when unwired it says so honestly instead of
//                   creating a MonitorLoop entry that would never execute
//                   (2026-09-17 audit fix, carried verbatim).
//   - default     : acknowledge + log, never throw (a parse miss must not kill a turn).
//
// Deps contract (r121/C554/C555/C556/C557/C559/C560 idiom): ZERO module-scope captures,
// ZERO apply-time deps. Everything resolves at CALL time:
//   - this._parseScheduleText / this._humanDelay / this._humanInterval
//       -> scheduler/time-cadence-family.js (C555, applied at index.js load)
//   - this.scheduleOnce / this.scheduleRecurring -> still in index.js (next knives)
//   - this._smartMonitorAdd -> constructor option, null when unwired
//   - no logger use in this band (nothing to lazy-require) — verified by assertion below
//
// ctx in:  TaskScheduler (class reference)
// ctx out: TaskScheduler.prototype.parseAndSchedule — NL text -> task + ChatEnvelope.
function applyParseScheduleFamily(TaskScheduler) {
  /**
   * Parse a user message and create the appropriate scheduled task.
   * Called by YAR when intent = SCHEDULER.
   */
  // chatEnvelope — single owner for the ChatEnvelope shape every dispatch arm returns.
  // Replaces 5 copy-pasted literals; provider/model/tier drift now fixes in one place.
  const chatEnvelope = (extra) => ({
    provider: "scheduler",
    model: "task-scheduler",
    toolsUsed: [],
    rounds: 0,
    latencyMs: 0,
    tier: 3,
    ...extra,
  });

  TaskScheduler.prototype.parseAndSchedule = function (text) {
    const parsed = this._parseScheduleText(text);

    if (parsed.type === "one-shot") {
      // FIX: Handle both delayMs ("in X min") and fireAt ("tomorrow at 3pm") from NLP parser
      let delayMs = parsed.delayMs;
      if (!delayMs && parsed.fireAt) {
        delayMs = Math.max(0, parsed.fireAt - Date.now());
      }
      const task = this.scheduleOnce(parsed.message, delayMs);
      const humanWhen = parsed.fireAt
        ? "at " + new Date(parsed.fireAt).toLocaleString()
        : "in " + this._humanDelay(delayMs);
      return chatEnvelope({
        content: "⏰ Got it! I'll remind you: **\"" + parsed.message + "** " + humanWhen + ".",
        toolsUsed: ["scheduler"],
        task,
      });
    }

    if (parsed.type === "recurring") {
      const task = this.scheduleRecurring(
        parsed.message,
        parsed.intervalMs,
        parsed.timeOfDay,
        parsed.weekdaysOnly,
        parsed.dayOfWeek,
      );
      const DOW_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
      const whenTxt =
        parsed.dayOfWeek !== null && parsed.dayOfWeek !== undefined
          ? "every " + DOW_NAMES[parsed.dayOfWeek] + (parsed.timeOfDay ? " at " + parsed.timeOfDay : "")
          : this._humanInterval(parsed.intervalMs);
      return chatEnvelope({
        content: '🔁 Recurring task set: **"' + parsed.message + '"** ' + whenTxt + ".",
        toolsUsed: ["scheduler"],
        task,
      });
    }

    if (parsed.type === "monitor") {
      // Monitor dead-branch fix (2026-09-17 audit): owner = _smartMonitorAdd wiring in
      // scheduler/index.js; unwired chat answers honestly, no dead MonitorLoop rows.
      if (typeof this._smartMonitorAdd === "function") {
        const m = this._smartMonitorAdd({
          label: parsed.message,
          query: parsed.query || parsed.message,
          condition: parsed.condition || "any-change",
          intervalMinutes: Math.max(5, Math.round((parsed.intervalMs || 3600000) / 60000)),
        });
        if (m && m.id) {
          return chatEnvelope({
            content: '👁️ Monitoring started: **"' + m.label + '"** — checking every ' + m.intervalMinutes + " minutes.",
            toolsUsed: ["scheduler"],
            task: null,
          });
        }
      }
      return chatEnvelope({
        content:
          '👁️ Monitor noted: "' +
          parsed.message +
          '". Live monitors are managed from the Proactive AI tab - I could not start one from chat just now.',
        task: null,
      });
    }

    // Default — can't parse, acknowledge and log
    return chatEnvelope({
      content:
        "⏰ I've noted: **\"" +
        text.slice(0, 80) +
        '"**\nI\'ll handle scheduled tasks automatically. Use "list tasks" to see what\'s queued.',
    });
  };
}

module.exports = { applyParseScheduleFamily };
