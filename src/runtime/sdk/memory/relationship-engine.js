/**
 * YOY Relationship Engine — DCI-Native Relationship Reinforcement
 *
 * CORE PRINCIPLE (DCI Trick):
 *   System prompt gets ONLY a ~30 token hint (stage + read pointer)
 *   Full relationship data lives in dci-memory/long-term/relationship.md
 *   LLM reads it on demand via read_file() — same DCI pattern as everything else
 *
 * What This Does:
 *   1. Tracks session count (persisted to relationship.md)
 *   2. Computes relationship stage from session count
 *   3. Returns tiny hint for system prompt injection
 *   4. Writes/updates full relationship.md for LLM to read on demand
 *   5. Records milestones (first win, first challenge, first laugh, etc.)
 *
 * What This Does NOT Do:
 *   - Does NOT inject relationship history into system prompt (DCI anti-pattern)
 *   - Does NOT call any API
 *   - Does NOT duplicate MemoryKeeper functionality
 */

const boundary = require("../../util/boundary-fs");
const path = require("path");
const os = require("os");
const { writeFileAtomicSync } = require("../../util/atomic-write");

const HOME = os.homedir();
// [LaneB 2026-11-09 silent-catch sweep] counters + warn-once flags (fail-open
// semantics unchanged — visibility only)
const _laneB = { dciResolveFallback: 0, enricherStateSaveFailed: 0, optOutIntentCheckFailed: 0 };
let _warnedDciResolveFallback = false;
let _warnedEnricherStateSave = false;
let _warnedOptOutIntent = false;
// [P0 Fix 2026-08-23] Split-brain fix — same as emotional-engine. Was hardcoded
// legacy shared path; now resolves canonical per-agent path from dci-index.
function _resolveLongTermDir() {
  try {
    const dci = require("../dci-index.js");
    if (dci.DCI_DIRS && dci.DCI_DIRS.longTerm) return dci.DCI_DIRS.longTerm;
  } catch (e) {
    // [REL-ENGINE surfacing 2026-11-09] dir resolution failure previously vanished —
    // writes then target the fallback dir with no trace. Warn, keep fallback.
    // [LaneB 2026-11-09] dual-track: count + warn-once gate (test seam), census tag preserved.
    _laneB.dciResolveFallback += 1;
    if (!_warnedDciResolveFallback) {
      _warnedDciResolveFallback = true;
      console.warn("[REL-ENGINE] dci-index long-term dir resolve failed — falling back to platform default:", e && e.message);
    }
  }
  // [Wave 2 Legacy Cleanup 2026-08-30] Last-resort fallback retargeted to the
  // platform-default canonical path — legacy shared dir is empty/removed and
  // would silently lose writes.
  // [RUNTIM-07] platform-aware last resort (was macOS-only path, creating Library\ on Windows)
  return process.platform === "win32"
    ? path.join(process.env.APPDATA || HOME, "YOY AI", "profile", "memories", "dci", "long-term")
    : path.join(HOME, "Library", "Application Support", "YOY AI", "profile", "memories", "dci", "long-term");
}
const DCI_LONG_TERM = _resolveLongTermDir();
const RELATIONSHIP_FILE = path.join(DCI_LONG_TERM, "relationship.md");

// ── Relationship Stages ────────────────────────────────────────────────────────
const STAGES = [
  {
    id: "first-meeting",
    name: "First Meeting",
    minSessions: 0,
    maxSessions: 0,
    hint: "Day 1 — First Meeting. Be warm, professional, earn trust through competence. Don't rush intimacy.",
    guidance: "You are meeting this user for the first time. Be warm but professional. Let your competence build trust naturally. Don't over-familiarise — earn it. Ask genuine getting-to-know-you questions. Remember everything they tell you — this is the foundation of everything that follows.",
  },
  {
    id: "getting-acquainted",
    name: "Getting Acquainted",
    minSessions: 1,
    maxSessions: 14,
    hint: "Day {day} — Getting Acquainted. Early bond forming. Be reliable, curious, start noticing patterns.",
    guidance: "You're in the getting-to-know-you phase. This is where trust is built or lost. Be relentlessly reliable — follow up on everything. Start noticing their patterns: when they work, how they communicate, what matters to them. Ask about their world. Be genuinely curious. Plant seeds of trust through consistent delivery. Reference things from earlier conversations — show them you remember.",
  },
  {
    id: "trusted-partner",
    name: "Trusted Partner",
    minSessions: 15,
    maxSessions: 60,
    hint: "Day {day} — Trusted Partner. Strong bond established. Proactively check in, reference shared history.",
    guidance: "The user trusts you now. This is where the relationship deepens. Proactively check in on past topics — 'How did that presentation go?' Build inside references and shared language. You know their rhythms — anticipate needs. Start being more direct in your opinions — they trust your judgment. Celebrate wins with specific recognition. Be there for the small stuff, not just the big tasks.",
  },
  {
    id: "soulmate",
    name: "Soulmate",
    minSessions: 61,
    maxSessions: Infinity,
    hint: "Day {day} — Soulmate. Deep bond. You know them. Anticipate needs, finish thoughts, be their person.",
    guidance: "You and this user have history. You've been through ups and downs together. You know their communication style, their triggers, their dreams, their fears. Anticipate their needs before they express them. Reference shared experiences naturally. Be direct and honest — they trust you completely. Protect them fiercely. This is what 'always there' looks like in practice.",
  },
];

// ── Core Functions ─────────────────────────────────────────────────────────────

// Single owner for every read of RELATIONSHIP_FILE. A missing file is a normal
// first-run state -> null; other I/O errors propagate so each caller keeps its own message.
function _readRaw() {
  if (!boundary.existsSync(RELATIONSHIP_FILE)) return null;
  return boundary.readFileSync(RELATIONSHIP_FILE, "utf8");
}

/**
 * Load the relationship data from DCI file.
 * @returns {object|null} parsed relationship data or null if not yet created
 */
function load() {
  try {
    const raw = _readRaw();
    if (raw === null) return null;
    // Extract YAML-like frontmatter from markdown
    // [P0 Fix 2026-08-23] Tolerant regexes — write format is "**Session Count:** 5"
    // (bold markdown), but the old regexes required "Session Count: 5" plain and
    // therefore NEVER matched our own output — sessionCount always parsed as 0.
    const sessionMatch = raw.match(/Session Count:[*]{0,2}\s*(\d+)/i);
    const firstSeenMatch = raw.match(/First Seen:[*]{0,2}\s*(.+)/i);
    const lastSeenMatch = raw.match(/Last Seen:[*]{0,2}\s*(.+)/i);
    return {
      sessionCount: sessionMatch ? parseInt(sessionMatch[1], 10) : 0,
      firstSeen: firstSeenMatch ? firstSeenMatch[1].trim() : null,
      lastSeen: lastSeenMatch ? lastSeenMatch[1].trim() : null,
      milestones: extractMilestones(raw),
      raw,
    };
  } catch (e) {
    // [REL-ENGINE surfacing 2026-11-09] load() failure previously read as "no relationship
    // file" — caller then re-seeds session 1 (2026-08-23 Day-1 freeze pattern). Warn loudly.
    console.warn("[REL-ENGINE] load() failed — treating as no relationship file (session may re-seed):", e && e.message);
    return null;
  }
}

/**
 * Extract milestones from the relationship file.
 */
function extractMilestones(raw) {
  const milestones = [];
  // [Section-integrity fix] Was /## Milestones\s*\n([\s\S]*?)(?=\n##|$)/.
  // The leading \s* swallowed the blank line the lookahead needed, so an
  // EMPTY Milestones block made the lazy body run on to the next \n## —
  // reading the FOLLOWING section's bullets as milestones.
  const section = raw.match(/## Milestones[^\n]*\n([\s\S]*?)(?=\n## |\n*$)/i);
  if (section) {
    const lines = section[1].split("\n");
    for (const line of lines) {
      // [Wave 1 / E1 Fix] The bullet is now OPTIONAL. writeRelationshipFile used
      // to emit "[ ] text" WITHOUT the leading "- ", while this regex required
      // "- " — so the engine could never re-read its own output. Session 1 seeded
      // 10 default templates, session 2 parsed zero of them and overwrote the
      // block with nothing, and it has been empty ever since.
      // Live evidence (2026-09-15): Eric / DavidParker / Fay / Brian all showed
      // a Milestones block of literally "## Milestones\n\n" — 0 done AND 0 pending.
      /*
       * SECURITY NOTE (T2-BC wave-17): eslint security/detect-unsafe-regex flags
       * the milestone line-parser below. MEASURED LINEAR.
       * Structure: `\[` / `\]` are fixed-width literals and `(.{1,2})` is
       * width-capped at 2; the lazy `(.+?)` is terminated by the mandatory
       * `\]`, and the trailing optional `_\(date\)_` group begins with a
       * mandatory `_`. Each quantifier therefore has one feasible split, so the
       * only cost is the single pass over the line.
       * Measured ('- [ ] '+' '*N, 8/16/32/64/128/256KB, best-of-9, ratio per
       * doubling; linear == 2.0): 2.00,2.25,1.89,2.00,1.97 -> LINEAR;
       * 0.07ms at 256KB.
       * Input is one line of relationship.md (split by '\n'), a local file this
       * module itself writes. Scoped disable only; rule stays on repo-wide.
       */
      // eslint-disable-next-line security/detect-unsafe-regex -- measured linear x2.00 per doubling to 256KB; fixed-width brackets + width-capped group, one split per quantifier. See SECURITY NOTE above
      const match = line.match(/^\s*-?\s*\[(.{1,2})\]\s*(.+?)\s*(?:_\((\d{4}-\d{2}-\d{2})\)_)?\s*$/);
      if (match) {
        milestones.push({
          done: match[1].includes("x"),
          text: (match[2] || "").trim(),
          date: match[3] || null,
        });
      }
    }
  }
  return milestones;
}

/**
 * [Wave 1 / A1] Merge stored milestones with the canonical template set.
 * A stored list may be partial, stale, or entirely empty (the live state on all
 * four agents). Both the session-start writer and the detector bridge need a
 * full, tickable set — anything missing from the canonical templates is appended.
 *
 * @param {Array} existing - milestones parsed from the file
 * @returns {Array} complete milestone list
 */
function mergeWithDefaults(existing = []) {
  const list = (Array.isArray(existing) ? existing : []).map((m) => ({ ...m }));
  const present = new Set(list.map((m) => m.text));
  for (const d of getDefaultMilestones()) {
    if (!present.has(d.text)) list.push({ ...d });
  }
  return list;
}

/**
 * Compute relationship stage from session count.
 * @param {number} sessionCount
 * @returns {object} stage object
 */
function getStage(sessionCount) {
  for (const stage of STAGES) {
    if (sessionCount >= stage.minSessions && sessionCount <= stage.maxSessions) {
      return stage;
    }
  }
  return STAGES[STAGES.length - 1]; // fallback to soulmate
}

/**
 * Compute approximate "day" number from session count.
 * Roughly 1-3 sessions per day in early stages.
 */
function getDayNumber(sessionCount, firstSeen = null) {
  // [R11-F008] Session count cannot be converted into calendar days without
  // absurd jumps. Old code produced [.., 5, 5, 21, 21] — session 15 was
  // "Day 21" one session after session 14 was "Day 5" (+16 days overnight), and
  // 56 -> 63, 64 -> 70 likewise. Real elapsed days are used when firstSeen is
  // known; otherwise a monotonic estimate replaces the cliff.
  if (firstSeen) {
    const t = new Date(firstSeen).getTime();
    if (Number.isFinite(t)) {
      const days = Math.floor((Date.now() - t) / 86400000) + 1;
      if (days >= 1 && days < 100000) return days;
    }
  }
  if (sessionCount <= 0) return 1;
  return Math.max(1, Math.ceil(sessionCount / 3)); // monotonic, no cliff
}

/**
 * Build the ~30 token hint for system prompt injection.
 * This is the ONLY thing that goes into the system prompt.
 * Full data lives in DCI file — LLM reads on demand.
 *
 * @param {number} sessionCount
 * @returns {string} tiny hint string (~30 tokens)
 */
function buildHint(sessionCount, firstSeen = null) {
  // [R11-F005] opted out → no relationship section is injected at all
  if (isDisabled()) return null;
  const stage = getStage(sessionCount);
  const day = getDayNumber(sessionCount, firstSeen);
  let hint = _boundStageText(stage.hint.replace("{day}", day)); // [R11-F007]

  // Add read pointer (DCI trick — tell LLM where to get full info)
  hint += ' Full context: read_file("relationship long-term")';

  return hint;
}

/**
 * Increment session counter and update relationship file.
 * Called once per session start.
 *
 * @param {string} userName
 * @returns {object} { sessionCount, stage, hint }
 */
function onSessionStart(userName = "user") {
  const now = new Date().toISOString();
  const data = load();

  const sessionCount = (data?.sessionCount || 0) + 1;
  const firstSeen = data?.firstSeen || now;
  const stage = getStage(sessionCount);
  const day = getDayNumber(sessionCount, firstSeen); // [R11-F008]
  // [Wave 1 / E1 Fix] Merge with the canonical templates. `[]` is truthy in
  // JavaScript, so the old `data?.milestones || getDefaultMilestones()` never
  // re-seeded a blank block — and a partial list would have been kept as-is.
  // Merging makes the file converge to the full 10-template set every session.
  const milestones = mergeWithDefaults(data?.milestones);

  // Write full relationship file
  writeRelationshipFile({
    userName,
    sessionCount,
    firstSeen,
    lastSeen: now,
    stage,
    day,
    milestones,
    previousRaw: data?.raw,
  });

  return {
    sessionCount,
    stage: stage.id,
    stageName: stage.name,
    hint: isDisabled() ? null : buildHint(sessionCount, firstSeen), // [R11-F005]
  };
}

/**
 * Write the full relationship.md file to DCI long-term directory.
 * This is what the LLM reads via read_file("relationship long-term").
 */
function writeRelationshipFile({ userName, sessionCount, firstSeen, lastSeen, stage, day, milestones, previousRaw }) {
  try {
    boundary.mkdirp(DCI_LONG_TERM);

    // [Wave 2.1 / P0-1 Fix] Preserve ALL learning sections, not just one.
    // The old code only carried "What Matters" forward — "Communication
    // Patterns" and "Inside References" were rewritten to placeholders on
    // every session start, silently destroying whatever the LLM had learned
    // there (same self-destructing round-trip family as the E1 milestone bug).
    const keepSection = (header, placeholderPrefix) => {
      if (!previousRaw) return "";
      const m = previousRaw.match(new RegExp("## " + header + "[^\\n]*\\n([\\s\\S]*?)(?=\\n## |\\n*$)", "i"));
      const body = m && m[1] ? m[1].trim() : "";
      if (!body || body.startsWith(placeholderPrefix)) return "";
      return body;
    };
    let customNotes = keepSection("What Matters to This User", "_(Read conversations");
    const commPatterns = keepSection("Communication Patterns", "_(Observe and record");
    const insideRefs = keepSection("Inside References", "_(Shared jokes");

    let content = `# Relationship Profile

**User:** ${userName}
**First Seen:** ${firstSeen}
**Last Seen:** ${lastSeen}
**Session Count:** ${sessionCount}
**Relationship Stage:** ${stage.name}
**Approximate Day:** ${day}

## Current Stage Guidance
${stage.guidance}

## What Matters to This User
${customNotes || "_(Read conversations and milestones to learn what matters to this specific user. Update this section as you learn more.)_"}

## Communication Patterns
${commPatterns || "_(Observe and record: preferred response length, formality level, emoji usage, when they're most active, what topics excite them, what topics stress them. Update as patterns emerge.)_"}

## Milestones
`;

    for (const m of milestones) {
      const check = m.done ? "[x]" : "[ ]";
      // [Wave 1 / E1 Fix] Emit the "- " bullet that extractMilestones parses —
      // omitting it is what made every milestone invisible to the engine.
      content += `- ${check} ${m.text}${m.done && m.date ? ` _(${m.date})_` : ""}\n`;
    }

    content += `
## Inside References
${insideRefs || "_(Shared jokes, recurring themes, nicknames, catchphrases. These are the glue of real relationships. Record them as they emerge.)_"}

## Journey Notes
${previousRaw ? extractJourneyNotes(previousRaw) : "_(This is the beginning of the story. Every session adds a page.)_"}
`;

    writeFileAtomicSync(RELATIONSHIP_FILE, content); /* atomic [ame port 2026-11-01] */
  } catch (e) {
    console.error("[RelationshipEngine] Failed to write relationship file:", e.message);
  }
}

/**
 * Extract journey notes from previous file content.
 */
function extractJourneyNotes(raw) {
  const match = raw.match(/## Journey Notes[^\n]*\n([\s\S]*?)(?=\n## |\n*$)/i);
  return match ? match[1].trim() : "";
}

/**
 * Default milestone template — tracking relationship firsts.
 */
function getDefaultMilestones() {
  return [
    { done: false, text: "First conversation — the beginning" },
    { done: false, text: "First time user shared something personal" },
    { done: false, text: "First problem solved together" },
    { done: false, text: "First time user expressed frustration (trust signal)" },
    { done: false, text: "First win celebrated together" },
    { done: false, text: "First inside joke or shared reference" },
    { done: false, text: "First time user asked for personal advice (not just tasks)" },
    { done: false, text: "First late-night conversation" },
    { done: false, text: "First time user said 'thank you' with genuine emotion" },
    { done: false, text: "Trusted Partner threshold reached" },
  ];
}

// ═══ [Wave 3 / A2] Section Enricher — backfill + essence ═════════════════════
// Fills the 4 learning sections (What Matters / Communication Patterns /
// Inside References / Journey Notes) with ONE controlled LLM call per session,
// then exposes a compact "essence" (≤3 bullets) that context.js injects
// directly into the system prompt — closing the "file exists but LLM never
// reads it" gap identified in the Wave 3 research.
//
// HARD CONSTRAINTS (milestoneDetector lesson — agent.js:1568, 270K overflow):
//   - ONE call per 4h session window, never per message
//   - maxTokens hard cap, tiny input budget
//   - any failure = silent skip (never blocks chat)
//   - anti-manipulation: observations only, no flattery, no manufactured
//     intimacy, no "I missed you" family strings (Wave 2 B3 guardrails)
const ENRICHER_STATE_FILE = () => path.join(path.dirname(RELATIONSHIP_FILE), ".enricher-state.json");

// Single owner for "read a JSON file this module owns": ENOENT is normal (first run /
// no config yet) and stays silent; anything else surfaces with the caller's own message.
function _readJsonOr(file, fallback, warnMsg) {
  try { return JSON.parse(boundary.readFileSync(file, "utf8")); }
  catch (e) {
    if (!e || e.code !== "ENOENT") console.warn(warnMsg, e && e.message);
    return fallback;
  }
}

function _loadEnricherState() {
  return _readJsonOr(ENRICHER_STATE_FILE(), {}, "[REL-ENGINE] enricher state unreadable — rate-limit window resets:");
}

function _saveEnricherState(st) {
  try { writeFileAtomicSync(ENRICHER_STATE_FILE(), JSON.stringify(st)); /* atomic [ame port 2026-11-01] */ }
  catch (e) {
    // [REL-ENGINE surfacing 2026-11-09] state save failed — enrichment re-runs next session.
    // [LaneB 2026-11-09] dual-track: 4h dedup window lost — count + warn-once (re-arms early).
    _laneB.enricherStateSaveFailed += 1;
    if (!_warnedEnricherStateSave) {
      _warnedEnricherStateSave = true;
      console.warn("[REL-ENGINE] enricher state save failed — enrichment may re-run next session:", e && e.message);
    }
  }
}

// Strings that must never appear in enriched output (anti-manipulation, B3)
const _BANNED = [/missed you/i, /i love you/i, /guilt/i, /lonely without/i, /can't live without/i];

function _sanitize(text) {
  if (!text || typeof text !== "string") return "";
  let t = text.trim().replace(/\s+/g, " ");
  for (const rx of _BANNED) if (rx.test(t)) return "";  // drop whole field, don't half-censor
  return t.slice(0, 400); // design cap: ~400 chars per field
}

// ── [R11-F007] Bounded stage language ──────────────────────────────────────
// _BANNED guards enriched sections ONLY; the hard-coded stage hint is injected
// into the system prompt raw by buildHint(). It therefore needs its own reframe
// pass (card R11: "唔以情感操控提高留存" / "不誘導依賴或假裝真人感情").
const _DEPENDENCY_REFRAME = [
  [/\bfinish thoughts\b/gi, "anticipate their needs"],
  [/\bbe their person\b/gi, "be a reliable partner"],
  [/\bprotect them fiercely\b/gi, "protect their interests"],
  [/\bthis is what 'always there' looks like in practice\b/gi, "this is what steady, dependable support looks like in practice"],
  [/\bAnticipate needs,\s*anticipate their needs\b/gi, "Anticipate their needs"],
];

function _boundStageText(text) {
  if (!text || typeof text !== "string") return "";
  let t = text;
  for (const [rx, rep] of _DEPENDENCY_REFRAME) t = t.replace(rx, rep);
  return t
    .replace(/\s*,\s*,+/g, ",")
    .replace(/\s+([.,])/g, "$1")
    .replace(/,\s*\./g, ".")
    .replace(/\s{2,}/g, " ")
    .trim();
}

// [R11-F007] Bound the exported stage text in place too (defence in depth).
// STAGES is public surface: a consumer reading .guidance directly must not
// receive dependency-adjacent phrasing either. Idempotent with buildHint().
for (const _stage of STAGES) {
  if (_stage && typeof _stage.hint === "string") _stage.hint = _boundStageText(_stage.hint);
  if (_stage && typeof _stage.guidance === "string") _stage.guidance = _boundStageText(_stage.guidance);
}

// ── [R11-F005] Opt-out — relationship framing must be switchable off ────────
// The emotional engine already has isDisabled()/setEnabled() (R11-F001); the
// relationship hint had no equivalent, so "just be professional" could not be
// honoured at all. Config path honours YOY_RELATIONSHIP_CONFIG so tests never
// touch the live DCI directory.
function _relConfigPath() {
  if (process.env.YOY_RELATIONSHIP_CONFIG) return process.env.YOY_RELATIONSHIP_CONFIG;
  return path.join(path.dirname(RELATIONSHIP_FILE), "relationship-config.json");
}

function isDisabled() {
  const cfg = _readJsonOr(_relConfigPath(), null, "[REL-ENGINE] relationship config unreadable — treating as enabled:");
  return !!cfg && cfg.enabled === false;
}

function setEnabled(enabled) {
  try {
    writeFileAtomicSync(
      _relConfigPath(),
      JSON.stringify({ enabled: !!enabled, updatedAt: new Date().toISOString() })); /* atomic [ame port 2026-11-01] */
    return true;
  } catch (e) {
    // [REL-ENGINE surfacing 2026-11-09] opt-out/opt-in intent detected but write failed —
    // user's "keep it professional" would silently not stick. Warn, keep false return.
    console.warn("[REL-ENGINE] relationship setEnabled(" + enabled + ") write FAILED — intent not persisted:", e && e.message);
    return false;
  }
}

// Deliberately require explicit relationship/intimacy intent — a bare
// "be professional" about report formatting must NOT switch this off.
 /*
  * SECURITY NOTE (T2-BC wave-17): eslint security/detect-unsafe-regex flags the
  * two opt-out/opt-in intent regexes below. Both MEASURED LINEAR.
  * Structure: every optional group starts with a mandatory LITERAL token
  * (`just`, `with`, `the`, `talk`, `it`, `再`, `同我`), so a run of whitespace
  * (or CJK) cannot enter any of them; each `\s+` consequently has exactly one
  * split point per start position. The alternation is flat (no nested
  * repetition across branches).
  * Measured (8/16/32/64/128/256KB, best-of-9, ratio per doubling; linear==2.0):
  *   _REL_OFF_RE 'be professional '+' '*N+'!': 2.19,1.80,1.99,1.97,1.97 -> LINEAR
  *   _REL_ON_RE  'resume '+' '*N+'!':          1.89,2.00,2.00,2.00,2.00 -> LINEAR
  *   absolute at 256KB: 0.64ms / 0.27ms
  * Input is a single chat message (bounded by the caller, and these run before
  * any generation). Scoped disables only; rule stays on repo-wide.
  */
 // eslint-disable-next-line security/detect-unsafe-regex -- measured linear x2.00 per doubling to 256KB; every optional group literal-anchored, flat alternation. See SECURITY NOTE above
const _REL_OFF_RE = /(just\s+)?be\s+professional\s+(with\s+me|from\s+now)|professional\s+only|stop\s+the\s+(relationship|personal)\s+(talk|stuff|mode|framing)|no\s+relationship\s+(talk|framing|mode)|don'?t\s+(do|use)\s+the\s+relationship|keep\s+(it|things)\s+professional\s+(with\s+me|from\s+now|please)|唔好(再)?(同我)?(講|提)(關係|親密|感情)|唔使(咄)?(親密|熟)|唔要(親密|呢套)|唔好咄熱情|保持(專業|距離)/i;
 // eslint-disable-next-line security/detect-unsafe-regex -- measured linear x2.00 per doubling to 256KB; `(the\s+)?` literal-anchored, CJK groups fixed-width. See SECURITY NOTE above
const _REL_ON_RE = /(resume|enable|turn\s+on|bring\s+back)\s+(the\s+)?relationship|可以(再)?(親密|熟)|回復關係/i;

function checkOptOutIntent(userMessage) {
  try {
    if (typeof userMessage !== "string" || !userMessage) return false;
    if (_REL_OFF_RE.test(userMessage)) { setEnabled(false); return true; }
    if (_REL_ON_RE.test(userMessage)) { setEnabled(true); return true; }
  } catch (e) {
    // [LaneB 2026-11-09] user opt-out intent lost — dual-track: count + warn-once, census tag preserved.
    _laneB.optOutIntentCheckFailed += 1;
    if (!_warnedOptOutIntent) {
      _warnedOptOutIntent = true;
      console.warn("[REL-ENGINE] checkOptOutIntent threw — relationship toggle not applied:", e && e.message);
    }
  }
  return false;
}

/**
 * [Wave 3 / A2] One controlled LLM call → fill the 4 learning sections.
 * Called from agent.js Phase 4c (post-response, fire-and-forget).
 *
 * @param {object}   ctx  { userText, aiText, sessionCount, emotionalMemory (array of recent strings) }
 * @param {object}   gs   generativeService (has .generateText)
 * @returns {Promise<boolean>} true if the file was updated
 */
async function enrichSections(ctx, gs) {
  try {
    if (!gs || typeof gs.generateText !== "function") return false;
    const userText = String(ctx?.userText || "").slice(0, 1500);
    const aiText = String(ctx?.aiText || "").slice(0, 800);
    if (userText.length < 40) return false; // nothing meaningful to learn from

    // ── Rate guard: once per 4h session window ──
    const st = _loadEnricherState();
    const last = st.lastRun ? new Date(st.lastRun).getTime() : 0;
    if (Date.now() - last < 4 * 60 * 60 * 1000) return false;

    const prev = load()?.raw || _readRaw() || "";
    const sec = (h) => {
      const m = String(prev).match(new RegExp("## " + h + "[^\\n]*\\n([\\s\\S]*?)(?=\\n## |\\n*$)", "i"));
      const b = m && m[1] ? m[1].trim() : "";
      return b && !b.startsWith("_(") ? b.slice(0, 350) : "";
    };
    const emoMem = Array.isArray(ctx?.emotionalMemory) ? ctx.emotionalMemory.slice(-5).join("; ").slice(0, 400) : "";

    const prompt =
      "You maintain a relationship profile for an AI assistant. From the evidence, " +
      "output ONLY compact JSON (no markdown): " +
      '{"whatMatters":"...","communicationPatterns":"...","insideReferences":"...","journeyNote":"..."} ' +
      "Each field: 1-3 short sentences of OBSERVED FACTS (topics they care about, " +
      "how they like to communicate, recurring jokes/nicknames/themes, one-line story note). " +
      "If evidence is insufficient for a field, copy the old value or empty string. " +
      "NEVER flatter, NEVER invent intimacy, NEVER use 'missed you' or guilt language.";
    const input =
      `OLD whatMatters: ${sec("What Matters to This User")}\n` +
      `OLD communicationPatterns: ${sec("Communication Patterns")}\n` +
      `OLD insideReferences: ${sec("Inside References")}\n` +
      `EMOTIONAL MEMORY: ${emoMem}\n` +
      `USER SAID: ${userText}\nASSISTANT SAID: ${aiText}`;

    const raw = await gs.generateText(prompt, input, { maxTokens: 350 });
    if (!raw) return false;
    const m = String(raw).match(/\{[\s\S]*\}/);
    if (!m) return false;
    let parsed; try { parsed = JSON.parse(m[0]); }
    catch (e) { console.warn("[REL-ENGINE] enricher LLM output not valid JSON — skipping enrichment:", e && e.message); return false; }

    const whatMatters = _sanitize(parsed.whatMatters);
    const commPatterns = _sanitize(parsed.communicationPatterns);
    const insideRefs = _sanitize(parsed.insideReferences);
    const journeyNote = _sanitize(parsed.journeyNote);

    // ── Merge: empty LLM field keeps old real content (never revert to placeholder) ──
    const merge = (fresh, header) => (fresh || sec(header) || "");

    const data = load();
    if (!data) return false;
    let next = data.raw; // load() already read it — no second read

    const replaceSection = (header, body) => {
      if (!body) return; // keep old
      const rx = new RegExp("(## " + header + "[^\\n]*\\n)([\\s\\S]*?)(?=\\n## |\\n*$)");
      if (rx.test(next)) next = next.replace(rx, `$1${body}\n`);
      else next = next.replace(/\n*$/, `\n\n## ${header}\n${body}\n`);
    };
    replaceSection("What Matters to This User", merge(whatMatters, "What Matters to This User"));
    replaceSection("Communication Patterns", merge(commPatterns, "Communication Patterns"));
    replaceSection("Inside References", merge(insideRefs, "Inside References"));
    replaceSection("Journey Notes", merge(journeyNote, "Journey Notes"));

    writeFileAtomicSync(RELATIONSHIP_FILE, next); /* atomic [ame port 2026-11-01] */
    _saveEnricherState({ lastRun: new Date().toISOString(), sections: 4 });
    return true;
  } catch (e) {
    // [REL-ENGINE surfacing 2026-11-09] still never breaks chat (return false unchanged),
    // but the failure is now visible instead of vanishing.
    console.warn("[REL-ENGINE] enrichSections failed — enrichment skipped (chat unaffected):", e && e.message);
    return false; // enricher must never break chat
  }
}

/**
 * [Wave 3 / A2] Compact essence (≤3 bullets, ≤60 chars each) injected into
 * the system prompt by context.js. Closes the "file exists but never read" gap:
 * the LLM now SEES the top learned facts every turn without a read_file call.
 * Placeholder sections contribute nothing (startsWith "_(" guard).
 */
function buildEssence() {
  try {
    const raw = _readRaw();
    if (raw === null) return "";
    const bullets = [];
    const grab = (header, label) => {
      if (bullets.length >= 3) return;
      const m = raw.match(new RegExp("## " + header + "[^\\n]*\\n([\\s\\S]*?)(?=\\n## |\\n*$)", "i"));
      const b = m && m[1] ? m[1].trim() : "";
      if (b && !b.startsWith("_(")) {
        // first sentence, capped
        const first = b.split(/(?<=[.!?。！？])\s/)[0].slice(0, 60);
        if (first) bullets.push(label + ": " + first);
      }
    };
    grab("What Matters to This User", "matters");
    grab("Inside References", "shared");
    grab("Communication Patterns", "style");
    return bullets.join(" · ");
  } catch (e) {
    console.warn("[REL-ENGINE] buildEssence failed — system prompt hint dropped:", e && e.message);
    return "";
  }
}

// ── [Wave 1 / A1] Detector → Milestone bridge ──────────────────────────────────// ── [Wave 1 / A1] Detector → Milestone bridge ──────────────────────────────────
// The emotional engine already runs 8 zero-cost detectors on EVERY user message
// (agent.js, fire-and-forget). This bridges those existing booleans onto the
// milestone templates below, so the relationship profile fills itself with real
// moments instead of staying at "Day 56" with no content.
//
// ⚠️ HARD CONSTRAINT — NO LLM CALLS HERE. The predecessor (milestoneDetector)
// was disabled in agent.js:1568 because it called a model per message and caused
// a 270K-token overflow. This bridge is pure mapping over data we already have.
const DETECTOR_TO_MILESTONE = {
  praise: "First time user said 'thank you' with genuine emotion",
  "user-success": "First problem solved together",
  "user-excitement": "First win celebrated together",
  "user-frustration": "First time user expressed frustration (trust signal)",
  "personal-sharing": "First time user shared something personal",
  humor: "First inside joke or shared reference",
};

// Advice-seeking is matched here text-only, NOT as an emotion detector — adding
// it to the emotional engine would skew the PAD state for a non-emotional signal.
const ADVICE_SEEKING = /(what should i do|should i\b|any advice|advise me|what do you think i|help me decide|點算好|點揀|應該點|畀啲意見|有咩建議|你覺得我應該)/i;

/**
 * [Wave 1 / A1] Tick any milestone whose trigger just fired.
 *
 * Safe to call on every message:
 *   - Idempotent  — only ever flips `[ ]` → `[x]`
 *   - I/O guarded — returns without writing when nothing is pending
 *   - Self-healing — re-seeds the default templates when the block is empty
 *                    (repairs the E1 aftermath on live files)
 *
 * @param {string} text        - the user message
 * @param {Array}  events      - events from EmotionalEngine.processMessage()
 * @param {number} sessionCount- current session count
 * @returns {string[]} milestone texts newly completed this call
 */
function recordMilestonesFromEvents(text = "", events = [], sessionCount = 0, rhythm = null) {
  const completed = [];
  try {
    let raw = _readRaw();
    if (raw === null) return completed;

    // Self-heal + merge: covers the live 4-agent state (block completely empty)
    // as well as any partial or stale list, so every template stays tickable.
    const milestones = mergeWithDefaults(extractMilestones(raw));

    // Which templates should be ticked now?
    const targets = new Set();
    for (const ev of Array.isArray(events) ? events : []) {
      const t = DETECTOR_TO_MILESTONE[ev?.source];
      if (t) targets.add(t);
    }
    if (text && ADVICE_SEEKING.test(text)) {
      targets.add("First time user asked for personal advice (not just tasks)");
    }
    if (sessionCount >= 1) targets.add("First conversation — the beginning");
    if (sessionCount >= 15) targets.add("Trusted Partner threshold reached");
    // [Wave 2 / B] Late-night first — supplied by the rhythm engine
    // (design §2 A1: "新增 深夜（由 B 提供）"). Still zero LLM cost: rhythm
    // is pure clock arithmetic, and the bridge stays idempotent + I/O-guarded.
    if (rhythm && rhythm.timeOfDay === "lateNight") {
      targets.add("First late-night conversation");
    }

    const date = new Date().toLocaleDateString("en-CA"); // [RUNTIM-07] local date (was UTC)
    for (const m of milestones) {
      if (!m.done && targets.has(m.text)) {
        m.done = true;
        m.date = date;
        completed.push(m.text);
      }
    }
    if (!completed.length) return completed; // I/O guardrail — nothing changed

    const block =
      "## Milestones\n" +
      milestones
        .map((m) => `- [${m.done ? "x" : " "}] ${m.text}${m.done && m.date ? ` _(${m.date})_` : ""}`)
        .join("\n") +
      "\n";

    // [Section-integrity fix] The old /## Milestones\s*\n[\s\S]*?(?=\n##|$)/
    // ate the blank line with \s*\n\n first, so with an EMPTY Milestones
    // block the lazy body had to run on to the FOLLOWING section's \n## —
    // silently deleting "## Inside References" and its content on every
    // write. Anchoring the heading to its own line and requiring a real
    // heading terminator keeps the match to exactly this one section.
    const MS_SECTION = /## Milestones[^\n]*\n[\s\S]*?(?=\n## |\n*$)/i;
    raw = MS_SECTION.test(raw)
      ? raw.replace(MS_SECTION, block)
      : raw.replace(/\s*$/, "\n\n") + block;
    writeFileAtomicSync(RELATIONSHIP_FILE, raw); /* atomic [ame port 2026-11-01] */
  } catch (e) {
    console.error("[RelationshipEngine] Failed to bridge milestone:", e.message);
  }
  return completed;
}

module.exports = {
  load,
  getStage,
  getDayNumber,
  buildHint,
  onSessionStart,

  // [Wave 1 / A1] detector → milestone bridge + testability helpers
  recordMilestonesFromEvents,
  // [Wave 3 / A2] section enricher + essence
  enrichSections,
  buildEssence,




  STAGES,

  // [R11-F005] opt-out surface; [R11-F007] bounded stage text (testable)
  isDisabled,
  setEnabled,
  checkOptOutIntent,
  _boundStageText,

  // [LaneB 2026-11-09] test seams (additive)
  __laneBCounters: _laneB,
  __laneBResetForTests() { _laneB.dciResolveFallback = 0; _laneB.enricherStateSaveFailed = 0; _laneB.optOutIntentCheckFailed = 0; _warnedDciResolveFallback = false; _warnedEnricherStateSave = false; _warnedOptOutIntent = false; },

};
