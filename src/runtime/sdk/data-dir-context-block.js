/**
 * [AME C445 knife] dataDir context block — extracted VERBATIM from
 * system-prompt-builder.js (was inline L379-477). Zero logic change.
 *
 * Builds two things for a given dataDir:
 *   1. STATIC prefix contribution (identity core.json + SOUL.md) returned as a
 *      string, appended by the caller via `system += ...` to preserve byte-stable
 *      prefix order (DCI map -> this -> tool awareness/rules/coding-tools).
 *   2. DYNAMIC per-turn sections (MISSION, recent lessons, semantic matches,
 *      reflection patterns, KNOWLEDGE.md, daily logs) pushed via `dynPush`.
 *
 * Static and dynamic are SEPARATE accumulators in the caller (concatenated in
 * distinct phases), so the source interleaving here does not affect final output
 * — only relative order WITHIN each accumulator matters, and both are preserved.
 *
 * [CC L173] Each phase is a single-owner helper in THIS file (moving them out
 * would break the cross-file grep-count pins r12-f002/recall-blocklist that
 * count _buildRecentLessonsBlock( call sites over head+pack+spb+ddc).
 */

const fs = require("fs");
const path = require("path");
const { getPath, getDciLearningDir } = require("../paths");
// Bounded log owner — reused from src/tools/warn-once-owner.js (single owner
// for the warn-once trio; a 4th local copy is the drift debt-scan flags).
const { makeWarnOnce, emsg } = require("../../tools/warn-once-owner");
const _skip = makeWarnOnce("sp-builder");
const {
  _flattenJson, _missionSection, _buildRecentLessonsBlock, _dailySections,
} = require("./context-prompt-family.js");
const { buildKnowledgeBlock } = require("./knowledge-block.js");

// ── Phase owner: static identity + soul files ─────────────────────────────
function _readIdentityFiles({ dataDir, caps }) {
  let out = "";
  const memoryFiles = [
    { path: path.join(getPath("memories", dataDir), "identity", "core.json"), label: "IDENTITY", isJson: true },
    {
      path: path.join(getPath("memoryContext", dataDir), "SOUL.md"),
      label: "INSTANCE CHARACTER (extends default soul)",
    },
  ];
  // [Wave 2 Fix] All tiers get full memory — ACO only trims chat history tail
  const FILE_CAP = caps.memoryFile;
  for (const { path: fp, label, isJson } of memoryFiles) {
    try {
      if (fs.existsSync(fp)) {
        let content = fs.readFileSync(fp, "utf8");
        if (isJson) {
          try {
            const parsed = JSON.parse(content);
            content = _flattenJson(parsed).join("\n");
          } catch (e) {
            _skip("identity-json", "identity JSON unparsed, using raw text (" + emsg(e) + ")");
          }
        }
        out += `\n## ${label}\n${content.slice(0, FILE_CAP)}\n`;
      }
    } catch (e) { _skip("identity-read", label + " unreadable (" + emsg(e) + ")"); }
  }
  return out;
}

// ── Phase owner: lesson read loop (DCI hints + semantic recall) ───────────
function _pushLessonBlocks({ dataDir, currentMessage, lessonSearchResults, dynPush }) {
  try {
    // ── Lesson hints — DCI-native 200-token injection [R12-F002] ──
    // Shared builder → the cache-hit fast path and this full path emit an
    // IDENTICAL lesson block (P1-B content-identical invariant).
    const dciLearnDir = getDciLearningDir(dataDir);
    dynPush(_buildRecentLessonsBlock(dataDir, currentMessage));

    // ── [P1-b] Semantic lesson recall — MEANING match, not just keyword ──
    // Keyword overlap misses paraphrases ("screwed up deploy" vs "deployment
    // disaster lesson"). Results are pre-searched by agent.js (async) and
    // passed in as lessonSearchResults — this function stays synchronous.
    try {
      if (lessonSearchResults && lessonSearchResults.length > 0) {
        const _semHints = lessonSearchResults
          .filter(l => l.preview && l.preview.length > 30)
          .map(l => "- [" + (l.score >= 0.8 ? "HIGH" : "relevant") + "] " + (l.title || l.lessonKey) + " — " + l.preview.slice(0, 80))
          .join("\n");
        if (_semHints) {
          dynPush("## SEMANTIC LESSON MATCHES\n" + _semHints + "\n(Full details: read_file(\"" + dciLearnDir + "/\" + lessonKey + \".md\"))");
        }
      }
    } catch (e) { _skip("semantic-lessons", "semantic recall skipped (" + emsg(e) + ")"); }
  } catch (e) { _skip("lesson-read", "lesson/parity block skipped (" + emsg(e) + ")"); }
}

// ── Phase owner: deliverable dedup ledger ─────────────────────────────────
function _pushDedupLedger(dynPush) {
  try {
    const { recentForContext } = require("../deliverable-manifest.js");
    const _ledger = recentForContext();
    if (_ledger) dynPush(_ledger);
  } catch (_e) { _skip("dedup-ledger", "deliverable dedup ledger skipped (" + emsg(_e) + ")"); }
}

function buildDataDirContext({ dataDir, caps, isTrivialMsg, currentMessage, lessonSearchResults, dynPush }) {
  // ── Static identity + soul files — single owner ──────────────────────────
  const out = _readIdentityFiles({ dataDir, caps });

  // ── WARRIOR_WAKEUP — always loaded regardless of tier ──────────────────
  // [P1-B] now built by the shared _projectSection() (topic-aware) and pushed
  // as a per-turn dynamic section — keeps the static prefix byte-stable AND
  // survives cache-hit fast path (was silently lost there before P1-B).

  // ── MISSION.md — directive/mistake persistence (P1: Mission Continuity) ──
  // [P1-B] shared builder, per-turn dynamic (always loaded, never tier-gated).
  if (!isTrivialMsg) { const _s = _missionSection(dataDir); if (_s) dynPush(_s); }
  // ── Long-term knowledge base (KNOWLEDGE.md) — query-aware filtering ────
  // Curated permanent knowledge: project architecture, coding lessons, client data,

  // ── P2: LESSON READ LOOP — read recent Phase 2 outputs (failures + lessons) ──
  // Completes the write→read→inject pipeline. Without this, Phase 2 detection
  // systems write lessons that are never read back into the LLM context.
  // Reads: profile/memories/*.json (written by FailureDetector + LessonExtractor)
  // Cap: 8 most recent files, 2000 chars total — lightweight, always relevant.
  _pushLessonBlocks({ dataDir, currentMessage, lessonSearchResults, dynPush });

  // ── ReflectionEngine patterns — recurring mistake prevention ──
  // Loads patterns from reflection-patterns.json, filters to count>=3 (recurring),
  // injects as "PAST LESSONS" to prevent repeated mistakes.
  try {
    const { buildLessonsPrompt } = require("../loop-engine/reflection");
    const reflectionLessons = buildLessonsPrompt(dataDir);
    if (reflectionLessons?.trim()) {
      dynPush(reflectionLessons.trim());
    }
  } catch (e) { _skip("reflection", "reflection patterns skipped (" + emsg(e) + ")"); }

  // ── KNOWLEDGE.md — query-aware injection [AME C444] — block extracted verbatim
  // to ./knowledge-block.js (C431/C435 factory family). Zero logic change.
  buildKnowledgeBlock({ dataDir, currentMessage, isTrivialMsg, caps, dynPush });

  // ── Daily memory files (today + yesterday) ────────────────────────────────
  // Written by MemoryKeeper after each task. Gives the agent continuity across
  // conversations within a day — it knows what it already worked on.
  if (caps.daily > 0)
    // [P1-B] daily logs now built by shared _dailySections() (per-turn dynamic)
    for (const _s of _dailySections(dataDir, caps)) dynPush(_s);

  // ── [2026-11-11 B] DELIVERABLE DEDUP LEDGER ────────────────────────────
  // G2 only guards the instant of create_*; it cannot stop a fresh session from
  // DECIDING to write report #2 for a topic that already shipped. A restart
  // loop is exactly that: new session sees an in-flight task, feels obliged to
  // emit a 完成報告, and re-titles the same content. This standing list makes
  // "already delivered" visible on every turn (G4's crash notice only fires
  // once and is then cleared).
  if (!isTrivialMsg) _pushDedupLedger(dynPush);

  return out;
}

module.exports = { buildDataDirContext };
