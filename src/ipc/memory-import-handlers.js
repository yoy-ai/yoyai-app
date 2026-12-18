const path = require("path");
const os = require("os");
const { createHash } = require("crypto");
const { writeFileAtomicSync, writeJsonAtomicSync } = require("../runtime/util/atomic-write");
const { withRmwLockSync } = require("../runtime/util/rmw-lock");
const { parseExternalJson } = require("../runtime/safe-json");
// Every fs touch on a renderer-supplied name goes through this one owner; it
// refuses paths that resolve outside the directory the caller names.
const { scopedFs } = require("../runtime/util/scoped-fs");

// One owner for the seven IPC fail envelopes below (pure substitution, byte-equivalent behaviour).
const _ipcFail = (e) => ({ success: false, error: e.message });

// =====================================================
// HELPER FUNCTIONS (moved from main.js)
// =====================================================

function getKnowledgePath(DATA_DIR, getPath) {
  return getPath("knowledge", DATA_DIR);
}

function extractKeywords(text) {
  const stopWords = [
    "the",
    "a",
    "an",
    "is",
    "are",
    "was",
    "were",
    "be",
    "been",
    "being",
    "have",
    "has",
    "had",
    "do",
    "does",
    "did",
    "will",
    "would",
    "could",
    "should",
    "may",
    "might",
    "must",
    "shall",
    "can",
    "need",
    "dare",
    "ought",
    "used",
    "to",
    "of",
    "in",
    "for",
    "on",
    "with",
    "at",
    "by",
    "from",
    "up",
    "about",
    "into",
    "over",
    "after",
    "beneath",
    "under",
    "above",
    "the",
    "and",
    "but",
    "or",
    "nor",
    "so",
    "yet",
    "both",
    "either",
    "neither",
    "not",
    "only",
    "just",
    "also",
  ];
  const words = text
    .toLowerCase()
    .replace(/[^\w\s]/g, "")
    .split(/\s+/);
  return words.filter((w) => w.length > 2 && !stopWords.includes(w)).slice(0, 10);
}

function calculateImportance(text, tags = []) {
  let score = 30;
  const lower = text.toLowerCase();
  if (lower.includes("remember") || /記住|緊記|记住/.test(text)) score += 30;
  if (lower.includes("important") || /重要|要緊|紧要/.test(text)) score += 25;
  if (lower.includes("decision") || /決定|決策|决定/.test(text)) score += 35;
  if (lower.includes("boss") || lower.includes("andy")) score += 20;
  if (lower.includes("urgent") || /緊急|紧急|救命|即刻|立即/.test(text)) score += 40;
  if (lower.includes("project") || /項目|项目/.test(text)) score += 15;
  tags.forEach((tag) => {
    if (tag === "urgent") score += 40;
    if (tag === "boss-request") score += 35;
    if (tag === "decision") score += 30;
    if (tag === "idea") score += 20;
  });
  return Math.min(score, 100);
}

function ensureKnowledgeDir(DATA_DIR, getPath) {
  scopedFs(getKnowledgePath(DATA_DIR, getPath)).ensureDir();
}

// =====================================================
// AI MEMORY IMPORT PARSERS
// =====================================================

// A ChatGPT data export ships conversations.json: an array of conversations, each with a
// `mapping` tree of nodes (parent/children links). Only what the USER typed is a memory —
// assistant, system and tool turns are not. Turns are walked from the root so they come out
// in conversation order even when the mapping keys are unordered.
function _chatgptUserTurns(data) {
  const out = [];
  if (!Array.isArray(data)) return out;
  for (const conv of data) {
    const mapping = conv && conv.mapping;
    if (!mapping || typeof mapping !== "object") continue;
    const rootId = Object.keys(mapping).find((id) => {
      const n = mapping[id];
      return n && n.message === null && Array.isArray(n.children);
    });
    if (!rootId) continue;
    let id = mapping[rootId].children[0];
    const guard = new Set();
    while (id && mapping[id] && !guard.has(id)) {
      guard.add(id);
      const m = mapping[id].message;
      const parts = m && m.content && Array.isArray(m.content.parts) ? m.content.parts : [];
      const text = parts
        .filter((p) => typeof p === "string")
        .join(" ")
        .trim();
      if (m && m.author && m.author.role === "user" && text) out.push(text);
      id = mapping[id].children && mapping[id].children[0];
    }
  }
  return out;
}

function _parseChatGPTMemory(data) {
  const entries = [];
  const userTurns = _chatgptUserTurns(data);
  if (userTurns.length) {
    for (const text of userTurns) {
      entries.push({ content: text, category: "chatgpt-memory", tags: ["chatgpt"] });
    }
    return entries;
  }
  if (Array.isArray(data)) {
    for (const item of data) {
      if (item.content) entries.push({ content: item.content, category: "chatgpt-memory", tags: ["chatgpt"] });
      else if (item.text) entries.push({ content: item.text, category: "chatgpt-memory", tags: ["chatgpt"] });
    }
  } else if (data.memories && Array.isArray(data.memories)) {
    for (const m of data.memories) {
      entries.push({ content: m.content || m.text || String(m), category: "chatgpt-memory", tags: ["chatgpt"] });
    }
  }
  return entries;
}

function _parseClaudeMemory(text) {
  const entries = [];
  const lines = text.split("\n");
  let currentBlock = "";
  for (const line of lines) {
    if (line.startsWith("## ") || line.startsWith("### ")) {
      if (currentBlock.trim()) {
        entries.push({ content: currentBlock.trim(), category: "claude-memory", tags: ["claude"] });
      }
      currentBlock = line + "\n";
    } else {
      currentBlock += line + "\n";
    }
  }
  if (currentBlock.trim()) {
    entries.push({ content: currentBlock.trim(), category: "claude-memory", tags: ["claude"] });
  }
  if (entries.length === 0 && text.trim()) {
    entries.push({ content: text.trim(), category: "claude-memory", tags: ["claude"] });
  }
  return entries;
}

function _parseGeminiMemory(data) {
  const entries = [];
  if (Array.isArray(data)) {
    for (const item of data) {
      if (typeof item === "string") {
        entries.push({ content: item, category: "gemini-memory", tags: ["gemini"] });
      } else if (item.content) {
        entries.push({ content: item.content, category: "gemini-memory", tags: ["gemini"] });
      }
    }
  } else if (data.facts && Array.isArray(data.facts)) {
    for (const fact of data.facts) {
      entries.push({
        content: typeof fact === "string" ? fact : JSON.stringify(fact),
        category: "gemini-memory",
        tags: ["gemini"],
      });
    }
  }
  return entries;
}

function _parseGrokMemory(text) {
  const entries = [];
  const lines = text.split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length > 10 && !trimmed.startsWith("#")) {
      entries.push({ content: trimmed, category: "grok-memory", tags: ["grok"] });
    }
  }
  if (entries.length === 0 && text.trim()) {
    entries.push({ content: text.trim(), category: "grok-memory", tags: ["grok"] });
  }
  return entries;
}

function _parseGenericJSON(data) {
  // Generic JSON parser for power users — accepts any JSON with text/content fields
  const entries = [];
  if (Array.isArray(data)) {
    for (const item of data) {
      if (typeof item === "string") {
        entries.push({ content: item, category: "generic-import", tags: ["imported"] });
      } else if (item.content || item.text || item.memory || item.fact) {
        entries.push({
          content: item.content || item.text || item.memory || item.fact,
          category: "generic-import",
          tags: item.tags || ["imported"],
        });
      }
    }
  } else if (data && typeof data === "object") {
    for (const val of Object.values(data)) {
      if (typeof val === "string" && val.length > 5) {
        entries.push({ content: val, category: "generic-import", tags: ["imported"] });
      } else if (val && typeof val === "object" && (val.content || val.text)) {
        entries.push({ content: val.content || val.text, category: "generic-import", tags: val.tags || ["imported"] });
      }
    }
  }
  return entries;
}

// ---- PASTE LANE (2026-12-12) ---------------------------------------------
// Muse, Claude and Gemini all hand the user the same flow today: copy a prompt
// into the old assistant, paste the answer back. That answer is Markdown: a
// "## Section" heading followed by "- one fact per bullet". Claude's own export
// is "[date saved] - memory content". This parser reads both, one memory per
// fact, and carries the section name along as a tag so the agent can still tell
// work context from family context after the split.

const MEMORY_EXPORT_PROMPT = [
  "You are helping me move my memory to another AI assistant. Compile, from everything you reliably know about me from our past conversations, a portable memory snapshot.",
  "",
  "OUTPUT RULES",
  "- Output a single Markdown block using the section headers below. Leave out any section you have nothing solid for. Do not invent placeholders.",
  '- Refer to me in the third person ("the user", "they") in every bullet.',
  '- One factual sentence per bullet, each bullet starting with "- ". No transitions, no narrative.',
  '- Mark anything you are unsure about with "(inferred)" at the end of the bullet.',
  "- Skip one-off remarks unless they were clearly important.",
  "- Leave out sensitive information (health, finances, mental health) unless I explicitly asked you to remember it.",
  "- Hard cap: 2000 words.",
  "",
  "SECTIONS",
  "## Identity",
  "Name, age range, current city and country, time zone, languages spoken.",
  "## Profession & work",
  "Role, company, industry, team, key responsibilities, tech stack and tools used daily.",
  "## Communication preferences",
  "Tone, preferred response length, output format, things I asked you to avoid.",
  "## Recurring people",
  "Partner, children, close family, friends and colleagues I mention regularly, with relationship.",
  "## Health & dietary",
  "Only what I have stated myself.",
  "## Interests & hobbies",
  "Topics I keep returning to.",
  "## Ongoing projects",
  "Active projects, their goal and constraints.",
  "## Working style & values",
  "How I make decisions, what motivates me, what frustrates me.",
  "## Tools & environment",
  "Devices, operating systems, apps, services and frameworks I use regularly.",
  "## Anything else durable",
  "Anything important that will not change in the next year.",
].join("\n");

const _PASTE_MAX_BYTES = 512 * 1024;
const _PASTE_MAX_FACTS = 2000;
const _HEADING = /^#{1,6}\s+(.+?)\s*#*\s*$/;
const _BULLET = /^[-*+]\s+(.+)$/;
const _DATED = /^\[\d{4}-\d{2}-\d{2}(?:[^\]]*)\]\s*[-–—:]\s*(.+)$/;
const _FENCE = /^\s*```[a-zA-Z0-9_-]*\s*$/;

/** Dedupe key: the normalised fact, not caller-supplied identity. */
function _contentHash(text) {
  const norm = String(text == null ? "" : text)
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  return createHash("sha256").update(norm, "utf8").digest("hex").slice(0, 40);
}

/**
 * Parse a pasted memory snapshot into one entry per fact.
 * @returns {{entries: Array<{content: string, category: string, tags: string[], key: string}>, tooLarge: boolean}}
 */
/**
 * [PASTE-11 2026-12-12] Some tools answer the migration prompt with a JSON
 * object instead of prose (for example {"memories":[{prompt,response}]}), often
 * inside a code fence. Read as prose, such a paste loses most lines and keeps
 * the rest as raw JSON fragments. Returns [] when the text is not that shape, so
 * the prose parser stays the only path for everything else.
 * Never throws. The catch returns a value, so it is not a swallowed error.
 */
function _jsonPasteEntries(text) {
  const raw = String(text == null ? "" : text).replace(/\r\n?/g, "\n");
  const open = raw.indexOf("{");
  const close = raw.lastIndexOf("}");
  if (open < 0 || close <= open) return [];
  let obj;
  try {
    obj = JSON.parse(raw.slice(open, close + 1));
  } catch (e) {
    // Not a readable JSON object — the prose parser handles this text.
    return [];
  }
  if (!obj || typeof obj !== "object" || !Array.isArray(obj.memories)) return [];
  const out = [];
  for (const m of obj.memories) {
    if (!m || typeof m !== "object") continue;
    const fact = [m.response, m.content, m.memory, m.text].filter((v) => typeof v === "string" && v.trim()).join(" — ");
    if (fact) out.push(fact.trim());
  }
  return out.slice(0, _PASTE_MAX_FACTS);
}

function _parseMemorySnapshot(text) {
  const raw = String(text == null ? "" : text);
  let tooLarge = Buffer.byteLength(raw, "utf8") > _PASTE_MAX_BYTES;
  // [PASTE-11] A JSON paste is read as structure first; prose is the fallback.
  const jsonFacts = _jsonPasteEntries(raw);
  if (jsonFacts.length) {
    return {
      entries: jsonFacts.map((content) => ({
        content,
        category: "pasted-memory",
        tags: ["imported", "paste", "json"],
        key: _contentHash(content),
      })),
      tooLarge: Buffer.byteLength(raw, "utf8") > _PASTE_MAX_BYTES,
    };
  }
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  const entries = [];
  let section = "";
  const push = (fact) => {
    const content = fact.trim();
    if (content.length < 4 || content.length > 2000) return;
    const tags = ["imported", "paste"];
    if (section) tags.push(section.toLowerCase());
    entries.push({
      content,
      category: section ? "pasted-memory — " + section : "pasted-memory",
      tags,
      key: _contentHash(content),
    });
    if (entries.length >= _PASTE_MAX_FACTS) tooLarge = true;
  };
  for (const line of lines) {
    if (_FENCE.test(line)) continue;
    const heading = _HEADING.exec(line);
    if (heading) {
      section = heading[1];
      continue;
    }
    const bullet = _BULLET.exec(line);
    if (bullet) {
      push(bullet[1]);
      continue;
    }
    const dated = _DATED.exec(line);
    if (dated) {
      push(dated[1]);
      continue;
    }
    // A bare non-empty line is a fact only when it reads as prose about the user
    // (a preamble such as "Here you go:" must not become a memory).
    const t = line.trim();
    if (
      t &&
      !t.startsWith(">") &&
      /(^|\s)(the user|they|their|user('s)? (name|lives|works|prefers|wants|runs|reviews))\b/i.test(t)
    )
      push(t);
  }
  return { entries, tooLarge };
}

// =====================================================
// PHASE 2 FIX: _writeImportedMemories now writes to DCI memory
// =====================================================

function _writeImportedMemories(entries, source, { DATA_DIR, getPath }) {
  // Write to DCI memory system (long-term facts as markdown)
  // Canonical per-agent DCI path — resolves via userData (encryption-safe)
  const dciBase = (() => {
    try {
      const { app } = require("electron");
      if (app?.getPath) {
        return path.join(app.getPath("userData"), "profile", "memories", "dci", "long-term");
      }
    } catch (e) {
      console.error("[Memory] import dci-path fallback:", e.message);
      // optional: electron app unavailable outside main (unit tests / CLI) — the DATA_DIR fallback path below is the expected degrade
    }
    return path.join(DATA_DIR || "", "profile", "memories", "dci", "long-term");
  })();
  const dciDir = scopedFs(dciBase);
  dciDir.ensureDir();

  // Also write legacy path for backward compatibility
  const memDir = scopedFs(getPath("memoryContext", DATA_DIR)).ensureDir();
  const entityFile = path.join(memDir, "imported_memory_registry.json");

  let count = 0;
  const registryAdds = {};
  for (const entry of entries) {
    const id = `${source}_${Date.now()}_${count}`;
    const ts = new Date().toISOString();

    // Write as DCI long-term fact (markdown format that DCI reads)
    const dciFile = path.join(dciBase, `${id}.md`);
    const dciContent = `# Imported from ${source}\n\n**Source:** ${source}\n**Imported:** ${ts}\n**Category:** ${entry.category || "imported"}\n\n${entry.content}\n`;
    writeFileAtomicSync(dciFile, dciContent, "utf8");

    // Also write legacy JSON for backward compat
    const memFile = path.join(memDir, `${id}.json`);
    const memData = {
      id,
      source,
      importedAt: ts,
      category: entry.category || "imported",
      content: entry.content,
      tags: entry.tags || [],
      confidence: entry.confidence || 0.8,
    };
    writeJsonAtomicSync(memFile, memData);
    registryAdds[id] = { source, category: memData.category, importedAt: ts };
    count++;
  }
  // [C774] registry merge under RMW lock — fresh read INSIDE the lock, so a
  // concurrent import in the other instance is unioned, not clobbered.
  withRmwLockSync(entityFile, () => {
    let registry = {};
    try {
      registry = JSON.parse(scopedFs(memDir).readText("imported_memory_registry.json") || "{}");
    } catch (e) {
      console.error("[Memory] imported-registry reset:", e.message);
      // optional: corrupt/unreadable legacy registry — starting from {} unions new entries instead of failing the whole import
    }
    Object.assign(registry, registryAdds);
    writeJsonAtomicSync(entityFile, registry);
  });
  return count;
}

// =====================================================
// LEGACY MEMORY INDEX (transitional)
// =====================================================

function loadMemoryIndex(DATA_DIR, getPath) {
  const mem = scopedFs(getPath("memoryContext", DATA_DIR));
  if (!mem.exists("memory_index.json")) {
    return { topics: {}, people: {}, facts: [], preferences: {} };
  }
  try {
    return JSON.parse(mem.readText("memory_index.json"));
  } catch (e) {
    return { topics: {}, people: {}, facts: [], preferences: {} };
  }
}

function saveMemoryIndex(index, DATA_DIR, getPath) {
  const mem = scopedFs(getPath("memoryContext", DATA_DIR));
  mem.ensureDir();
  writeJsonAtomicSync(mem.resolve("memory_index.json"), index);
}

// ---- dedupe ledger for the paste lane (2026-12-12) -----------------------
// One small JSON file next to the imported-memory registry: the content hashes
// already written. Read inside the same RMW lock family as the registry, so two
// instances pasting at once cannot both write the same fact.
function _importedFactKeysDir(getPath, DATA_DIR) {
  return scopedFs(getPath("memoryContext", DATA_DIR)).ensureDir();
}
function _loadImportedFactKeys(dir) {
  try {
    const parsed = JSON.parse(scopedFs(dir).readText("imported_memory_fact_keys.json"));
    return new Set(Array.isArray(parsed.keys) ? parsed.keys.filter((k) => typeof k === "string") : []);
  } catch (e) {
    // optional: no ledger yet, or it is unreadable — start empty; a re-paste then re-imports rather than blocking the import
    return new Set();
  }
}
function _importedFactKeys({ DATA_DIR, getPath }) {
  try {
    return _loadImportedFactKeys(_importedFactKeysDir(getPath, DATA_DIR));
  } catch (e) {
    // optional: ledger path unavailable — treat as nothing imported yet
    return new Set();
  }
}
function _saveImportedFactKeys(keys, { DATA_DIR, getPath }) {
  try {
    const dir = _importedFactKeysDir(getPath, DATA_DIR);
    const file = path.join(dir, "imported_memory_fact_keys.json");
    withRmwLockSync(file, () => {
      const merged = _loadImportedFactKeys(dir);
      for (const k of keys) merged.add(k);
      writeJsonAtomicSync(file, { keys: [...merged].sort() });
    });
  } catch (e) {
    console.error("[Memory] paste dedupe ledger not saved:", e.message);
  }
}

// =====================================================
// REGISTRATION
// =====================================================

function register(ipcMain, deps) {
  const { mainWindow, DATA_DIR, getPath, memorySystem } = deps;

  // ---- MEMORY V3 SEARCH ----
  // P1 fail-never-blocks: every handler wraps memory calls — memory failure
  // degrades to empty result, never throws to the renderer.
  ipcMain.handle("memory-v3-search", async (event, query) => {
    if (!memorySystem) return [];
    try {
      return await memorySystem.searchMemories(query);
    } catch (e) {
      console.error("[Memory] v3-search degraded:", e.message);
      return [];
    }
  });

  ipcMain.handle("memory-v3-search-chat", async (event, query) => {
    if (!memorySystem) return [];
    try {
      return await memorySystem.searchChatHistory(query);
    } catch (e) {
      console.error("[Memory] v3-search-chat degraded:", e.message);
      return [];
    }
  });

  ipcMain.handle("memory-v3-recent", async (event, days) => {
    if (!memorySystem) return [];
    try {
      return await memorySystem.getRecentConversations(days || 7);
    } catch (e) {
      console.error("[Memory] v3-recent degraded:", e.message);
      return [];
    }
  });

  ipcMain.handle("memory-v3-external-suggest", async (event, message) => {
    if (!memorySystem) return { detected: false };
    try {
      return await memorySystem.suggestExternalLearning(message);
    } catch (e) {
      console.error("[Memory] v3-external-suggest degraded:", e.message);
      return { detected: false };
    }
  });

  ipcMain.handle("memory-v3-external-learn", async (event, skillId) => {
    if (!memorySystem) return { success: false };
    try {
      return await memorySystem.learnExternalSkill(skillId);
    } catch (e) {
      console.error("[Memory] v3-external-learn degraded:", e.message);
      return { success: false };
    }
  });

  // ---- MEMORY V4 CONSOLIDATION ----
  ipcMain.handle("memory-v4-summarize-day", async (event, date) => {
    if (!memorySystem?.consolidation) return { success: false, error: "Memory system not ready" };
    try {
      const chat = scopedFs(path.join(memorySystem.memoriesPath, "chat_history"));
      if (!chat.exists(`${date}.json`)) return { success: false, error: "No conversations for " + date };
      const history = JSON.parse(chat.readText(`${date}.json`, "utf-8"));
      const summary = await memorySystem.consolidation.summarizeDay(date, history.conversations);
      return { success: true, summary };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  ipcMain.handle("memory-v4-weekly-consolidate", async () => {
    if (!memorySystem?.consolidation) return { success: false, error: "Memory system not ready" };
    try {
      const result = await memorySystem.consolidation.runWeeklyConsolidation();
      return { success: true, result };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  ipcMain.handle("memory-v4-cleanup", async (event, keepDays) => {
    if (!memorySystem?.consolidation) return { success: false, error: "Memory system not ready" };
    try {
      const result = await memorySystem.consolidation.cleanupOldMemories(keepDays || 30);
      return { success: true, result };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  ipcMain.handle("memory-v4-extractions", async (event, date) => {
    if (!memorySystem) return [];
    const extracts = scopedFs(path.join(memorySystem.memoriesPath, "extractions"));
    if (!extracts.exists(`${date}.json`)) return [];
    try {
      return JSON.parse(extracts.readText(`${date}.json`, "utf-8"));
    } catch (e) {
      return [];
    }
  });

  // ---- TRANSITIONAL MEMORY INDEX ----
  ipcMain.handle("get-memory-index", () => {
    return { success: false, transitional: true };
  });

  ipcMain.handle("save-project-memory", () => {
    return { success: false, transitional: true, error: "Legacy project memory writes are disabled." };
  });

  // ---- ENHANCED MEMORY v2.1 SMART FEATURES ----
  ipcMain.handle("inject-smart-context", async (event, { message, tags = [] }) => {
    try {
      const keywords = extractKeywords(message);
      const index = loadMemoryIndex(DATA_DIR, getPath);
      const importance = calculateImportance(message, tags);
      const contextParts = [];

      keywords.forEach((kw) => {
        Object.keys(index.topics).forEach((topic) => {
          if (topic.toLowerCase().includes(kw.toLowerCase())) {
            const t = index.topics[topic];
            contextParts.push(`Topic: ${topic} - ${t.summary || ""} (mentioned ${t.mentionCount || 0} times)`);
          }
        });
      });

      keywords.forEach((kw) => {
        Object.keys(index.people).forEach((person) => {
          if (person.toLowerCase().includes(kw.toLowerCase())) {
            const p = index.people[person];
            contextParts.push(`Person: ${person} - ${JSON.stringify(p).substring(0, 100)}`);
          }
        });
      });

      index.facts.forEach((fact) => {
        keywords.forEach((kw) => {
          if (fact.toLowerCase().includes(kw.toLowerCase())) {
            contextParts.push(`Fact: ${fact}`);
          }
        });
      });

      if (index.preferences) {
        contextParts.push(`User preferences: ${JSON.stringify(index.preferences).substring(0, 200)}`);
      }

      const context =
        contextParts.length > 0
          ? "\n\nRelevant context from memory:\n" + contextParts.map((c) => "- " + c).join("\n")
          : "";

      return { success: true, context, keywords, importance, injected: contextParts.length > 0 };
    } catch (e) {
      return { success: false, error: e.message, context: "" };
    }
  });

  // ---- FULL-TEXT SEARCH ----
  ipcMain.handle("search-memories", async (event, { query, limit = 10 }) => {
    try {
      const warm = scopedFs(path.join(getPath("memoryContext", DATA_DIR), "warm"));
      if (!warm.exists(".")) return { results: [] };
      const files = warm.list(".", ".json");
      const results = [];
      for (const file of files) {
        try {
          const content = warm.readText(file);
          const data = JSON.parse(content);
          if (data.message?.toLowerCase().includes(query.toLowerCase())) {
            results.push({ file, message: data.message.substring(0, 200), date: data.date });
          }
        } catch (e) {
          console.error("[Memory] search skip corrupt file:", file, e.message);
          // optional: unreadable/corrupt warm memory file — skipped so search continues over remaining files
        }
      }
      return { results: results.slice(0, limit) };
    } catch (e) {
      return { results: [], error: e.message };
    }
  });

  // ---- SUMMARIZE ----
  ipcMain.handle("summarize-memories", async () => {
    try {
      const warm = scopedFs(path.join(getPath("memoryContext", DATA_DIR), "warm"));
      const archive = scopedFs(path.join(getPath("memoryContext", DATA_DIR), "archive"));
      if (!warm.exists(".")) return { success: true, summarized: 0 };
      archive.ensureDir();
      const files = warm.list(".", ".json");
      let summarized = 0;
      for (const file of files) {
        try {
          const fp = warm.resolve(file);
          const data = JSON.parse(warm.readText(file));
          const summary = {
            date: data.date,
            importance: data.importance || 0,
            keywords: extractKeywords(data.message || ""),
            tags: data.tags || [],
            summary: (data.message || "").substring(0, 100),
          };
          writeJsonAtomicSync(archive.resolve(file), summary);
          warm.unlink(file);
          summarized++;
        } catch (e) {
          console.error("[Memory] summarize skip corrupt file:", file, e.message);
          // optional: unreadable/corrupt warm file — skipped so remaining files still summarize and archive
        }
      }
      return { success: true, summarized };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  // ---- TAG CONVERSATION ----
  ipcMain.handle("tag-conversation", async (event, { filename, tags }) => {
    try {
      const warm = scopedFs(path.join(getPath("memoryContext", DATA_DIR), "warm"));
      if (warm.exists(filename)) {
        const data = JSON.parse(warm.readText(filename));
        data.tags = tags || [];
        data.importance = calculateImportance(data.message || "", tags);
        writeJsonAtomicSync(warm.resolve(filename), data);
        return { success: true };
      }
      return { success: false, error: "File not found" };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  // ---- MEMORY V4 CONSOLIDATION STATUS ----
  ipcMain.handle("consolidation-daily", async () => {
    if (!memorySystem?.consolidation) return { success: false, error: "Memory not initialized" };
    return await memorySystem.consolidation.runDailyConsolidation();
  });

  ipcMain.handle("consolidation-weekly", async () => {
    if (!memorySystem?.consolidation) return { success: false, error: "Memory not initialized" };
    return await memorySystem.consolidation.runWeeklyConsolidation();
  });

  ipcMain.handle("consolidation-status", () => {
    if (!memorySystem?.consolidation) return { initialized: false };
    const state = memorySystem.consolidation.state;
    return {
      initialized: true,
      messagesSinceSummary: state.messagesSinceSummary,
      lastDailyConsolidation: state.lastDailyConsolidation,
      lastWeeklyConsolidation: state.lastWeeklyConsolidation,
      totalSummaries: state.summaries.length,
    };
  });

  // ---- KNOWLEDGE BASE ----
  ipcMain.handle("list-knowledge", () => {
    ensureKnowledgeDir(DATA_DIR, getPath);
    const kDir = scopedFs(getKnowledgePath(DATA_DIR, getPath));
    const files = kDir.list().filter((f) => f.endsWith(".json") || f.endsWith(".md"));
    return { success: true, files };
  });

  ipcMain.handle("save-knowledge", async (event, { name, content }) => {
    ensureKnowledgeDir(DATA_DIR, getPath);
    const kDir = scopedFs(getKnowledgePath(DATA_DIR, getPath));
    writeFileAtomicSync(kDir.resolve(name), content);
    return { success: true };
  });

  // ---- AI MEMORY IMPORT (PHASE 2 FIX: now writes to DCI) ----
  // One shared dialog→parse→write pipeline — the 5 import lanes only differ in
  // title/filters/parser/source (was the same 14-line template copied 5×).
  const importViaDialog = async ({
    title,
    filters,
    parse,
    sourceKey,
    sourceLabel,
    emptyError = "No memories found",
  }) => {
    const { dialog } = require("electron");
    const result = await dialog.showOpenDialog(mainWindow, { title, properties: ["openFile"], filters });
    if (result.canceled || !result.filePaths[0]) return { success: false, error: "No file selected" };
    try {
      const chosen = scopedFs(path.dirname(result.filePaths[0]));
      const entries = parse(chosen.readText(path.basename(result.filePaths[0])));
      if (entries.length === 0) return { success: false, error: emptyError };
      const count = _writeImportedMemories(entries, sourceKey, { DATA_DIR, getPath });
      return { success: true, imported: count, source: sourceLabel };
    } catch (e) {
      return _ipcFail(e);
    }
  };

  // The 5 lanes differ only in channel/label/parser + whether the export is JSON,
  // so they register through ONE owner — which is also the only place the
  // file→entries boundary exists, i.e. the only place a corrupt export can be
  // NAMED (parseExternalJson) instead of the engine's positional SyntaxError.
  const registerImportLane = (channel, label, parseEntries, json, emptyError) =>
    ipcMain.handle(channel, () =>
      importViaDialog({
        title: `Import ${label} Memory`,
        filters: [{ name: json ? "JSON" : "Text Files", extensions: json ? ["json"] : ["txt", "md"] }],
        parse: (raw) => parseEntries(json ? parseExternalJson(raw, label) : raw),
        sourceKey: channel.replace("import-", "").replace("-memory", ""), // was always the channel stem
        sourceLabel: label,
        emptyError,
      }),
    );

  registerImportLane("import-chatgpt-memory", "ChatGPT", _parseChatGPTMemory, true);
  registerImportLane("import-claude-memory", "Claude", _parseClaudeMemory, false);
  registerImportLane("import-gemini-memory", "Gemini", _parseGeminiMemory, true);
  registerImportLane("import-grok-memory", "Grok", _parseGrokMemory, false);
  registerImportLane("import-generic-memory", "Generic JSON", _parseGenericJSON, true, "No valid entries found");

  // ---- PASTE IMPORT (2026-12-12) -------------------------------------------
  // Text in, no file dialog: the Muse / Claude / Gemini "copy prompt -> paste the
  // answer" flow. dryRun previews the facts and writes nothing. Duplicate facts
  // (same normalised text, any source) are skipped, so re-pasting is a no-op.
  ipcMain.handle("import-memory-paste", async (event, { text, source = "paste", dryRun = false } = {}) => {
    if (typeof text !== "string" || !text.trim()) return { success: false, error: "Nothing to import" };
    try {
      const parsed = _parseMemorySnapshot(text);
      if (parsed.tooLarge)
        return { success: false, error: "That text is too large to paste. Paste a smaller snapshot." };
      if (parsed.entries.length === 0) {
        return {
          success: false,
          error: "No memories found in that text. Paste the answer the other AI gave you, one fact per line.",
        };
      }
      const sourceKey =
        String(source)
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "")
          .slice(0, 24) || "paste";
      const seen = _importedFactKeys({ DATA_DIR, getPath });
      const fresh = parsed.entries.filter((e) => !seen.has(e.key));
      if (dryRun) {
        return {
          success: true,
          imported: fresh.length,
          skipped: parsed.entries.length - fresh.length,
          dryRun: true,
          preview: fresh.map((e) => e.content),
        };
      }
      const count = _writeImportedMemories(fresh, sourceKey, { DATA_DIR, getPath });
      for (const e of fresh) seen.add(e.key);
      _saveImportedFactKeys(seen, { DATA_DIR, getPath });
      return { success: true, imported: count, skipped: parsed.entries.length - fresh.length, source: sourceKey };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  // ---- OPENCLAW IMPORT ----
  ipcMain.handle("import-openclaw-memory", async () => {
    const { dialog } = require("electron");
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "Import OpenClaw Memory",
      properties: ["openFile"],
      filters: [{ name: "Text Files", extensions: ["txt", "md"] }],
    });
    if (result.canceled || !result.filePaths[0]) return { success: false, error: "No file selected" };
    try {
      const picked = scopedFs(path.dirname(result.filePaths[0]));
      const content = picked.readText(path.basename(result.filePaths[0]));
      const lines = content.split("\n");
      // [C774] load→mutate→save serialised across instances (lost-update fix)
      const indexPath = path.join(getPath("memoryContext", DATA_DIR), "memory_index.json");
      // [2026-11-08 C774b fix] `index` is callback-scoped inside withRmwLockSync —
      // referencing it at return threw ReferenceError AFTER the save already hit
      // disk, so a successful import reported {success:false}. Capture the count
      // inside the lock instead.
      let imported = 0;
      withRmwLockSync(indexPath, () => {
        const index = loadMemoryIndex(DATA_DIR, getPath);
        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed.startsWith("## ")) {
            const topic = trimmed.substring(2).trim().toLowerCase();
            index.topics[topic] = {
              firstMentioned: new Date().toISOString(),
              lastMentioned: new Date().toISOString(),
              summary: "Imported from OpenClaw",
            };
          } else if (trimmed.length > 10 && trimmed.length < 200) {
            if (!index.facts.includes(trimmed)) index.facts.push(trimmed);
          }
        }
        saveMemoryIndex(index, DATA_DIR, getPath);
        imported = index.facts.length + Object.keys(index.topics).length;
      });
      return { success: true, imported, file: result.filePaths[0] };
    } catch (e) {
      return _ipcFail(e);
    }
  });
}

module.exports = {
  register,
  MEMORY_EXPORT_PROMPT,
  _contentHash,
  _parseMemorySnapshot,
  _jsonPasteEntries,
};
