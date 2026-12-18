/**
 * YOY Reflection Engine — Learning from Refinement Failures
 *
 * After a refinement loop completes, this engine generates insights about
 * WHY the first pass failed and WHAT improved it. These insights are stored
 * and injected into future system prompts to prevent recurring mistakes.
 *
 * Design: Lightweight, non-blocking, failure pattern clustering.
 *
 * [2026-09-24 INSTITUTIONAL FIX — Boss directive]
 * Patterns are no longer instance-private. Every instance PUBLISHES its
 * patterns to the shared hub (see ./pattern-hub.js) and READS everyone else's,
 * so a mistake one agent makes is surfaced to ALL agents. The recurrence
 * threshold is now severity-aware: a critical/data-loss pattern surfaces on
 * the 1st occurrence instead of waiting for the 3rd.
 */



const fs = require("fs");
const path = require("path");
const { getPath } = require("../paths");
const PatternHub = require("./pattern-hub.js");
const { writeFileAtomicSync } = require("../util/atomic-write");

// ── Reflection storage ───────────────────────────────────────────

const MAX_PATTERNS = 50;
const MAX_LOG_ENTRIES = 100;
const PATTERN_FILE = "reflection-patterns.json";
const LOG_FILE = "reflection-log.json";

function _getReflectionDir(dataDir) {
  if (!dataDir) return null;
  const dir = getPath("reflection", dataDir);
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    return dir;
  } catch (_) {
    return null;
  }
}

function loadPatterns(dataDir) {
  const dir = _getReflectionDir(dataDir);
  if (!dir) return [];
  try {
    const fp = path.join(dir, PATTERN_FILE);
    if (fs.existsSync(fp)) {
      return JSON.parse(fs.readFileSync(fp, "utf8"));
    }
  } catch(_){if(global.YOY_DEBUG)console.warn('[catch]',_?.message?_.message:String(_).slice(0,80))}
  return [];
}

let _notifyLearningEvent = null;
try { _notifyLearningEvent = require("../sdk/learning-event-bridge").notifyLearningEvent; } catch (_) { /* best-effort — learning-event bridge absent; reflection works without event emission; optional; non-fatal; safe to ignore */ }

function savePatterns(dataDir, patterns) {
  const dir = _getReflectionDir(dataDir);
  if (!dir) return;
  try {
    const fp = path.join(dir, PATTERN_FILE);
    // Keep only most recent and highest-scoring patterns
    const sorted = patterns
      .sort((a, b) => (b.count * b.severity) - (a.count * a.severity))
      .slice(0, MAX_PATTERNS);
    writeFileAtomicSync(fp, JSON.stringify(sorted, null, 2)); /* atomic [b77/b86 port 2026-11-01] */
    // [2026-09-24] Cross-agent propagation — publish to the shared hub so other
    // instances never have to re-earn the same scar. Best-effort: failure here
    // must never affect local reflection.
    try { PatternHub.publishPatterns(dataDir, sorted); } catch (_) { /* best-effort — hub publish failed; local pattern file already saved atomically; non-fatal; safe to ignore */ }
  } catch(_){if(global.YOY_DEBUG)console.warn('[catch]',_?.message?_.message:String(_).slice(0,80))}
}

function loadLog(dataDir) {
  const dir = _getReflectionDir(dataDir);
  if (!dir) return [];
  try {
    const fp = path.join(dir, LOG_FILE);
    if (fs.existsSync(fp)) {
      return JSON.parse(fs.readFileSync(fp, "utf8"));
    }
  } catch(_){if(global.YOY_DEBUG)console.warn('[catch]',_?.message?_.message:String(_).slice(0,80))}
  return [];
}

function appendLog(dataDir, entry) {
  const dir = _getReflectionDir(dataDir);
  if (!dir) return;
  try {
    const fp = path.join(dir, LOG_FILE);
    const log = loadLog(dataDir);
    log.unshift(entry);
    writeFileAtomicSync(fp, JSON.stringify(log.slice(0, MAX_LOG_ENTRIES), null, 2)); /* atomic [b77/b86 port 2026-11-01] */
  } catch(_){if(global.YOY_DEBUG)console.warn('[catch]',_?.message?_.message:String(_).slice(0,80))}
}

// ── Pattern extraction ───────────────────────────────────────────

/**
 * Cluster similar issues into recurring patterns.
 * If the same issue dimension+severity signature appears 2+ times, it becomes a pattern.
 */
function extractPattern(issues, existingPatterns) {
  for (const issue of issues) {
    const signature = `${issue.dimension}:${issue.severity}`;
    const existing = existingPatterns.find((p) => p.signature === signature);
    if (existing) {
      existing.count++;
      if (existing.count === 3 && _notifyLearningEvent) {
        _notifyLearningEvent("pattern", { count: existing.count, dimension: existing.dimension });
      }
      existing.lastSeen = Date.now();
      existing.examples = existing.examples || [];
      if (existing.examples.length < 3) {
        // [2026-09-23] Token-efficiency: cap stored examples at 60 chars each —
        // the injected PAST LESSONS block only shows 2 examples per pattern, and
        // full conversation fragments (200+ chars) were low signal-density.
        // The pattern signature itself remains the identifier; disk keeps raw log.
        // [D26-F001 2026-10-14] Mask secrets at the SOURCE — these examples are
        // persisted locally AND published cross-agent, then injected into every
        // agent's prompt. 私人資料不自動變團隊知識.
        existing.examples.push(PatternHub.maskSecrets(String(issue.detail || "").slice(0, 60)));
      }
    } else {
      existingPatterns.push({
        signature,
        dimension: issue.dimension,
        severity: issue.severity,
        count: 1,
        firstSeen: Date.now(),
        lastSeen: Date.now(),
        examples: [PatternHub.maskSecrets(String(issue.detail || "").slice(0, 60))],
      });
    }
  }
  return existingPatterns;
}

/**
 * Merge local (this instance) + shared (all instances) patterns by signature.
 * Cross-agent counts are combined via max-of, which is correct because a
 * published local pattern already contributes to the shared total — taking the
 * sum would double-count the local agent's own occurrences.
 */
function mergePatterns(local, shared) {
  const bySig = new Map();
  for (const p of (shared || []).concat(local || [])) {
    if (!p || typeof p !== "object" || !p.signature) continue;
    const ex = bySig.get(p.signature);
    if (!ex) {
      bySig.set(p.signature, {
        signature: p.signature,
        dimension: p.dimension || "unknown",
        severity: p.severity || "medium",
        count: Number(p.count) || 0,
        examples: (p.examples || []).slice(0, 1),
        sources: p.sources || undefined,
      });
      continue;
    }
    ex.count = Math.max(ex.count, Number(p.count) || 0);
    if (PatternHub.severityWeight(p.severity) > PatternHub.severityWeight(ex.severity)) {
      ex.severity = p.severity;
    }
    ex.examples = (ex.examples || []).concat(p.examples || []).slice(0, 2);
  }
  return [...bySig.values()];
}

/**
 * Build a brief "lesson learned" summary for the system prompt.
 * Severity-aware: critical surfaces at 1×, high at 2×, medium/low at 3×.
 * Now includes patterns learned by OTHER agents via the shared hub.
 */
function buildLessonsPrompt(dataDir) {
  let local = [];
  try {
    local = loadPatterns(dataDir);
  } catch (_) {
    // best-effort — local pattern load failed; degrade to empty list; prompt omits local lessons; non-fatal; safe to ignore
    local = [];
  }
  let shared = [];
  try {
    shared = PatternHub.loadSharedPatterns();
  } catch (_) {
    // best-effort — shared hub load failed; degrade to empty list; prompt omits cross-agent lessons; non-fatal; safe to ignore
    shared = [];
  }

  const merged = mergePatterns(local, shared);
  const recurring = merged
    .filter((p) => PatternHub.isRecurring(p))
    .sort((a, b) => (b.count * PatternHub.severityWeight(b.severity)) - (a.count * PatternHub.severityWeight(a.severity)))
    .slice(0, 12);

  if (recurring.length === 0) return "";

  const lines = recurring.map((p) => {
    const weight = PatternHub.severityWeight(p.severity);
    const tag = weight >= 4 ? "🚨 CRITICAL" : String(p.severity || "medium").toUpperCase();
    // [R12-SEC] Sanitize examples before embedding — they are raw transcript
    // excerpts and MUST NOT inject structure (## headings), newlines, brackets
    // or unbounded length into the system prompt (prompt-injection vector).
    const examples = (p.examples || []).slice(0, 2)
      // [D26-F001] defense-in-depth: hub files written by OTHER agents (or
      // pre-fix versions) may still carry a raw secret — mask BEFORE the
      // existing sanitize chain so one is never injected into our prompt.
      .map((e) => PatternHub.maskSecrets(e))
      .map((e) => String(e)
        .replace(/[\r\n]+/g, " ")   // collapse newlines — single line only
        .replace(/#+\s*/g, "#")        // neutralize markdown headings
        .replace(/[\[\]]/g, "")        // strip brackets — cannot break the block
        .slice(0, 160))                 // hard cap per example
      .join("; ");
    const cross = Array.isArray(p.sources) && p.sources.length > 1
      ? ` [${p.sources.length} agents]`
      : "";
    return `- ${tag} ${String(p.dimension || "unknown").toUpperCase()}: ${examples} (seen ${p.count}×${cross})`;
  });

  return `\n\n[PAST LESSONS — avoid these recurring mistakes (shared across all YOY agents):\n${lines.join("\n")}\n]`;
}

// ── Reflection entry point ───────────────────────────────────────

/**
 * Called after a refinement loop completes. Records what went wrong
 * and what improved it. Non-blocking — never throws.
 */
function reflect(dataDir, { userMessage, originalIssues, refinedIssues, passes, scoreImprovement }) {
  const entry = {
    timestamp: Date.now(),
    userMessagePreview: (userMessage || "").slice(0, 200),
    originalIssues: originalIssues || [],
    refinedIssues: refinedIssues || [],
    passes,
    scoreImprovement: scoreImprovement || 0,
    improved: (refinedIssues || []).length < (originalIssues || []).length,
  };

  // Log it
  appendLog(dataDir, entry);

  // Extract patterns
  const patterns = loadPatterns(dataDir);
  extractPattern(originalIssues || [], patterns);
  savePatterns(dataDir, patterns);

  return entry;
}

module.exports = {
  reflect,
  loadPatterns,
  savePatterns,
  buildLessonsPrompt,
  extractPattern,
  mergePatterns, // [2026-09-24] exported for tests
};
