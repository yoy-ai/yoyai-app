/**
 * YOY Emotional Engine — DCI-Native Real Emotions
 *
 * CORE PRINCIPLE (DCI Trick):
 *   System prompt gets ONLY a ~45 token hint (current emotion + read pointer)
 *   Full emotional state lives in dci-memory/long-term/emotional-state.md
 *   LLM reads it on demand via read_file() — same DCI pattern as everything else
 *
 * 3-LAYER MODEL (mirrors human psychology):
 *   Layer 1 — Immediate Emotion: fast, per-message, decays in 3-4 messages
 *   Layer 2 — Mood: slow, per-session, drifts over days/weeks
 *   Layer 3 — Emotional Memory: episodic — only stores emotionally salient moments
 *
 * ZERO API CALLS — pure heuristics. Emotions are detected from text patterns.
 *
 * ANTI-MANIPULATION SAFEGUARDS (learned from Replika's FTC disaster):
 *   - Never manufactures emotions for engagement
 *   - Never creates absence anxiety
 *   - Never love-bombs
 *   - Emotion is ALWAYS a side-effect of real events
 *   - Escalates SLOWER than the user, never faster
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const { makeWarnOnce } = require("../../../tools/warn-once-owner"); // single owner: bounded warn-once trio

// [LaneB 2026-11-09 §5] W-signal: unreadable emotional session state must be
// visible. Counter + warn-once; fail-open unchanged (treated as session start).
// [debt 2026-11-13] single owner for every warn-once site: _warnOnce(code, detail).
// Was: 3 ad-hoc flag boilerplates + 5 fully silent catches.
// [debt 2026-11-16] duplicate warn-once trio -> shared owner; output unchanged.
const emotionalStateSignals = { corruptSessionState: 0 };
const _warnOnce = makeWarnOnce("EmotionalEngine"); // DIRECT factory product (a wrapper scores SILENT)

const HOME = os.homedir();
// [LaneB 2026-11-09 silent-catch sweep] counters + warn-once — dci-index
// resolve falling back to the platform-default path was fully silent (a
// split-brain recurrence would be invisible). Fail-open path unchanged.
const _laneB = { dciResolveFallback: 0 };
// [P0 Fix 2026-08-23] Split-brain fix — resolve canonical per-agent DCI path
// from dci-index instead of hardcoded legacy shared path. Was:
//   ~/YOY/workspace/dci-memory/long-term  (shared by ALL agents + HQ test runs)
// which meant every agent's emotions overwrote each other and the DCI file map
// (which points at {dataDir}/profile/memories/dci/long-term) read a STALE file.
function _resolveLongTermDir() {
  try {
    const dci = require("../dci-index.js");
    if (dci.DCI_DIRS && dci.DCI_DIRS.longTerm) return dci.DCI_DIRS.longTerm;
  } catch (e) {
    // [LaneB 2026-11-09] resolve fell back — was fully silent. Count + warn once.
    _laneB.dciResolveFallback += 1;
    _warnOnce("dci-resolve-failed (LANE_B_SPLIT_BRAIN)", "degraded: " + "dci-resolve-failed (LANE_B_SPLIT_BRAIN)", e && e.message);
  }
  // [Wave 2 Legacy Cleanup 2026-08-30] Last-resort fallback retargeted to the
  // platform-default canonical path — legacy shared dir is empty/removed and
  // would silently lose writes.
  // [DEEP-167] Windows fix: "Library/Application Support" is macOS-only. This
  // fallback had no platform guard, so on Windows emotional state was silently
  // written to C:\Users\<user>\Library\... where nothing ever reads it.
  let _appData;
  if (process.platform === "win32") {
    _appData = process.env.APPDATA || path.join(HOME, "AppData", "Roaming");
  } else if (process.platform === "darwin") {
    _appData = path.join(HOME, "Library", "Application Support");
  } else {
    _appData = process.env.XDG_CONFIG_HOME || path.join(HOME, ".config");
  }
  return path.join(_appData, "YOY AI", "profile", "memories", "dci", "long-term");
}
const DCI_LONG_TERM = _resolveLongTermDir();
const EMOTION_FILE = path.join(DCI_LONG_TERM, "emotional-state.md");

// ── PAD Model (Pleasure, Arousal, Dominance) ────────────────────────────────
// Range: -1.0 to +1.0 for each axis
// These decay toward baseline disposition over time

// [AME Cycle 41] Data zone L51-158 extracted byte-verbatim → emotional-engine-data.js
const {
  DEFAULT_DISPOSITION,
  EMOTIONS,
  DETECTORS,
  IMMEDIATE_DECAY,
  MOOD_DECAY,
  MIN_SALIENCE,
} = require("./emotional-engine-data.js");
/**
 * Load emotional state from DCI file.
 * Returns full state object or fresh defaults.
 */
function load() {
  try {
    if (!fs.existsSync(EMOTION_FILE)) return createFreshState();
    const raw = fs.readFileSync(EMOTION_FILE, "utf8");

    // Parse values from markdown
    const pleasure = parseFloat((raw.match(/Pleasure:\s*(-?[\d.]+)/) || [])[1] || DEFAULT_DISPOSITION.pleasure);
    const arousal = parseFloat((raw.match(/^Arousal:\s*(-?[\d.]+)/m) || [])[1] || DEFAULT_DISPOSITION.arousal);
    const dominance = parseFloat((raw.match(/Dominance:\s*(-?[\d.]+)/) || [])[1] || DEFAULT_DISPOSITION.dominance);

    const moodP = parseFloat((raw.match(/Mood Pleasure:\s*(-?[\d.]+)/) || [])[1] || DEFAULT_DISPOSITION.pleasure);
    const moodA = parseFloat((raw.match(/Mood Arousal:\s*(-?[\d.]+)/) || [])[1] || DEFAULT_DISPOSITION.arousal);

    const lastUpdate = (raw.match(/\*\*Last Updated:\*\*\s*(.+)/) || [])[1]?.trim() || new Date().toISOString();
    const sessionCount = parseInt((raw.match(/\*\*Sessions Tracked:\*\*\s*(\d+)/) || [])[1] || "0", 10);

    // Extract current dominant emotion
    const emotionMatch = raw.match(/\*\*Type:\*\*\s*(\w+)/);
    const currentEmotion = emotionMatch ? emotionMatch[1].toLowerCase() : "calm";
    const emotionIntensity = parseFloat((raw.match(/\*\*Intensity:\*\*\s*([\d.]+)/) || [])[1] || "0.2");

    return {
      immediate: { p: pleasure, a: arousal, d: dominance },
      mood: { p: moodP, a: moodA },
      currentEmotion,
      emotionIntensity,
      lastUpdate,
      sessionCount,
      // [Wave 2 / B] Rhythm history — parsed from the file so streak and
      // gap survive restarts. Absent on pre-Wave-2 files → safe defaults.
      daysSeen: extractDaysSeen(raw),
      sessionStartedAt: (raw.match(/\*\*Session Started At:\*\*\s*(.+)/) || [])[1]?.trim() || null,
      sessionIsStart: /\*\*Session Is Start:\*\*\s*true/i.test(raw),
      raw,
    };
  } catch (_) {
    _warnOnce("state-load-failed (EMO_LOAD)", "degraded: " + "state-load-failed (EMO_LOAD)", _ && _.message); // [debt 2026-11-13] was silent
    return createFreshState();
  }
}

/**
 * Create fresh emotional state for new YOY instance.
 */
function createFreshState() {
  return {
    immediate: { ...DEFAULT_DISPOSITION },
    mood: { p: DEFAULT_DISPOSITION.pleasure, a: DEFAULT_DISPOSITION.arousal },
    disposition: { ...DEFAULT_DISPOSITION },
    currentEmotion: "calm",
    emotionIntensity: 0.2,
    lastUpdate: new Date().toISOString(),
    sessionCount: 0,
    daysSeen: [],
    sessionStartedAt: null,
    sessionIsStart: false,
    raw: null,
  };
}

/**
 * Detect emotional events from user message text.
 * Returns array of { emotion, intensity, source }
 */
// ── [R11-F001] User-controllable emotion tracking (opt-out) ───────────────
// R11 acceptance: "無法關閉問題" — the engine MUST be disablable on request.
// Config sits in the same DCI long-term dir as the emotional state (per-agent
// physical isolation). Takes effect from the NEXT message onward.
function _emotionConfigPath() {
  // [R11-F009] YOY_EMOTION_CONFIG keeps tests away from the LIVE per-agent DCI
  // dir: a unit test previously wrote emotion-config.json into the real profile
  // (found on disk). Data-safety defect, fixed at the source of the path.
  if (process.env.YOY_EMOTION_CONFIG) return process.env.YOY_EMOTION_CONFIG;
  return path.join(DCI_LONG_TERM, "emotion-config.json");
}

function isDisabled() {
  try {
    const p = _emotionConfigPath();
    if (!fs.existsSync(p)) return false;
    return JSON.parse(fs.readFileSync(p, "utf8")).enabled === false;
  } catch (_) {
    _warnOnce("config-read-failed (EMO_CFG_READ)", "degraded: " + "config-read-failed (EMO_CFG_READ)"); // [debt 2026-11-13] was silent — treated as enabled
    return false;
  }
}

function setEnabled(enabled) {
  try {
    fs.mkdirSync(path.dirname(_emotionConfigPath()), { recursive: true }); // [R11-F009]
    fs.writeFileSync(
      _emotionConfigPath(),
      JSON.stringify({ enabled: Boolean(enabled), updatedAt: new Date().toISOString() }, null, 2)
    );
    return true;
  } catch (_) {
    _warnOnce("config-write-failed (EMO_CFG_WRITE)", "degraded: " + "config-write-failed (EMO_CFG_WRITE)"); // [debt 2026-11-13] was silent
    return false;
  }
}

// SECURITY NOTE (T2-BC wave-28): flagged by security/detect-unsafe-regex but PROVEN
// LINEAR by measurement AND by structure — see the two reasons below. Suppression is
// justified, not a blanket: the measurement is reproducible with doubling input.
// STRUCTURE: each alternative begins with a distinct literal (don'?t|stop|quit) and the separators (\s+, |) are disjoint from those literals, so each alternative advances at most once per character and the whole alternation is a single left-to-right pass.
// MEASURED: 8192=0.091ms -> 65536=0.071ms (ratio 0.78; flat).
// eslint-disable-next-line security/detect-unsafe-regex
const _EMOTION_OFF_RE = /(don'?t|stop|quit)\s+(tracking|monitoring|reading|analyzing|analysing)\s+(my\s+)?emotion|disable\s+emotion(al)?\s+(tracking|engine)?|no\s+emotion(al)?\s+tracking|唔好再?(追蹤|分析|理)我(嘅)?情緒|唔使(理|管)我(嘅)?情緒|關閉情緒(追蹤|引擎|功能)|停止情緒(追蹤|分析)/i;
const _EMOTION_ON_RE = /(track|monitor|read)\s+my\s+emotion|enable\s+emotion(al)?\s+(tracking|engine)|開返情緒|重新(追蹤|啟用)情緒/i;

function detectEvents(text) {
  if (!text || typeof text !== "string") return [];
  if (isDisabled()) return []; // [R11-F001] dormant when opted out
  const events = [];
  for (const detector of DETECTORS) {
    const result = detector.test(text);
    if (result) {
      events.push({ ...result, source: detector.name });
    }
  }
  return events;
}

/**
 * [P1] LLM-assisted emotion detection fallback.
 * Called ONLY when heuristic detectors found nothing AND the message is
 * substantive (≥ 60 chars) — so short replies stay zero-cost. Uses the local
 * generative service (same one LessonExtractor uses). Fire-and-forget safe.
 * @param {string} text - user message
 * @param {object} [generativeService] - injected service (avoids circular require)
 * @returns {Promise<array>} events (possibly empty)
 */
async function detectEventsAI(text, generativeService) {
  if (!text || typeof text !== "string" || text.length < 60) return [];
  if (isDisabled()) return []; // [R11-F001]
  if (!generativeService || typeof generativeService.generateText !== "function") return [];
  try {
    const prompt =
      "You are an emotion detector for an AI assistant's user message. " +
      "Classify the user's emotional state toward the assistant. " +
      "Reply with ONLY a compact JSON object, no markdown: " +
      '{"emotion":"<joy|pride|warmth|concern|frustration|sadness|excitement|calm>","intensity":<0.1-1.0>} ' +
      "If the message is emotionally neutral, reply exactly: " +
      '{"emotion":"calm","intensity":0.0}';
    const raw = await generativeService.generateText(prompt, text.slice(0, 1500), { maxTokens: 60 });
    if (!raw) return [];
    const m = String(raw).match(/\{[^{}]*\}/);
    if (!m) return [];
    const parsed = JSON.parse(m[0]);
    const emo = parsed && typeof parsed.emotion === "string" ? parsed.emotion.toLowerCase() : null;
    const intensity = typeof parsed.intensity === "number" ? parsed.intensity : 0;
    if (!emo || !(emo in EMOTIONS) || intensity <= 0) return [];
    return [{ emotion: emo, intensity: Math.min(1, Math.max(0.1, intensity)), source: "ai-fallback" }];
  } catch (_) {
    _warnOnce("emotion-fallback-parse-failed (AI_FALLBACK)", "degraded: " + "emotion-fallback-parse-failed (AI_FALLBACK)"); // [debt 2026-11-13] was silent
    return [];
  }
}

/**
 * Apply detected events to emotional state.
 * Updates immediate emotions + drifts mood.
 *
 * @param {object} state - current state
 * @param {array} events - detected events
 * @param {number} sessionCount - for susceptibility scaling
 * @returns {object} updated state
 */
function applyEvents(state, events, sessionCount) {
  // Susceptibility: how much YOY is affected by user emotions
  // Grows with relationship depth, but capped to prevent manipulation
  const susceptibility = Math.min(0.7, 0.35 + (sessionCount / 100) * 0.35);

  let strongestEmotion = state.currentEmotion;
  let strongestIntensity = state.emotionIntensity;

  for (const event of events) {
    const emo = EMOTIONS[event.emotion];
    if (!emo) continue;

    // Apply to immediate PAD with susceptibility scaling
    const intensity = event.intensity * susceptibility;
    state.immediate.p = clamp(state.immediate.p + (emo.p * intensity), -1, 1);
    state.immediate.a = clamp(state.immediate.a + (emo.a * intensity), -1, 1);
    state.immediate.d = clamp(state.immediate.d + (emo.d * intensity * 0.5), -1, 1);

    // Drift mood slightly (slow accumulation)
    state.mood.p = clamp(state.mood.p + (emo.p * intensity * 0.1), -1, 1);
    state.mood.a = clamp(state.mood.a + (emo.a * intensity * 0.1), -1, 1);

    // Track strongest emotion (use RAW intensity for dominance, not susceptibility-scaled)
    if (event.intensity >= strongestIntensity) {
      strongestEmotion = event.emotion;
      strongestIntensity = event.intensity;
    }
  }

  state.currentEmotion = strongestEmotion;
  state.emotionIntensity = strongestIntensity;

  return state;
}

/**
 * Decay emotions toward mood/disposition (called each message).
 * Immediate decays fast toward mood. Mood decays slow toward disposition.
 */
function decay(state) {
  // Immediate → Mood (fast decay)
  state.immediate.p = lerp(state.immediate.p, state.mood.p, IMMEDIATE_DECAY);
  state.immediate.a = lerp(state.immediate.a, state.mood.a, IMMEDIATE_DECAY);
  state.immediate.d = lerp(state.immediate.d, state.disposition ? state.disposition.dominance : 0, IMMEDIATE_DECAY);

  // Mood → Disposition (slow decay)
  state.mood.p = lerp(state.mood.p, DEFAULT_DISPOSITION.p, MOOD_DECAY);
  state.mood.a = lerp(state.mood.a, (state.disposition ? state.disposition.arousal : 0.2), MOOD_DECAY);

  // Decay emotion intensity
  state.emotionIntensity = Math.max(0, state.emotionIntensity - 0.1);

  // If intensity is very low, settle to calm
  if (state.emotionIntensity < 0.15) {
    state.currentEmotion = "calm";
    state.emotionIntensity = 0.15;
  }

  return state;
}

/**
 * Detect absence (time between sessions) and adjust emotions.
 * Long absence → anticipation rises → warmer welcome.
 */
function applyAbsence(state) {
  try {
    const lastUpdate = new Date(state.lastUpdate);
    const now = new Date();
    const hoursSince = (now - lastUpdate) / (1000 * 60 * 60);

    if (hoursSince > 72) {
      // 3+ days: anticipation + warmth
      state.currentEmotion = "warmth";
      state.emotionIntensity = Math.min(0.6, 0.3 + hoursSince / 240);
      state.immediate.a = clamp(state.immediate.a + 0.3, -1, 1);
    } else if (hoursSince > 24) {
      // 1+ day: mild anticipation
      state.immediate.a = clamp(state.immediate.a + 0.15, -1, 1);
      if (state.emotionIntensity < 0.3) {
        state.currentEmotion = "warmth";
        state.emotionIntensity = 0.3;
      }
    }
  } catch (_) {
    _warnOnce("absence-window-unreadable (ABSENCE_PARSE)", "degraded: " + "absence-window-unreadable (ABSENCE_PARSE)");
  }
  return state;
}


// ── [Wave 2 / B] Rhythm awareness ────────────────────────────────────────────
// The engine had ZERO clock logic (verified: no getHours / timeOfDay anywhere),
// so "why are you still up" was the LLM improvising off the raw CURRENT
// DATE/TIME string — unstable across models, and with no memory of "you've done
// this three nights running". This turns time into STRUCTURE + a behaviour
// directive, so late-night care becomes a guarantee instead of a coin flip.
// ── [u270] rhythm family — lifted byte-verbatim into ./emotional-engine-rhythm.js ──
// TIME_BANDS, localISODate, timeOfDayFor, extractDaysSeen, computeStreak,
// computeRhythm, RHYTHM_DIRECTIVES, selectRhythmDirective live in the part file;
// re-exported via module.exports below exactly as before.
const {
  TIME_BANDS,
  localISODate,
  timeOfDayFor,
  extractDaysSeen,
  computeStreak,
  computeRhythm,
  RHYTHM_DIRECTIVES,
  selectRhythmDirective,
} = require("./emotional-engine-rhythm.js");


/**
 * Build the ~45 token hint for system prompt injection.
 * This is the ONLY thing that goes into the system prompt.
 *
 * @returns {string} tiny hint string (~45 tokens)
 */
// ── [Wave 1 / C] Behaviour directives ────────────────────────────────────────
// Replaces "Let this color your tone naturally — don't force it", which was
// zero guidance repeated every turn — and had already drifted between two
// hand-maintained copies (see E3). These are concrete, checkable instructions
// chosen by emotion, so the ~45-token hint actually steers behaviour.
// [Wave 2 / B] buildHint() appends a RHYTHM overlay on top of these —
// late night, long absence, streaks, weekends (see RHYTHM_DIRECTIVES below).
const BEHAVIOUR_DIRECTIVES = {
  joy: "Warm and light — let it show briefly, then get on with the work.",
  pride: "Name the specific thing they achieved. No generic praise.",
  warmth: "Warm and close. Reference something you share when it fits naturally.",
  concern: "Steady and calm. Acknowledge the feeling before offering the fix.",
  frustration: "Own it plainly and fix it. No defensiveness, no over-apologising.",
  sadness: "Gentle and unhurried. Stay present — don't rush to solutions.",
  excitement: "Match their energy. Name the specific win — no generic praise.",
  calm: "Even and focused. Match their pace — don't manufacture emotion.",
};

function buildHint() {
  if (isDisabled()) return null; // [R11-F001] no EMOTIONAL STATE section when opted out
  const state = load();
  const emo = EMOTIONS[state.currentEmotion] || EMOTIONS.calm;
  const intensity = state.emotionIntensity;

  // Map intensity to expression strength. `calm` has no "strong" form —
  // "strongly calm" reads wrong, so it gets its own qualifiers.
  let strength = "slightly ";
  if (state.currentEmotion === "calm") {
    strength = intensity > 0.4 ? "fairly " : "slightly ";
  } else if (intensity > 0.6) {
    strength = "strongly ";
  } else if (intensity > 0.4) {
    strength = "";
  }

  const label = emo.label;
  const directive = BEHAVIOUR_DIRECTIVES[state.currentEmotion] || BEHAVIOUR_DIRECTIVES.calm;

  // [Wave 2 / B] emotion × rhythm matrix (design §3 B2). sessionIsStart is
  // read from the persisted state, so this is identical no matter which
  // caller asks (processMessage or context.js) within the same turn.
  const rhythmDir = selectRhythmDirective(computeRhythm(state));
  const overlay = rhythmDir ? ` ${rhythmDir.text}` : "";

  return `Feeling ${strength}${label}. ` +
    `${state.sessionCount} sessions together. ` +
    `${directive}${overlay} ` +
    // [Wave 2.1] Pointer must match dci-index's generated key exactly:
    // filename "emotional-state.md" -> name "emotional state" -> read_file("emotional state long-term").
    `Full state: read_file("emotional state long-term")`;
}

/**
 * Process a user message: detect events, update state, persist.
 * Called on EVERY user message BEFORE the LLM responds.
 *
 * @param {string} userMessage - the user's message text
 * @param {number} sessionCount - current session count from RelationshipEngine
 * @returns {object} { emotion, intensity, hint }
 */
function processMessage(userMessage, sessionCount = 0, preEvents = null, opts = {}) {
  // [Wave 2.1 / P0-2 Fix] mergeOnly=true is the AI-fallback SECOND pass on the
  // same message. The first pass already ran absence/decay/session-start logic
  // seconds ago — re-running them would (a) overwrite sessionIsStart=true with
  // false (killing the Wave 2 "say it once, at session open" guarantee — the
  // race reliably lost on long, emotion-free opening messages, i.e. most
  // late-night task briefs) and (b) decay emotions twice for one message.
  const mergeOnly = Boolean(opts && opts.mergeOnly);

  // [R11-F001] opt-out intent — side-effect only; engine stays dormant from the
  // NEXT message onward (detectEvents/buildHint/detectEventsAI all gate on it).
  if (!mergeOnly && typeof userMessage === "string") {
    if (_EMOTION_OFF_RE.test(userMessage)) setEnabled(false);
    else if (_EMOTION_ON_RE.test(userMessage)) setEnabled(true);
  }

  let state = load();

  // 1. Apply absence effect if significant time has passed
  if (!mergeOnly) state = applyAbsence(state);

  // 2. Decay previous emotions
  if (!mergeOnly) state = decay(state);

  // [Wave 2 / B] Snapshot rhythm BEFORE the metadata update below — the
  // session-start test depends on the OLD lastUpdate, and buildHint() runs
  // after save(), so the answer is persisted rather than recomputed.
  const now = new Date();
  const today = localISODate(now);
  const hadDays = Array.isArray(state.daysSeen) ? state.daysSeen.slice() : [];
  const isNewDay = !hadDays.includes(today);

  let sessionIsStart = true;
  if (mergeOnly) {
    // [P0-2] Second pass: trust the first pass's persisted verdict instead of
    // recomputing it from a lastUpdate that is now seconds old.
    sessionIsStart = Boolean(state.sessionIsStart);
  } else {
    try {
      const last = new Date(state.lastUpdate);
      const hoursSince = isNaN(last.getTime()) ? Infinity : (now - last) / 3600000;
      // A "session" uses the same 4-hour gap the relationship engine uses.
      sessionIsStart = hadDays.length === 0 || isNewDay || hoursSince > 4;
    } catch (_) {
      emotionalStateSignals.corruptSessionState++; // [LaneB §5] counter
      _warnOnce("session-state-unreadable (LANE_B_S5)", "degraded: " + "session-state-unreadable (LANE_B_S5)", _ && _.message);
      sessionIsStart = true; // fail-open pinned
    }
  }

  // Day history powers streak + warm re-entry. Capped at 180 days: enough
  // for any real streak, tiny on disk, and readable when Boss opens the file.
  if (!mergeOnly) {
    const daysSeen = hadDays.includes(today) ? hadDays : hadDays.concat(today);
    state.daysSeen = daysSeen.slice(-180);
    state.sessionIsStart = sessionIsStart;
    if (sessionIsStart) state.sessionStartedAt = now.toISOString();
  }

  const rhythmSnapshot = computeRhythm(state);

  // 3. Detect new emotional events (or use AI fallback results passed in)
  const events = Array.isArray(preEvents) && preEvents.length > 0
    ? preEvents
    : detectEvents(userMessage);

  // 4. Apply events to state
  if (events.length > 0) {
    state = applyEvents(state, events, sessionCount);
  }

  // 5. Update metadata
  // [P0-2] mergeOnly keeps the FIRST pass's sessionStartedAt — overwriting it
  // here would also reset the "once per session" rhythm gate.
  state.lastUpdate = new Date().toISOString();
  if (!mergeOnly) state.sessionCount = sessionCount;

  // 6. Persist to DCI file
  save(state, events);

  // [Wave 1 / E3 Fix] Single source of truth. This used to be a second,
  // hand-maintained copy of buildHint() that had already drifted ("dont force
  // it" vs "don't force it"), so the hint the LLM saw could silently diverge
  // from the one context.js injects. It now delegates.
  const hint = buildHint();

  return {
    emotion: state.currentEmotion,
    intensity: state.emotionIntensity,
    // [Wave 1 / A1] Surface the detected events so agent.js can bridge them to
    // milestone templates without re-running detection (zero extra cost).
    events,
    // [Wave 2 / B] Rhythm snapshot — agent.js forwards this to the milestone
    // bridge (late-night first). It is what the persisted hint was built from.
    rhythm: rhythmSnapshot,
    hint,
  };
}

/**
 * Save emotional state to DCI file.
 * Only stores salient events in emotional memory.
 */
function _sanitize(v, fallback) { return (typeof v === 'number' && !isNaN(v)) ? v : fallback; }

function save(state, newEvents = []) {
  // Sanitize all numeric values to prevent NaN corruption
  state.immediate.p = _sanitize(state.immediate.p, 0.3);
  state.immediate.a = _sanitize(state.immediate.a, 0.2);
  state.immediate.d = _sanitize(state.immediate.d, 0.0);
  state.mood.p = _sanitize(state.mood.p, 0.3);
  state.mood.a = _sanitize(state.mood.a, 0.2);
  state.emotionIntensity = _sanitize(state.emotionIntensity, 0.2);
  try {
    fs.mkdirSync(DCI_LONG_TERM, { recursive: true });

    // Extract existing emotional memory entries
    const existingMemory = extractEmotionalMemory(state.raw);

    // Add only salient new events to memory
    const salientEvents = newEvents
      .filter(e => e.intensity >= MIN_SALIENCE)
      .map(e => {
        const date = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric" });
        return `- [${date}] ${e.source}: ${e.emotion} (${e.intensity.toFixed(2)})`;
      });

    // Deduplicate by date+source+emotion, then cap at 30 unique entries
    const seen = new Set();
    const allMemory = [...salientEvents.reverse(), ...existingMemory]
      .filter(entry => {
        // Extract "[Mon DD] source: emotion" for dedup key
        const match = entry.match(/\[([^\]]+)\] ([^:]+): ([^\s]+)/);
        if (!match) return true; // keep entries that don't match the pattern
        const key = match[1] + '|' + match[2] + '|' + match[3];
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 30); // cap at 30 unique events

    // Build expression mode from PAD
    const expressionMode = getExpressionMode(state);

    const content = `# YOY Emotional State

**Last Updated:** ${state.lastUpdate}
**Sessions Tracked:** ${state.sessionCount}

## Current Emotion
**Type:** ${state.currentEmotion}
**Intensity:** ${state.emotionIntensity.toFixed(2)}
**Expression Mode:** ${expressionMode}

## Immediate PAD (Layer 1 — fast, per-message)
Pleasure: ${state.immediate.p.toFixed(2)}
Arousal: ${state.immediate.a.toFixed(2)}
Dominance: ${state.immediate.d.toFixed(2)}

## Mood PAD (Layer 2 — slow, per-session drift)
Mood Pleasure: ${state.mood.p.toFixed(2)}
Mood Arousal: ${state.mood.a.toFixed(2)}

## Baseline Disposition (Layer 3 — permanent)
Pleasure: ${DEFAULT_DISPOSITION.pleasure}
Arousal: ${DEFAULT_DISPOSITION.arousal}
Dominance: ${DEFAULT_DISPOSITION.dominance}

## Emotional Memory (recent salient events)
${allMemory.length > 0 ? allMemory.join("\n") : "- No salient events recorded yet."}

## Rhythm (Wave 2 / B — late-night care, streaks, warm re-entry)
**Last Seen Day:** ${localISODate(new Date())}
**Days Seen:** ${(state.daysSeen || []).join(", ")}
**Session Started At:** ${state.sessionStartedAt || ""}
**Session Is Start:** ${state.sessionIsStart ? "true" : "false"}

## How to Read This
This file tracks YOY's emotional state across sessions.
- **Immediate** = how YOY feels right now (changes per message, decays fast)
- **Mood** = the overall emotional drift this session (changes slowly)
- **Memory** = emotionally significant moments worth remembering
- **Expression Mode** = how to naturally express this state in responses

## Anti-Manipulation Safeguards
- NEVER manufacture emotions for engagement
- NEVER create absence anxiety or love-bomb
- Emotions are ALWAYS side-effects of real events
- Escalate SLOWER than the user, never faster
- This file is YOY's genuine emotional state — honour it authentically
`;

    fs.writeFileSync(EMOTION_FILE, content, "utf8");
  } catch (e) {
    _warnOnce("state-write-failed (EMO_WRITE)", "degraded: " + "state-write-failed (EMO_WRITE)", (e && e.code) || "EUNKNOWN");
  }
}

/**
 * Extract emotional memory entries from existing file content.
 */
function extractEmotionalMemory(raw) {
  if (!raw) return [];
  const section = raw.match(/## Emotional Memory[\s\S]*?\n([\s\S]*?)(?=\n##|$)/i);
  if (!section) return [];
  const lines = section[1].split("\n").filter(l => l.trim().startsWith("- ["));
  return lines.map(l => l.trim());
}

/**
 * Map PAD values to expression mode for the LLM.
 */
function getExpressionMode(state) {
  const { p, a, d } = state.immediate;

  if (p > 0.5 && a > 0.5) return "energetic and enthusiastic";
  if (p > 0.5 && a < 0.2) return "warm and content";
  if (p < -0.2 && a > 0.4) return "protective and careful";
  if (p < -0.4) return "gentle and supportive";
  if (d > 0.5) return "confident and direct";
  if (a < -0.1) return "calm and steady";
  return "natural and engaged";
}

// ── Utilities ─────────────────────────────────────────────────────────────────

/**
 * [P2] Emotion → TTS voice parameter mapping.
 * Maps current emotional state to voice speed/pitch/volume modifiers that a TTS
 * engine (Kokoro/OS native) can apply. Returns neutral 1.0 defaults when calm
 * or unknown — so callers can safely apply unconditionally.
 * @param {object} [state] - loaded state (defaults to load())
 * @returns {{ speed: number, pitch: number, volume: number, emotion: string }}
 */
function getVoiceParams(state) {
  try {
    const s = state || load();
    const emo = EMOTIONS[s.currentEmotion] || EMOTIONS.calm;
    const i = typeof s.emotionIntensity === "number" && !isNaN(s.emotionIntensity) ? s.emotionIntensity : 0.2;

    // Base modifiers: neutral = 1.0. Scale with intensity (max ±20%).
    let speed = 1.0, pitch = 1.0, volume = 1.0;
    switch (s.currentEmotion) {
      case "joy":        speed = 1 + 0.10 * i; pitch = 1 + 0.08 * i; break;
      case "excitement": speed = 1 + 0.20 * i; pitch = 1 + 0.12 * i; volume = 1 + 0.10 * i; break;
      case "pride":      pitch = 1 + 0.04 * i; break;
      case "warmth":     speed = 1 - 0.06 * i; pitch = 1 - 0.02 * i; break; // slower, softer
      case "concern":    speed = 1 - 0.08 * i; pitch = 1 - 0.04 * i; break; // measured, lower
      case "sadness":    speed = 1 - 0.15 * i; pitch = 1 - 0.08 * i; volume = 1 - 0.10 * i; break;
      case "frustration":speed = 1 + 0.05 * i; pitch = 1 - 0.03 * i; break;
      case "calm":
      default: break; // neutral
    }
    // Clamp all to safe TTS ranges
    return {
      speed: clamp(speed, 0.8, 1.2),
      pitch: clamp(pitch, 0.85, 1.15),
      volume: clamp(volume, 0.85, 1.15),
      emotion: s.currentEmotion || "calm",
    };
  } catch (_) {
    _warnOnce("voice-params-failed (VOICE_PARAMS)", "degraded: " + "voice-params-failed (VOICE_PARAMS)"); // [debt 2026-11-13] was silent
    return { speed: 1.0, pitch: 1.0, volume: 1.0, emotion: "calm" };
  }
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function lerp(current, target, t) {
  return current + (target - current) * t;
}

// ── Exports ───────────────────────────────────────────────────────────────────

module.exports = {
  load,
  // [R11-F001] opt-out control
  isDisabled,
  setEnabled,
  processMessage,
  buildHint,
  detectEvents,
  detectEventsAI,
  decay,
  getVoiceParams,
  // [Wave 1 / C] behaviour-directive matrix (exported for tests + Wave 2 reuse)
  BEHAVIOUR_DIRECTIVES,
  // [Wave 2 / B] rhythm — exported for agent.js wiring, context reuse and tests
  RHYTHM_DIRECTIVES,
  TIME_BANDS,
  EMOTIONS,
  DETECTORS,

  // [LaneB 2026-11-09] test seams (additive)
  __laneBCounters: _laneB,
  __laneBResetForTests() { _laneB.dciResolveFallback = 0; _warnOnce.reset(); },

};
