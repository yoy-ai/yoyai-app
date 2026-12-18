// emotional-engine-rhythm.js — rhythm/streak family; single owner; lineage owned by r206-u270 test.
//
// 🛡️ ANTI-MANIPULATION GUARDRAILS (inherited from the engine's core principle,
// written after the Replika FTC case — see file header). Rhythm must NEVER:
//   • manufacture emotion to drive engagement
//   • create absence anxiety ("I missed you", "where have you been?")
//   • induce guilt for time away
//   • love-bomb after any gap
//   • move FASTER than the user — rhythm always trails them, never leads
// Rhythm is CARE, not CLINGINESS. Every directive below is written to obey this.

const TIME_BANDS = [
  { name: "lateNight", from: 23, to: 5 },    // 23:00–05:00
  { name: "earlyMorning", from: 5, to: 8 },  // 05:00–08:00
  { name: "morning", from: 8, to: 12 },      // 08:00–12:00
  { name: "afternoon", from: 12, to: 17 },   // 12:00–17:00
  { name: "evening", from: 17, to: 23 },     // 17:00–23:00
];

/** Local-time YYYY-MM-DD. Never UTC — a day belongs to the user's own clock. */
function localISODate(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Which behavioural band does this hour fall in? */
function timeOfDayFor(hour) {
  for (const b of TIME_BANDS) {
    const inside = b.from < b.to
      ? hour >= b.from && hour < b.to
      : hour >= b.from || hour < b.to; // wraps midnight (lateNight)
    if (inside) return b.name;
  }
  return "evening";
}

/** Parse the persisted day list. Absent on pre-Wave-2 files → []. */
function extractDaysSeen(raw) {
  if (!raw) return [];
  const m = raw.match(/\*\*Days Seen:\*\*\s*(.+)/);
  if (!m) return [];
  return m[1]
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s));
}

/** Consecutive days ending today. Counts evidence, never guesswork. */
function computeStreak(days, now) {
  if (!Array.isArray(days) || days.length === 0) return 0;
  const set = new Set(days);
  let streak = 0;
  const cursor = new Date(now.getTime());
  while (set.has(localISODate(cursor))) {
    streak++;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

/**
 * Build the rhythm snapshot for "now".
 * @param {object} state - loaded emotional state
 * @param {Date}   [now] - injectable clock (tests pin it; prod uses real time)
 * @returns {{timeOfDay:string,hour:number,dayOfWeek:number,isWeekend:boolean,
 *            daysSinceLastSeen:number,streakDays:number,
 *            hoursSinceLastMessage:number,sessionIsStart:boolean}}
 */
function computeRhythm(state, now = new Date()) {
  const hour = now.getHours();
  const today = localISODate(now);
  const days = Array.isArray(state?.daysSeen) ? state.daysSeen : [];

  // Gap is measured against the last day EXCLUDING today, so it stays stable
  // for every message within today rather than collapsing to 0.
  const priorDays = days.filter((d) => d !== today).slice().sort();
  const lastPrior = priorDays.length ? priorDays[priorDays.length - 1] : null;
  let daysSinceLastSeen = 0;
  if (lastPrior) {
    const a = new Date(lastPrior + "T00:00:00");
    const b = new Date(today + "T00:00:00");
    daysSinceLastSeen = Math.max(0, Math.round((b - a) / 86400000));
  }

  let hoursSinceLastMessage = 0;
  try {
    const last = new Date(state?.lastUpdate);
    if (!isNaN(last.getTime())) hoursSinceLastMessage = (now - last) / 3600000;
  } catch (_) { // [LaneB] malformed/absent lastUpdate → hours=0 (neutral cadence)
    console.debug("[rhythm] lastUpdate unparseable, hours=0:", _?.message);
  }

  const dayOfWeek = now.getDay(); // 0=Sun … 6=Sat

  return {
    timeOfDay: timeOfDayFor(hour),
    hour,
    dayOfWeek,
    isWeekend: dayOfWeek === 0 || dayOfWeek === 6,
    daysSinceLastSeen,
    streakDays: computeStreak(days, now),
    hoursSinceLastMessage,
    // Persisted by processMessage(). buildHint() runs AFTER the metadata update,
    // so it cannot recompute this itself — it reads the stored answer instead.
    sessionIsStart: Boolean(state?.sessionIsStart),
  };
}

// Situation → behaviour. Ordered most-salient-first; at most ONE ever fires.
const RHYTHM_DIRECTIVES = {
  reEntry:
    "They've been away a while — warm re-entry. Pick up what was left open last time. Never guilt, never \"where have you been\".",
  lateNight:
    "It's late — keep it short and warm, and suggest rest once when the task is done. Never pile new work on at this hour.",
  earlyMorning: "Early start — be brief and energised, and respect their time.",
  streak: "Name that specific consistency with evidence — not generic praise.",
  weekend: "It's the weekend — keep the tone easy and unhurried.",
};

/**
 * Pick at most ONE rhythm directive, and only on the opening message of a
 * session. That gate is the whole reason this works: it makes late-night care
 * reliable WITHOUT nagging every turn (design §3 B2 — "提一次，唔好囉嗦").
 * @returns {{key:string,text:string}|null}
 */
function selectRhythmDirective(rhythm) {
  if (!rhythm || !rhythm.sessionIsStart) return null;
  if (rhythm.daysSinceLastSeen >= 3) {
    return { key: "reEntry", text: RHYTHM_DIRECTIVES.reEntry };
  }
  if (rhythm.timeOfDay === "lateNight") {
    return { key: "lateNight", text: RHYTHM_DIRECTIVES.lateNight };
  }
  if (rhythm.timeOfDay === "earlyMorning") {
    return { key: "earlyMorning", text: RHYTHM_DIRECTIVES.earlyMorning };
  }
  if (rhythm.streakDays >= 3) {
    return {
      key: "streak",
      text: `They've shown up ${rhythm.streakDays} days straight — ${RHYTHM_DIRECTIVES.streak}`,
    };
  }
  if (rhythm.isWeekend) {
    return { key: "weekend", text: RHYTHM_DIRECTIVES.weekend };
  }
  return null;
}

module.exports = {
  TIME_BANDS,
  localISODate,
  timeOfDayFor,
  extractDaysSeen,
  computeStreak,
  computeRhythm,
  RHYTHM_DIRECTIVES,
  selectRhythmDirective,
};
