const _tok = require("../multilingual-tokenizer.js");
const logger = require("../../logger.js");
const path = require("path");
// [beat-2147] Single fs owner: every path here is composed at runtime (_dataDir/getPath),
// so no call site is literal-checkable and the rule is scoped off for src/**.
const boundary = require("../../util/boundary-fs");
// [beat-2147] ../../paths stays LAZY (loaded before the registry inits) behind ONE owner.
let _pathsMod = null;
const _getPath = (key, dir) => {
  _pathsMod = _pathsMod || require("../../paths");
  return _pathsMod.getPath(key, dir);
};
/**
 * YOY MemoryKeeper — Thinking Layer Specialist (Phase 2)
 *
 * Two jobs:
 *  1. recall(query)       — on-demand: search memories, return a tight context brief
 *  2. consolidate(msgs)   — periodic: extract decisions/lessons → save to user_memories
 *
 * Eliminates context loss — the most frequent Charles failure mode.
 * Scheduled consolidation via RoutineAgent every 6 hours.
 */

const { ToolLoopAgent, stepCountIs } = require("ai");
const { jsonSchema } = require("ai");
const { selectInternalModel, generateTextWithFallback } = require("../providers");

// ── References (set by init) ──────────────────────────────────────────────────
let _memorySystem = null;
let _fileManager = null;
const _lang = "en";
let _dataDir = null;
let _config = null;

function initMemoryKeeper({ memorySystem, fileManager, dataDir, config }) {
  _memorySystem = memorySystem || null;
  _fileManager = fileManager || null;
  _dataDir = dataDir || null;
  _config = config || null;
}

// ── Core: RECALL ─────────────────────────────────────────────────────────────

/**
 * Search memories and return a tight context brief for the given query.
 * Fast — no LLM needed for basic recall (just search + format).
 *
 * @param {string} query — what context is needed ("marble project", "relay bug", etc.)
 * @param {number} [limit=5] — max memory items to return
 * @returns {string} formatted context brief ready to inject into system prompt
 */
async function recall(query, limit = 5, excludeSources = []) {
  if (!_memorySystem) return "";

  try {
    let results = await _memorySystem.searchMemories(query, { limit: limit * 3 });
    if (!results || results.length === 0) return "";

    // ── Dedup: filter out results from sources already in the static prompt ──
    if (excludeSources.length > 0) {
      results = results.filter((r) => {
        const src = (r.id || r.source || r.key || r.file || "").toLowerCase();
        return !excludeSources.some((ex) => src.includes(ex.toLowerCase()));
      });
    }

    const items = results.slice(0, limit).map((r, i) => {
      const content = r.content || r.text || r.value || "";
      const source = r.source || r.key || r.file || "memory";
      return `[${i + 1}] ${source}: ${content.slice(0, 300)}`;
    });

    if (items.length === 0) return "";

    const brief = `**Relevant Memory — "${query}":**\n${items.join("\n\n")}`;
    logger.debug(
      `[MemoryKeeper] 🧠 Recalled ${items.length} items for: "${query.slice(0, 50)}" (${results.length} after dedup)`,
    );
    return brief;
  } catch (e) {
    logger.debug("[MemoryKeeper] Recall error:", e.message);
    return "";
  }
}

// ── Core: CONSOLIDATE ─────────────────────────────────────────────────────────

/**
 * Extract significant decisions, lessons, and facts from recent messages.
 * Saves extracted learnings to user_memories via FileManager.
 * Uses ToolLoopAgent with cheap model — this is judgment work.
 *
 * @param {Array} recentMessages — last N conversation messages
 * @returns {{ extracted: number, saved: boolean }}
 */
async function consolidate(recentMessages = []) {
  if (!recentMessages.length || !_config) return { extracted: 0, saved: false };

  const selected = selectInternalModel(_config);
  if (!selected) return { extracted: 0, saved: false };

  const agent = new ToolLoopAgent({
    id: "memory-keeper",
    model: selected.model,
    tools: {}, // no tools needed — pure generation task
    instructions: `You are YOY's Memory Keeper. Your job is to extract durable knowledge from conversation history.

Extract ONLY:
- Explicit decisions ("we decided to...", "Boss approved...", "locked: ...")
- Lessons learned (bugs found, mistakes made, patterns discovered)
- Important facts (API keys mentioned, file paths, project statuses)
- User preferences (how Boss likes things done)

**IMPORTANT: Write ALL extracted content in " + (_lang === "en" ? "English" : _lang) + " language. The user speaks " + (_lang === "en" ? "English" : _lang) + ".**

DO NOT extract:
- Routine chat messages
- Questions without answers
- Temporary instructions

Return a compact JSON array. Each entry: { "type": "decision|lesson|fact|preference", "content": "one concise sentence", "tags": ["project", "topic"] }`,
    stopWhen: stepCountIs(1),
    maxTokens: 1024,
  });

  try {
    const msgText = recentMessages
      .slice(-20)
      .map((m) => `${m.role?.toUpperCase()}: ${(m.content || "").slice(0, 200)}`)
      .join("\n");

    const result = await agent.generate({ prompt: `Extract durable knowledge from this conversation:\n\n${msgText}` });
    const text = result.text || "";

    let items = [];
    try {
      const match = text.match(/\[[\s\S]*\]/);
      if (match) items = JSON.parse(match[0]);
    } catch (_) {
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    }

    if (!items.length) return { extracted: 0, saved: false };

    // Save to user_memories via FileManager or direct write
    const date = new Date().toLocaleDateString("en-CA"); // [RUNTIM-06] local date (was UTC)
    const content = items
      .map((i) => `[${i.type?.toUpperCase()}] ${i.content} (tags: ${(i.tags || []).join(", ")})`)
      .join("\n");
    const fullContent = `# Memory Consolidation — ${date}\n\n${content}\n`;

    if (_fileManager?._ready) {
      await _fileManager.save(fullContent, `memory consolidation ${date}`, "notes");
    } else if (_dataDir) {
      const dir = path.join(_getPath("memories", _dataDir), "daily");
      boundary.mkdirSync(dir, { recursive: true });
      boundary.writeFileSync(path.join(dir, `${date}-consolidation.md`), fullContent, "utf8");
    }

    logger.debug(`[MemoryKeeper] 📝 Consolidated ${items.length} items from ${recentMessages.length} messages`);
    return { extracted: items.length, saved: true };
  } catch (e) {
    logger.debug("[MemoryKeeper] Consolidation error:", e.message);
    return { extracted: 0, saved: false };
  }
}

// ── Core: INJECT BRIEF ────────────────────────────────────────────────────────

/**
 * Get a pre-task context brief — what does the agent need to know for this task?
 * Called by the main agent before starting complex tasks.
 *
 * @param {string} taskIntent — what the task is about
 * @returns {string} brief to inject into system context
 */
/**
 * Get a memory HINT — metadata only, NO content.
 * Returns document titles + types + match score so the LLM knows WHAT exists
 * but MUST use query_knowledge or read_document to read actual content.
 *
 * Philosophy: Give the LLM a MAP, not the territory.
 */
async function getBrief(taskIntent, limit = 6, excludeSources = []) {
  if (!_fileManager || typeof _fileManager.queryKnowledge !== "function") {
    return "";
  }
  // [KB-EFF 2026-12-21] the `limit` arg used to be silently ignored (hardcoded 5).
  // Honour it, clamped to 1..10 so a bad caller cannot blow up the prompt.
  const maxHits = Math.max(1, Math.min(Number.isFinite(limit) ? limit : 6, 10));
  try {
    // brief:false — getBrief only consumes `results`; skips a ~7.5KB brief build
    const kbResult = await _fileManager.queryKnowledge(taskIntent, { limit: maxHits, brief: false });
    if (!kbResult?.results || kbResult.results.length === 0) {
      return "";
    }

    // [KB-EFF 2026-12-21] one-line content preview per hit. Previously the hint
    // carried title+type+score only, so the LLM decided blind: ignore the map,
    // or pay an extra query_knowledge round-trip. Preview is capped at 140 chars
    // and flattened to a single line — still a MAP, not the territory.
    const _kbPreview = (r) => {
      const raw = r.snippet || r.rawText || r.summary || r.what_about || "";
      const flat = String(raw).replace(/\s+/g, " ").trim();
      return flat ? flat.slice(0, 140) : "";
    };
    const hints = kbResult.results.slice(0, maxHits).map((r, i) => {
      const title = (r.title || r.filename || r.id || "unknown").slice(0, 80);
      const type = r.type || r.fileType || "doc";
      const score = r.score ? " (score: " + Math.round(r.score * 100) + "%)" : "";
      const pv = _kbPreview(r);
      return "[" + (i + 1) + "] " + title + " [" + type + "]" + score + (pv ? "\n    \u21b3 " + pv : "");
    });

    const hint =
      "## KNOWLEDGE BASE MAP\n" +
      hints.length +
      ' documents match "' +
      taskIntent.slice(0, 60) +
      '"\n' +
      "Use query_knowledge to search document contents or read_document to read full text.\n" +
      hints.join("\n");

    logger.debug("[MemoryKeeper] 📍 KB hint: " + hints.length + ' docs for "' + taskIntent.slice(0, 40) + '"');
    return hint;
  } catch (e) {
    logger.debug("[MemoryKeeper] KB hint error:", e.message);
    return "";
  }
}

// ── Core: WRITE DAILY ENTRY ───────────────────────────────────────────────────

/**
 * Write a structured entry to today's daily memory file.
 * Called automatically after every completed complex task.
 * Gives the agent continuity across conversations within a day.
 *
 * @param {string} taskSummary — what was done (2-5 lines)
 * @param {string[]} [toolsUsed] — tools that ran
 */
function writeDailyEntry(taskSummary, toolsUsed = []) {
  if (!_dataDir || !taskSummary?.trim()) return;
  try {
    const dailyDir = _getPath("dailyMemory", _dataDir);
    boundary.mkdirSync(dailyDir, { recursive: true });
    const dateStr = new Date().toLocaleDateString("en-CA"); // [RUNTIM-06] local date (was UTC)
    const timeStr = new Date().toLocaleTimeString("en-AU", { hour: "2-digit", minute: "2-digit" });
    const dailyPath = path.join(dailyDir, `${dateStr}.md`);
    const toolLine = toolsUsed.length ? `\n- Tools: ${toolsUsed.join(", ")}` : "";
    const entry = `\n## ${timeStr}\n${taskSummary.trim()}${toolLine}\n`;
    boundary.appendFileSync(dailyPath, entry, "utf8");
    logger.debug(`[MemoryKeeper] 📅 Daily entry written → ${dateStr}.md`);
  } catch (e) {
    logger.debug("[MemoryKeeper] writeDailyEntry error:", e.message);
  }
}

// ── Core: APPEND TO KNOWLEDGE (latest wins — supersession) ───────────────────

// Stop words excluded from key-term extraction
const _STOP_WORDS = new Set([
  "the",
  "a",
  "an",
  "is",
  "was",
  "are",
  "were",
  "has",
  "have",
  "had",
  "be",
  "been",
  "being",
  "will",
  "can",
  "does",
  "do",
  "did",
  "not",
  "no",
  "and",
  "or",
  "but",
  "if",
  "in",
  "on",
  "at",
  "to",
  "for",
  "of",
  "with",
  "by",
  "from",
  "as",
  "so",
  "that",
  "this",
  "it",
  "its",
  "we",
  "i",
  "you",
  "he",
  "she",
  "they",
  "them",
  "our",
  "your",
  "his",
  "her",
  "their",
  "my",
  "use",
  "used",
  "using",
  "always",
  "never",
  "should",
  "must",
  "need",
  "when",
  "where",
  "which",
  "how",
  "what",
  "after",
  "before",
  "during",
  "into",
  "than",
  "then",
  "now",
  "new",
  "old",
  "more",
  "less",
]);

function _extractKeyTerms(text) {
  return text
    .toLowerCase()
    .replace(/[[\](){}'"`,.:;!?]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !_STOP_WORDS.has(w) && !/^\d+$/.test(w)) // CJK min 2
    .slice(0, 12);
}

function _findSimilarLine(lines, newKeyTerms) {
  if (newKeyTerms.length < 2) return -1;
  const termSet = new Set(newKeyTerms);
  let bestIdx = -1;
  let bestScore = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || line.startsWith("#") || !line.startsWith("[")) continue;
    const shared = _extractKeyTerms(line).filter((t) => termSet.has(t)).length;
    if (shared >= 2 && shared > bestScore) {
      bestScore = shared;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Write a lesson/fact to KNOWLEDGE.md — LATEST ALWAYS WINS.
 *
 * If a "very similar" entry exists (same topic, 2+ shared key terms),
 * the old entry is REPLACED, not appended to. This prevents stale knowledge
 * accumulating alongside updated facts (line numbers, prices, contacts, processes).
 *
 * Clients can pre-populate KNOWLEDGE.md with domain knowledge — any update
 * to a similar topic automatically supersedes the old version.
 *
 * @param {string} content — the lesson/fact (1-3 sentences)
 * @param {string} [type] — "lesson"|"decision"|"fact"|"preference"|"client"
 */
async function appendToKnowledge(content, type = "lesson") {
  if (!_dataDir || !content?.trim()) return;
  try {
    const dir = _getPath("longTermKnowledge", _dataDir);
    boundary.mkdirSync(dir, { recursive: true });
    const knowledgePath = path.join(dir, "KNOWLEDGE.md");
    const dateStr = new Date().toLocaleDateString("en-CA"); // [RUNTIM-06] local date (was UTC)
    const tag = type.toUpperCase().slice(0, 10).padEnd(10);
    const newLine = `[${tag}] (${dateStr}) ${content.trim()}`;

    if (!boundary.existsSync(knowledgePath)) {
      boundary.writeFileSync(
        knowledgePath,
        "# Long-Term Knowledge Base\n" +
          "Latest entry always wins for similar topics. Clients: add domain knowledge below.\n\n",
        "utf8",
      );
    }

    const lines = boundary.readFileSync(knowledgePath, "utf8").split("\n");
    const similarIdx = _findSimilarLine(lines, _extractKeyTerms(content));

    if (similarIdx >= 0) {
      // Same topic found — replace old entry (latest wins)
      const old = lines[similarIdx].slice(0, 70);
      lines[similarIdx] = newLine;
      boundary.writeFileSync(knowledgePath, lines.join("\n"), "utf8");
      logger.debug(`[MemoryKeeper] 🔄 Superseded: "${old}…" → "${newLine.slice(0, 60)}…"`);
    } else {
      // New topic — append
      boundary.appendFileSync(knowledgePath, newLine + "\n", "utf8");
      logger.debug(`[MemoryKeeper] 🧠 Knowledge added: [${type}] ${content.slice(0, 60)}`);
    }

    // ── Also index into vector DB (SemanticSearch) for proper semantic recall ──
    // KNOWLEDGE.md flat file is for quick injection. Vector DB is for intelligent recall.
    // Both layers must stay in sync — write to one → write to both.
    try {
      if (_memorySystem?.semanticSearch?.modelReady) {
        const docId = `knowledge_${Date.now()}`;
        await _memorySystem.semanticSearch.addDocument(docId, newLine, type);
        logger.debug(`[MemoryKeeper] 🔍 Knowledge indexed in vector DB: ${docId}`);
      }
    } catch (vecErr) {
      logger.debug("[MemoryKeeper] Vector DB index error (non-fatal):", vecErr.message);
    }

    // [Legacy V1 Cleanup] DomainKnowledgeStore write removed — never created in Pure DCI
  } catch (e) {
    logger.debug("[MemoryKeeper] appendToKnowledge error:", e.message);
  }
}

// ── P1: Outcome Learning — research conclusions, not just process lessons ────
/**
 * Called after a complex task completes with a substantial final answer.
 * Extracts CONCLUSIONS (findings, recommendations, verdicts) and stores them
 * as KNOWLEDGE (type "outcome") — distinct from process lessons.
 * Process lessons help future bugfixes; outcomes help future decisions.
 *
 * @param {string} taskText — original user request
 * @param {string} finalText — the agent's final answer (full)
 * @param {string[]} toolsUsed — tools that ran
 */
async function recordOutcome(taskText, finalText, toolsUsed = []) {
  if (!taskText?.trim() || !finalText || finalText.length < 200) return;
  if (!_config) return;
  try {
    // Only research/analysis-shaped tasks produce outcomes worth persisting
    const _researchShaped =
      /analy|research|compare|review|feasib|study|investigat|report|找|分析|比較|研究|調查|審查|報告/i.test(taskText) ||
      toolsUsed.some((t) => /research|web_search|open_url|fetch|query_knowledge/i.test(t));
    if (!_researchShaped) return;

    const resp = await Promise.race([
      generateTextWithFallback(
        _config,
        {
          maxTokens: 220,
          prompt: `You extract durable CONCLUSIONS from a completed research/analysis task.

RULES:
1. Extract only the VERDICT/FINDING/RECOMMENDATION — the thing that would still matter next week
2. Format: one factual sentence starting with "Outcome:" (e.g. "Outcome: Minsheng Bank rejected for income investing — provision coverage 142% below the 150% regulatory line, NPL 3.61% in real-estate")
3. Include the key numbers/names that justify it
4. If the task produced no durable conclusion, reply exactly: "none"

Task: ${taskText.slice(0, 200)}
Final answer (tail — conclusions usually at the end): ${finalText.slice(-1400)}

Durable conclusion (or "none"):`,
        },
        3,
      ),
      new Promise((_, r) => setTimeout(() => r(new Error("timeout")), 15000)),
    ]);
    const outcome = resp.text?.trim();
    if (outcome && outcome.toLowerCase() !== "none" && outcome.length > 20 && /^outcome[：:]/i.test(outcome)) {
      appendToKnowledge(outcome, "outcome");
    }
  } catch (e) {
    logger.debug("[MemoryKeeper] recordOutcome error:", e.message);
  }
}

// ── P1: Preference Promotion — 3 sightings => confirmed preference ─────────
// Preferences extracted once are weak signals. Seeing the SAME preference
// 3+ times means it is a stable habit -> promote to CONFIRMED, which the
// system prompt injection path picks up with higher priority.
const _PREF_TRACKER_FILE = () => {
  const dir = path.join(_getPath("longTermKnowledge", _dataDir));
  boundary.mkdirSync(dir, { recursive: true });
  return path.join(dir, "preference-tracker.json");
};

function _loadPrefTracker() {
  try {
    return JSON.parse(boundary.readFileSync(_PREF_TRACKER_FILE(), "utf8"));
  } catch (_) {
    return { prefs: {} };
  }
}

function _savePrefTracker(tracker) {
  try {
    boundary.writeFileSync(_PREF_TRACKER_FILE(), JSON.stringify(tracker, null, 2), "utf8");
  } catch (e) {
    logger.debug("[MemoryKeeper] pref tracker save error:", e.message);
  }
}

/**
 * Track a preference sighting. When the same preference (2+ shared key terms)
 * has been seen >= 3 times, rewrite its KNOWLEDGE.md entry as a CONFIRMED
 * PREFERENCE (so the prompt injector treats it as a hard rule, not a hint).
 * Returns true if promotion happened.
 */
function trackPreferenceSighting(prefText) {
  if (!_dataDir || !prefText?.trim() || prefText.length < 10) return false;
  try {
    const tracker = _loadPrefTracker();
    const terms = _extractKeyTerms(prefText);
    if (terms.length < 2) return false;

    // Find existing cluster by shared terms
    let clusterId = null;
    for (const [id, entry] of Object.entries(tracker.prefs)) {
      const shared = terms.filter((t) => entry.terms.includes(t)).length;
      if (shared >= 2) {
        clusterId = id;
        break;
      }
    }
    if (!clusterId) {
      clusterId = "p" + Date.now();
      tracker.prefs[clusterId] = { terms: terms.slice(0, 8), count: 0, text: prefText, confirmed: false };
    }
    const entry = tracker.prefs[clusterId];
    entry.count += 1;
    entry.lastSeen = new Date().toISOString();

    let promoted = false;
    if (entry.count >= 3 && !entry.confirmed) {
      entry.confirmed = true;
      promoted = true;
      // Rewrite the KNOWLEDGE.md line as CONFIRMED PREFERENCE
      const confirmedText = `CONFIRMED PREFERENCE (observed ${entry.count}x) — ${entry.text}`;
      appendToKnowledge(confirmedText, "preference");
      logger.info(`[MemoryKeeper] ⭐ Preference promoted (${entry.count}x): ${entry.text.slice(0, 60)}`);
    }
    _savePrefTracker(tracker);
    return promoted;
  } catch (e) {
    logger.debug("[MemoryKeeper] trackPreferenceSighting error:", e.message);
    return false;
  }
}

// ── Core: AUTO-CONSOLIDATE (post-task) ────────────────────────────────────────

/**
 * Fast post-task consolidation — called automatically after every complex task.
 * Extracts lessons + writes daily entry + updates KNOWLEDGE.md.
 * Non-blocking (fire and forget from agent's perspective).
 *
 * @param {string} taskText — the original user request
 * @param {string} taskResult — what the agent actually did/produced
 * @param {string[]} toolsUsed — tools that ran during the task
 */
async function autoConsolidate(taskText, taskResult, toolsUsed = []) {
  if (!taskText?.trim()) return;
  try {
    // Write daily entry immediately (no LLM needed — just log the task)
    const summary = `**Task:** ${taskText.slice(0, 120)}\n**Result:** ${taskResult.slice(0, 300)}`;
    writeDailyEntry(summary, toolsUsed);

    // Extract lessons using LLM only if we have a config + the result is substantial
    if (!_config || taskResult.length < 100) return;

    // Extract PERSONAL, SPECIFIC knowledge — not generic platitudes.
    // Uses generateTextWithFallback for automatic key rotation on quota errors.
    const resp = await Promise.race([
      generateTextWithFallback(
        _config,
        {
          maxTokens: 250,
          prompt: `You are a memory extraction agent. Given a completed task, extract ONLY personal, user-specific facts worth remembering permanently.

RULES — strictly follow ALL of these:
1. DO NOT extract generic lessons, proverbs, or general truths (e.g. "planning saves time", "test before deploying")
2. DO extract: user preferences, project details, names, relationships, deadlines, technical choices, constraints, contact info, workflows
3. Format as a single factual statement starting with one of: "User prefers...", "User's project X...", "User works with...", "User needs...", "Technical: ...", "Decision: ..."
4. If nothing personal/specific is worth keeping, reply exactly: "none"

Task: ${taskText.slice(0, 200)}
Result summary: ${taskResult.slice(0, 400)}

Personal fact to remember (or "none"):`,
        },
        3,
      ),
      new Promise((_, r) => setTimeout(() => r(new Error("timeout")), 15000)),
    ]);
    const lesson = resp.text?.trim();
    if (
      lesson &&
      lesson.toLowerCase() !== "none" &&
      lesson.length > 15 &&
      !lesson.toLowerCase().startsWith("generic")
    ) {
      // Classify the type automatically based on content
      let type = "fact";
      if (/prefer|like|want|rather|favour|hate|dislike|prefer|鍾意|鐘意|想|鍾|中意|prefer/i.test(lesson))
        type = "preference";
      if (type === "preference") trackPreferenceSighting(lesson);
      else if (/decision|chose|going with|switched to|decided/i.test(lesson)) type = "decision";
      else if (/project|client|company|team|deadline|milestone/i.test(lesson)) type = "project";
      else if (/technical|architecture|config|setup|deploy|api|database/i.test(lesson)) type = "technical";
      appendToKnowledge(lesson, type);
    }
  } catch (e) {
    logger.debug("[MemoryKeeper] autoConsolidate error:", e.message);
  }
}

// ── Cross-Session Learning Loop ───────────────────────────────────────────────
// Analyses patterns across multiple sessions to surface proactive insights.
// Called periodically by RoutineAgent or after N conversations.

/**
 * Detect cross-session patterns from the daily memory files.
 * Returns: { patterns: [], insights: [], suggestedTopics: [] }
 *
 * Patterns detected:
 *   - Repeated topics (user asks about X frequently)
 *   - Time-of-day patterns (morning planning, evening coding)
 *   - Tool usage patterns (heavy researcher, light coder)
 *   - Recurring pain points (same error/issue multiple times)
 */
function detectPatterns() {
  if (!_dataDir) return { patterns: [], insights: [], suggestedTopics: [] };

  try {
    const dailyDir = _getPath("dailyMemory", _dataDir);
    if (!boundary.existsSync(dailyDir)) return { patterns: [], insights: [], suggestedTopics: [] };

    // Read last 7 days of daily files
    const files = boundary
      .readdirSync(dailyDir)
      .filter((f) => f.endsWith(".md"))
      .sort()
      .slice(-7);

    if (files.length < 2) return { patterns: [], insights: [], suggestedTopics: [] };

    const allEntries = [];
    const topicFrequency = {};
    const toolFrequency = {};

    for (const file of files) {
      const content = boundary.readFileSync(path.join(dailyDir, file), "utf8");
      const date = file.replace(".md", "");
      const entries = content.split(/^## /m).filter(Boolean);

      for (const entry of entries) {
        allEntries.push({ date, text: entry });

        // Extract topics from task summaries
        const topicWords = entry
          .toLowerCase()
          .replace(/[[\](){}'"`,.:;!?]/g, " ")
          .split(/\s+/)
          .filter((w) => (w.length > 4 || /[⺀-鿿가-힯]/.test(w)) && !_STOP_WORDS.has(w));

        for (const word of topicWords) {
          topicFrequency[word] = (topicFrequency[word] || 0) + 1;
        }

        // Extract tool usage
        const toolMatch = entry.match(/Tools:\s*(.+)/);
        if (toolMatch) {
          const tools = toolMatch[1].split(",").map((t) => t.trim());
          for (const tool of tools) {
            toolFrequency[tool] = (toolFrequency[tool] || 0) + 1;
          }
        }
      }
    }

    // ── Detect patterns ──
    const patterns = [];

    // 1. Frequent topics (mentioned in 3+ daily files)
    const fileDates = [...new Set(allEntries.map((e) => e.date))];
    for (const [topic, count] of Object.entries(topicFrequency)) {
      if (count >= 5 && fileDates.length >= 3) {
        const daysWithTopic = new Set(allEntries.filter((e) => e.text.toLowerCase().includes(topic)).map((e) => e.date))
          .size;
        if (daysWithTopic >= 2) {
          patterns.push({
            type: "recurring_topic",
            topic,
            frequency: count,
            daysActive: daysWithTopic,
            description: `"${topic}" appeared ${count} times across ${daysWithTopic} days`,
          });
        }
      }
    }

    // 2. Most-used tools
    const topTools = Object.entries(toolFrequency)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([tool, count]) => ({ tool, count }));
    if (topTools.length) {
      patterns.push({
        type: "tool_usage",
        tools: topTools,
        description: `Top tools: ${topTools.map((t) => `${t.tool} (${t.count}x)`).join(", ")}`,
      });
    }

    // ── Generate insights ──
    const insights = [];

    // Recurring topics → suggest deep dives
    const frequentTopics = patterns
      .filter((p) => p.type === "recurring_topic")
      .sort((a, b) => b.frequency - a.frequency)
      .slice(0, 3);

    for (const ft of frequentTopics) {
      insights.push(
        `📊 "${ft.topic}" is a recurring theme (${ft.frequency} mentions, ${ft.daysActive} days). ` +
          `Consider setting up automated research or a dedicated project for this.`,
      );
    }

    // Tool patterns → suggest workflow improvements
    if (topTools.length >= 3 && topTools[0].count > topTools[2].count * 2) {
      insights.push(
        `🔧 Heavy reliance on ${topTools[0].tool} (${topTools[0].count}x vs ${topTools[2].tool} ${topTools[2].count}x). ` +
          `Consider if there are faster workflows or if automation could help.`,
      );
    }

    // ── Suggest proactive research topics ──
    const suggestedTopics = frequentTopics.map((ft) => ({
      id: ft.topic.slice(0, 30).replace(/[^a-z0-9]/g, "_"),
      label: ft.topic,
      query: `latest news and updates on ${ft.topic} 2026`,
      reason: `Mentioned ${ft.frequency} times across ${ft.daysActive} days`,
    }));

    if (patterns.length > 0) {
      logger.debug(
        `[MemoryKeeper] 🔄 Cross-session analysis: ${patterns.length} patterns, ${insights.length} insights`,
      );
    }

    return { patterns, insights, suggestedTopics };
  } catch (e) {
    logger.debug("[MemoryKeeper] detectPatterns error:", e.message);
    return { patterns: [], insights: [], suggestedTopics: [] };
  }
}

module.exports = {
  initMemoryKeeper,
  recall,
  getBrief,
  autoConsolidate,
  recordOutcome,
};
