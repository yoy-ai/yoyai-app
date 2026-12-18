"use strict";
/**
 * tool-defs-knowledge.js — Voice/media + dev-mode + specialist + memory + KB
 * Lineage/byte integrity owner: src/tests/unit/r21-tool-defs-pack-split.test.js (r21 G2)
 */

const { jsonSchema } = require("ai");
const path = require("path");
const fs = require("fs");
const logger = require("../logger");
const { getPath } = require("../paths");
const _tok = require("./multilingual-tokenizer.js");
const { S, execTool, laneBRecallErrors } = require("./tool-state");

// [debt 2026-11-13] warn-once latch for the recallContext MemoryKeeper path (bounded log, no retry)
let recallContextMkWarned = false;

// [ESLint 2026-11-16] single-owner helpers extracted from the four execute
// closures above the complexity limit (41/66/31/35 -> each <= 10). Pure
// cut-paste: no behaviour, message, counter or threshold change.
function _searchMemoryDirs(qWords, limit) {
  const results = [];
  const searchDirs = [
    { dir: getPath("memories", S._dataDir), source: "user_memories" },
    { dir: getPath("memory", S._dataDir), source: "memory_context" },
  ];
  for (const { dir, source } of searchDirs) {
    try {
      if (!fs.existsSync(dir)) continue;
      const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
      for (const f of files) {
        if (results.length >= limit) break;
        try {
          const raw = fs.readFileSync(path.join(dir, f), "utf8");
          const lower = raw.toLowerCase();
          const score = qWords.filter((w) => lower.includes(w)).length;
          if (score > 0) {
            let parsed;
            try {
              parsed = JSON.parse(raw);
            } catch (_) {
              laneBRecallErrors.corruptFiles += 1;
              parsed = { value: raw.substring(0, 500) };
            }
            results.push({
              key: f.replace(".json", ""),
              value: typeof parsed === "string" ? parsed.substring(0, 500) : parsed.value || raw.substring(0, 500),
              relevance: score >= qWords.length * 0.5 ? "high" : "partial",
              source,
              score,
            });
          }
        } catch (_) {
          laneBRecallErrors.skippedFiles += 1;
        }
      }
    } catch (_) {
      laneBRecallErrors.skippedDirs += 1;
    }
  }
  return results;
}

function _searchDciCorpus(qWords, remaining) {
  const results = [];
  try {
    const dciDir = getPath("dciCorpus", S._dataDir);
    if (fs.existsSync(dciDir)) {
      const corpusFiles = fs
        .readdirSync(dciDir)
        .filter((f) => f.endsWith(".jsonl"))
        .sort()
        .reverse()
        .slice(0, 50);
      for (const cf of corpusFiles) {
        if (results.length >= remaining) break;
        try {
          const lines = fs.readFileSync(path.join(dciDir, cf), "utf8").split("\n").filter(Boolean);
          for (const line of lines) {
            if (results.length >= remaining) break;
            try {
              const turn = JSON.parse(line);
              const turnText = (
                (turn.user || turn.userMessage || "") +
                " " +
                (turn.assistant || turn.aiMessage || "")
              ).toLowerCase();
              const score = qWords.filter((w) => turnText.includes(w)).length;
              if (score >= 2) {
                results.push({
                  key: cf.replace(".jsonl", ""),
                  value: (turn.user || turn.userMessage || "").substring(0, 200),
                  relevance: "dci_corpus_match",
                  source: "dci_corpus",
                  date: turn.date || turn.timestamp || null,
                  hint: "Found in conversation history.",
                  score,
                });
              }
            } catch (_) {
              laneBRecallErrors.dciCorruptLines += 1;
            }
          }
        } catch (_) {
          laneBRecallErrors.dciSkippedFiles += 1;
        }
      }
    }
  } catch (_) {
    laneBRecallErrors.corpusScanFailures += 1;
  }
  return results;
}

function _collectArchiveHits(hp, topicsRoot, ids, lo, hi, qWords) {
  const hits = [];
  for (const id of ids) {
    const rows = hp.readArchive(topicsRoot, id, { fromTs: lo, toTs: hi });
    if (!rows.length) continue;
    for (const r of rows) {
      if (qWords.length) {
        const low = String(r.text || "").toLowerCase();
        const score = qWords.filter((w) => low.includes(w)).length;
        if (score === 0) continue;
        hits.push({ id, r, score });
      } else {
        hits.push({ id, r, score: 0 });
      }
    }
  }
  // Keyword mode: best matches first. Otherwise chronological.
  if (qWords.length) hits.sort((a, b) => b.score - a.score || a.r.ts - b.r.ts);
  else hits.sort((a, b) => a.r.ts - b.r.ts);
  return hits;
}

function _renderArchivePage(hits, cap, page, topicId, query, qWords) {
  const per = String(page) > 0 ? Math.max(1, Math.floor(Number(page))) : 1;
  let budget = cap;
  let skip = (per - 1) * cap;
  const lines = [];
  let used = 0;
  let truncated = false;
  for (const h of hits) {
    const stamp = new Date(h.r.ts).toISOString().replace("T", " ").slice(0, 16);
    const line = "[" + stamp + "][" + h.id + "][" + (h.r.role || "?") + "] " + h.r.text;
    if (skip > 0) {
      if (line.length <= skip) {
        skip -= line.length;
        continue;
      }
      skip = 0;
    }
    if (budget - line.length < 0) {
      truncated = true;
      break;
    }
    lines.push(line);
    budget -= line.length + 1;
    used += line.length + 1;
  }
  const header =
    "ORIGINAL ARCHIVE — " +
    hits.length +
    " message(s) matched" +
    (topicId ? " in topic " + topicId : "") +
    (qWords.length ? ' for "' + query + '"' : "") +
    " | page " +
    per +
    (truncated ? " (more available — call again with page " + (per + 1) + ")" : "") +
    "\n";
  return header + lines.join("\n");
}

function _renderFullDoc(file, file_id, viaSearch) {
  const fullText = file.rawText || file.summary || "";
  const header =
    "FULL DOCUMENT: " +
    (file.filename || file_id) +
    " (" +
    (file.type ? file.type.toUpperCase() : "unknown") +
    ", " +
    (file.file_date || "unknown date") +
    ")";
  if (viaSearch) return header + "\n\n--- Full Content ---\n" + fullText;
  let meta = "";
  if (file.what_about) meta += "About: " + file.what_about + "\n";
  if (file.tags?.length) meta += "Tags: " + file.tags.join(", ") + "\n";
  if (file.people_names?.length) meta += "People: " + file.people_names.join(", ") + "\n";
  if (file.company_names?.length) meta += "Companies: " + file.company_names.join(", ") + "\n";
  if (file.locations?.length) meta += "Locations: " + file.locations.join(", ") + "\n";
  return header + "\n" + meta + "\n--- Full Content ---\n" + fullText;
}

function _pickResearchTier(query, budget) {
  const BUDGET_TIERS = {
    lite: { maxTokens: 2000, breadth: 2, depth: 0, maxSteps: 3, label: "Lite" },
    standard: { maxTokens: 8000, breadth: 3, depth: 1, maxSteps: 7, label: "Standard" },
    deep: { maxTokens: 20000, breadth: 4, depth: 2, maxSteps: 12, label: "Deep" },
  };
  let tier = BUDGET_TIERS.standard; // default
  if (budget === "auto") {
    const q = query.toLowerCase();
    const isComplex =
      q.length > 80 || /comprehens|detailed|in.depth|compare|versus|analysis|audit|review|full|everything/i.test(q);
    const isSimple = q.length < 30 && !isComplex;
    tier = isSimple ? BUDGET_TIERS.lite : isComplex ? BUDGET_TIERS.deep : BUDGET_TIERS.standard;
  } else if (BUDGET_TIERS[budget]) {
    tier = BUDGET_TIERS[budget];
  }
  return tier;
}

function _saveResearchReport(query, tier, result) {
  try {
    const { getPath } = require("../paths");
    const reportDir = getPath("researchReports", S._dataDir || "");
    const cacheDir = getPath("researchCache", S._dataDir || "");
    if (reportDir) {
      fs.mkdirSync(reportDir, { recursive: true });
      // Unicode-safe slug: keep all-language letters/digits (CJK etc.),
      // strip only illegal chars — prevents "____.md" garbage names
      const slug = query
        .slice(0, 40)
        .replace(/[/\\:<>\"|?*\u0000-\u001f]+/g, "")
        .replace(/\s+/g, "-")
        .replace(/-{2,}/g, "-")
        .replace(/^-+/, "")
        .replace(/-+$/, "")
        .toLowerCase();
      const date = new Date().toISOString().split("T")[0];
      const filename = `${date}_${slug}.md`;

      const fullReport = `# Research: ${result.intent || query}

**Date:** ${new Date().toISOString()}
**Budget:** ${tier.label} (~${tier.maxTokens} tokens)
**Steps:** ${result.stepsUsed || "?"}
**Confidence:** ${Math.round((result.confidence || 0.7) * 100)}%
**Model:** ${result.model || "unknown"}

---

## Summary

${result.summary}

${result.keyPoints?.length ? "## Key Points\n" + result.keyPoints.map((p) => `- ${p}`).join("\n") : ""}

${result.sources?.length ? "## Sources\n" + result.sources.map((s) => `- ${s}`).join("\n") : ""}
`;

      fs.writeFileSync(path.join(reportDir, filename), fullReport);

      if (cacheDir && result.rawResults) {
        fs.mkdirSync(cacheDir, { recursive: true });
        fs.writeFileSync(
          path.join(cacheDir, `${date}_${slug}.json`),
          JSON.stringify(result.rawResults, null, 2),
        );
      }

      // Notify chatroom
      if (S._executor && typeof S._executor._notifyFileSaved === "function") {
        return S._executor._notifyFileSaved(path.join(reportDir, filename), "Research Report");
      }
    }
  } catch (saveErr) {
    // Non-fatal — research still returns results to chat
    logger.debug("[research] Report save failed:", saveErr.message);
  }
  return Promise.resolve();
}

// ── Case File (consolidated — replaces startCaseFile/queryCaseFile/listCaseFiles) ──
// ── Voice & Media ─────────────────────────────────────────────────────────────
// NOTE: speak, listen_microphone, run_local_ai, list_local_models removed (Wave 3).
// TTS/STT handled by chatroom infrastructure. Local AI is system-level, not LLM tool.
const generateVideo = {
  description:
    "Generate a video from text or from an existing image (image-to-video). Pass imageUrl to animate an existing image.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      prompt: { type: "string", description: "Description of the desired video motion and scene" },
      duration: { type: "number", description: "Video duration in seconds (default: 5)" },
      style: { type: "string", description: "Visual style (e.g. cinematic, anime, realistic)" },
      imageUrl: {
        type: "string",
        description:
          "Local file path or URL of an image to animate (image-to-video). If omitted, generates from text only.",
      },
    },
    required: ["prompt"],
  }),
  execute: async (args) => execTool("generate_video", args),
};
const generateMusic = {
  description: "Generate music/audio using ElevenLabs or configured music gen provider.",
  inputSchema: jsonSchema({
    type: "object",
    properties: { prompt: { type: "string" }, style: { type: "string" }, duration: { type: "number" } },
    required: ["prompt"],
  }),
  execute: async (args) => execTool("generate_music", args),
};

const editVideo = {
  description:
    "Edit an existing video using AI (video-to-video) — change background, objects, style, or actions. Pass videoUrl to an existing video file and describe the edit in prompt.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      videoUrl: { type: "string", description: "Local file path or URL of the video to edit" },
      prompt: {
        type: "string",
        description: "Description of the edit to apply (e.g. 'change the background to a city alley')",
      },
      style: { type: "string", description: "Visual style (e.g. cinematic, anime, realistic)" },
    },
    required: ["videoUrl", "prompt"],
  }),
  execute: async (args) => execTool("edit_video", args),
};

// ── Dev Mode Tools (HQ Charles only) ──────────────────────────────────────────
const readFileChunk = {
  description:
    "Read a line range from a large source file (e.g. index.html). Essential for targeted reads without loading the whole file.",
  inputSchema: jsonSchema({
    type: "object",
    properties: { filePath: { type: "string" }, startLine: { type: "number" }, endLine: { type: "number" } },
    required: ["filePath", "startLine", "endLine"],
  }),
  execute: async ({ filePath, startLine, endLine }) => execTool("read_file_chunk", { filePath, startLine, endLine }),
};
const writeSourceFile = {
  description:
    "Full file rewrite with approval gate and git checkpoint. Use patch_source_file for large files — this rewrites everything.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      filePath: { type: "string" },
      content: { type: "string" },
      reason: { type: "string", description: "Why this change is needed" },
    },
    required: ["filePath", "content", "reason"],
  }),
  execute: async ({ filePath, content, reason }) => execTool("write_source_file", { filePath, content, reason }),
};

const patchSourceFile = {
  description:
    "Find-and-replace a section of a source file. Preferred for large files (index.html = 18K lines). oldText must match exactly — returns error if not found. Same approval gate + git checkpoint as write_source_file.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      filePath: { type: "string", description: "Absolute or relative path to the source file" },
      oldText: {
        type: "string",
        description: "Exact text to find and replace (must match exactly including whitespace and newlines)",
      },
      newText: { type: "string", description: "Replacement text" },
      reason: { type: "string", description: "Why this change is needed" },
    },
    required: ["filePath", "oldText", "newText", "reason"],
  }),
  execute: async ({ filePath, oldText, newText, reason }) =>
    execTool("patch_source_file", { filePath, oldText, newText, reason }),
};

// ── Specialist Agent Tools ────────────────────────────────────────────────────
// These route to always-on infrastructure agents (FileManager, RoutineAgent)
// and on-demand thinking agents (ResearchAgent).

const fileSaveSmart = {
  description:
    "Save content by intent — FileManager picks path and filename. Use when you don't have a specific path. Use save_file when you do.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      content: { type: "string", description: "Full content to save" },
      intent: { type: "string", description: "What this is — e.g. 'marble SEO report', 'research on AI trends'" },
      type: {
        type: "string",
        description: "Optional type hint: reports | research | images | code | notes | data | work",
      },
    },
    required: ["content", "intent"],
  }),
  execute: async ({ content, intent, type }) => {
    if (S._fileManager) {
      try {
        const result = await S._fileManager.save(content, intent, type);
        return `Saved to: ${result.path}\nFilename: ${result.name}`;
      } catch (e) {
        return `[FileManager error: ${e.message}] — falling back to execTool`;
      }
    }
    // Fallback: use existing save_file via executor
    const slug = (intent || "file")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "-")
      .slice(0, 40);
    return execTool("save_file", { filename: `${slug}.md`, content });
  },
};

const fileFindSmart = {
  description: "Find previously saved files by description, intent, or type. Returns matching file paths and metadata.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      description: {
        type: "string",
        description: "What you're looking for — e.g. 'marble report', 'research from last week'",
      },
      type: { type: "string", description: "Optional type filter: reports | research | images | code | notes | data" },
    },
    required: ["description"],
  }),
  execute: async ({ description, type }) => {
    if (S._fileManager) {
      const result = S._fileManager.find(description, type);
      if (!result.matches.length) return `No files found matching "${description}"`;
      return result.matches
        .map((f) => `• ${f.name}\n  Path: ${f.path}\n  Saved: ${f.savedAt || "unknown"}`)
        .join("\n\n");
    }
    return execTool("list_directory", { path: "~/Documents/" });
  },
};

// ── Semantic Tools (Internal AI) ─────────────────────────────────────────────

const {
  initSemanticTools: _initSemanticTools,
  semantic_find_files,
  semantic_find_duplicates,
  semantic_recall,
  semantic_cluster,
  semantic_similarity,
  semantic_priority_score,
} = require("./semantic-tools");

// ── Phase 2 Specialist Tools ──────────────────────────────────────────────────

// ── V6 P3: recall_original — read the untouched original chat back from the
// permanent archive (topics/<id>/archive.jsonl). This is the counterpart to
// the TOPIC/SUMMARY projection cards: a card carries a `⟦ref: arc <topic>@<ts>⟧`
// anchor, and this tool resolves that anchor to the full original text.
const recallOriginal = {
  description:
    "Read the ORIGINAL, un-compressed chat history back from the permanent archive. Use this whenever a summary/topic card shows a ref anchor (⟦ref: arc <topic>@<ts>⟧) or when you need the exact words of something said days/weeks ago. Returns messages with timestamps.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      topicId: {
        type: "string",
        description: 'Topic to read (e.g. "home"). Omit to search every topic.',
      },
      fromTs: { type: "number", description: "Start timestamp (ms epoch). Optional." },
      toTs: { type: "number", description: "End timestamp (ms epoch). Optional." },
      aroundTs: {
        type: "number",
        description: "Anchor timestamp (ms epoch) taken from a card ref — returns messages near it. Optional.",
      },
      query: { type: "string", description: "Keyword filter inside the original text. Optional." },
      maxChars: { type: "number", description: "Max characters to return (default 8000, hard cap 20000)." },
      page: { type: "number", description: "1-based page when the result is truncated (default 1)." },
    },
    required: [],
  }),
  execute: async ({ topicId, fromTs, toTs, aroundTs, query, maxChars = 8000, page = 1 }) => {
    if (!S._dataDir) return "[recall_original: data directory not set]";
    let hp;
    try {
      hp = require("./history-projection");
    } catch (e) {
      return "[recall_original: archive layer unavailable: " + e.message + "]";
    }

    const topicsRoot = getPath("topics", S._dataDir);
    let ids = [];
    if (topicId) {
      ids = [String(topicId)];
    } else {
      try {
        ids = fs
          .readdirSync(topicsRoot, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => d.name);
      } catch (e) {
        return "[recall_original: cannot list topics: " + e.message + "]";
      }
    }

    const WINDOW = 30 * 60 * 1000; // ±30 min around an anchor
    const lo = aroundTs ? aroundTs - WINDOW : Number(fromTs) || 0;
    const hi = aroundTs ? aroundTs + WINDOW : Number(toTs) || Infinity;

    const qWords = query
      ? _tok.tokenize(String(query).toLowerCase()).filter((w) => w.length > 1 || /[\u2E80-\u9FFF\uAC00-\uD7AF]/.test(w))
      : [];

    const hits = _collectArchiveHits(hp, topicsRoot, ids, lo, hi, qWords);
    if (!hits.length) {
      return (
        "[recall_original: nothing found" +
        (query ? ' for "' + query + '"' : "") +
        " in " +
        (topicId ? "topic " + topicId : ids.length + " topic(s)") +
        ". The archive may not have been written yet for this range.]"
      );
    }
    const cap = Math.min(Math.max(Number(maxChars) || 8000, 500), 20000);
    return _renderArchivePage(hits, cap, page, topicId, query, qWords);
  },
};

const recallContext = {
  description: "Search long-term memory for past decisions and context relevant to the current task.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      query: { type: "string", description: "What context to recall — e.g. 'Company project', 'relay bug fixes'" },
      limit: { type: "number", description: "Max memory items to return (default 5)" },
    },
    required: ["query"],
  }),
  execute: async ({ query, limit = 5 }) => {
    // Try MemoryKeeper first (if initialized)
    if (S._recallContext) {
      try {
        const brief = await S._recallContext(query, limit);
        if (brief) return brief;
      } catch (e) {
        // MemoryKeeper failure must not vanish: bounded once-warn, then fall through to file search
        if (!recallContextMkWarned) {
          recallContextMkWarned = true;
          logger.warn(`[SDK] recall_context MemoryKeeper unavailable — falling back to file search: ${e && e.message}`);
        }
      }
    }
    // Fallback: search profile/memories/ AND profile/memory-context/ AND dci-corpus/
    if (!S._dataDir) return "[recall_context: data directory not set]";
    const qLower = query.toLowerCase();
    const qWords = _tok.tokenize(qLower).filter((w) => w.length > 2 || /[\u2E80-\u9FFF\uAC00-\uD7AF]/.test(w));
    const results = _searchMemoryDirs(qWords, limit);
    if (results.length < limit) results.push(..._searchDciCorpus(qWords, limit - results.length));
    if (
      laneBRecallErrors.corruptFiles +
        laneBRecallErrors.skippedFiles +
        laneBRecallErrors.skippedDirs +
        laneBRecallErrors.dciCorruptLines +
        laneBRecallErrors.dciSkippedFiles +
        laneBRecallErrors.corpusScanFailures >
        0 &&
      !laneBRecallErrors.warned
    ) {
      laneBRecallErrors.warned = true;
      logger.warn(
        `[SDK] recall_context degraded — corrupt files: ${laneBRecallErrors.corruptFiles}, skipped files: ${laneBRecallErrors.skippedFiles + laneBRecallErrors.dciSkippedFiles}, skipped dirs: ${laneBRecallErrors.skippedDirs}, corrupt DCI lines: ${laneBRecallErrors.dciCorruptLines}, corpus scan failures: ${laneBRecallErrors.corpusScanFailures} (subsequent recalls degrade silently)`,
      );
    }
    if (results.length === 0) return `No relevant memories found for: "${query}"`;
    results.sort((a, b) => (b.score || 0) - (a.score || 0));
    return JSON.stringify(results.slice(0, limit), null, 2);
  },
};

// ── Memory Query (Phase 1 — Metadata indexing) ────────────────────────────────

const memoryQuery = {
  description: "Query memories by domain, priority, tags, or recency without knowing key names.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      mode: {
        type: "string",
        enum: ["domain", "priority", "tag", "recent", "most_used", "stats"],
        description: "Query mode: domain, priority, tag, recent, most_used, stats",
      },
      filter: {
        type: "string",
        description: "Filter value — domain name, priority level, tag, or days for recent",
      },
    },
    required: ["mode"],
  }),
  execute: async ({ mode, filter }) => {
    if (!S._memoryMetadata) return "[memory_query: metadata index not initialised — memory_write some memories first]";
    try {
      let results;
      switch (mode) {
        case "domain":
          results = S._memoryMetadata.getByDomain(filter || "personal");
          break;
        case "priority":
          results = S._memoryMetadata.getByPriority(filter || "normal");
          break;
        case "tag":
          results = filter ? S._memoryMetadata.getByTag(filter) : [];
          break;
        case "recent":
          results = S._memoryMetadata.getRecent(parseInt(filter, 10) || 7);
          break;
        case "most_used":
          results = S._memoryMetadata.getMostUsed(parseInt(filter, 10) || 10);
          break;
        case "stats":
          return JSON.stringify(S._memoryMetadata.getStats(), null, 2);
        default:
          return `[memory_query: unknown mode '${mode}']`;
      }
      if (!results.length) return `No memories found for ${mode}=${filter || "all"}`;
      return results
        .map(
          (m) =>
            `${m.key} [${m.domain}/${m.priority}] tags:${(m.tags || []).join(",") || "none"} accessed:${m.accessCount || 0}x`,
        )
        .join("\n");
    } catch (e) {
      return `[memory_query error: ${e.message}]`;
    }
  },
};

// ── Knowledge Base tools (FileAgent Layer 2) ─────────────────────────────────

const queryKnowledge = {
  description: "Search user's personal knowledge base (PDFs, docs, files). Use when asked about their own documents.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      question: {
        type: "string",
        description:
          "What to find — e.g. 'Carrera marble contract price', 'photos from ski trip 2005', 'local supplier invoices'",
      },
      type: { type: "string", description: "Optional file type filter: pdf | txt | md | jpg | mp4 | mp3 etc." },
    },
    required: ["question"],
  }),
  execute: async ({ question, type }) => {
    if (S._fileManager?.queryKnowledge) {
      try {
        const result = await S._fileManager.queryKnowledge(question, { type });
        return result.brief;
      } catch (e) {
        return `[KnowledgeBase error: ${e.message}]`;
      }
    }
    return "[FileAgent not initialized — knowledge base unavailable]";
  },
};

const listKnowledge = {
  description: "List all files in user's knowledge base by type or topic.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      type: { type: "string", description: "Filter by file type: pdf | txt | jpg | mp4 etc." },
      limit: { type: "number", description: "Max results (default 20)" },
    },
  }),
  execute: async ({ type, limit = 20 }) => {
    if (S._fileManager?.listKnowledge) {
      try {
        const files = S._fileManager.listKnowledge({ type, limit });
        if (!files.length)
          return "No files indexed in knowledge base yet. Ask user to drop files in their Knowledge folder.";
        const lines = files
          .slice(0, limit)
          .map(
            (f, i) =>
              `${i + 1}. ${f.filename} (${f.type?.toUpperCase()}) — ${f.what_about || f.file_date || "no description"}`,
          );
        return `**Knowledge Base (${files.length} files):**\n${lines.join("\n")}`;
      } catch (e) {
        return `[KnowledgeBase error: ${e.message}]`;
      }
    }
    return "[FileAgent not initialized]";
  },
};

// P5: read_document — mirrors memory_read for KB documents
const readDocument = {
  description:
    "Read the full content of a knowledge base document by file ID or name. Use after query_knowledge or list_knowledge when you need the complete text of a specific file. Similar to how memory_read works for conversations.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      file_id: {
        type: "string",
        description: "File ID or filename from query_knowledge/list_knowledge results",
      },
      question: {
        type: "string",
        description: "Optional: What you want to know from this document — focuses the extraction",
      },
    },
    required: ["file_id"],
  }),
  execute: async ({ file_id, question }) => {
    try {
      // Direct lookup — no search needed
      const kb = S._fileManager?.knowledgeBase;
      if (kb?.getById) {
        const file = kb.getById(file_id);
        if (file) return _renderFullDoc(file, file_id, false);
      }
      // Fallback: try search-based lookup
      if (S._fileManager?.queryKnowledge) {
        const result = await S._fileManager.queryKnowledge(question || file_id, { limit: 1 });
        if (result?.results && result.results.length > 0) return _renderFullDoc(result.results[0], file_id, true);
        if (result?.brief) return result.brief;
      }
      return "Document not found: " + file_id + ". Use list_knowledge to browse available files.";
    } catch (e) {
      return "[read_document error: " + e.message + "]";
    }
  },
};

const copyToWorks = {
  description: "Copy files from the knowledge base to user_works. Use after query_knowledge to save found files.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      paths: {
        type: "array",
        items: { type: "string" },
        description: "Absolute file paths to copy (from query_knowledge results)",
      },
      folder_name: {
        type: "string",
        description: "Name for the destination subfolder, e.g. 'ski-trip-2005' or 'marble-contracts'",
      },
    },
    required: ["paths", "folder_name"],
  }),
  execute: async ({ paths, folder_name }) => {
    if (S._fileManager?.copyToWorks) {
      try {
        const result = await S._fileManager.copyToWorks(paths, folder_name);
        return `✅ Copied ${result.copied} file(s) to user_works/${folder_name}/${result.skipped > 0 ? ` (${result.skipped} skipped)` : ""}\nLocation: ${result.destination}`;
      } catch (e) {
        return `[Copy error: ${e.message}]`;
      }
    }
    return "[FileAgent not initialized]";
  },
};

const compareFiles = {
  description: "Compare or synthesise info across multiple knowledge base files.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      question: {
        type: "string",
        description: "What to compare or ask about the files, e.g. 'compare payment terms across all contracts'",
      },
      file_refs: {
        type: "array",
        items: { type: "string" },
        description: "File names or paths to compare (from query_knowledge or list_knowledge results)",
      },
    },
    required: ["question", "file_refs"],
  }),
  execute: async ({ question, file_refs }) => {
    if (S._fileManager?.compareFiles) {
      try {
        return await S._fileManager.compareFiles(question, file_refs);
      } catch (e) {
        return `[Compare error: ${e.message}]`;
      }
    }
    return "[FileAgent not initialized]";
  },
};

const ingestFiles = {
  description: "Scan and ingest user's Knowledge folder into the knowledge base. Use when new files have been added.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      folder: {
        type: "string",
        description: "Optional: specific folder path to scan. Defaults to user's Knowledge folder.",
      },
    },
  }),
  execute: async ({ folder } = {}) => {
    if (S._fileManager?.scan) {
      try {
        // If specific folder provided, temporarily add it
        if (folder) S._fileManager.addExtraPath(folder);

        const result = await S._fileManager.scan();
        const { processed = 0, skipped = 0, errors = 0 } = result;
        return `✅ Knowledge scan complete — ${processed} new files indexed, ${skipped} unchanged, ${errors > 0 ? `${errors} errors` : "no errors"}.`;
      } catch (e) {
        return `[Ingest error: ${e.message}]`;
      }
    }
    return "[FileAgent not initialized]";
  },
};

const researchTopic = {
  description:
    "Deep research engine: searches multiple queries, reads full pages, cross-references, synthesizes a cited report. Use for complex multi-source questions. Budget: lite (~2K tok), standard (~8K), deep (~20K), auto (default). Prefer over manual web_search+open_url loops.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      query: { type: "string", description: "What to research — be specific" },
      depth: { type: "string", description: "'quick' (3-4 searches) or 'deep' (up to 12 steps, default)" },
      budget: { type: "string", description: "Token budget: lite | standard | deep | auto (default)" },
    },
    required: ["query"],
  }),
  execute: async ({ query, depth = "deep", budget = "auto" }) => {
    const tier = _pickResearchTier(query, budget);
    if (S._runResearch) {
      try {
        const result = await S._runResearch(query, depth, {
          breadth: tier.breadth,
          maxDepth: tier.depth,
          maxTokens: tier.maxTokens,
        });
        await _saveResearchReport(query, tier, result);
        const sources = result.sources?.length
          ? `\n\n**Sources:**\n${result.sources.map((s) => `• ${s}`).join("\n")}`
          : "";
        const key = result.keyPoints?.length
          ? `\n\n**Key Points:**\n${result.keyPoints.map((p) => `• ${p}`).join("\n")}`
          : "";
        const tokenInfo = result.tokenUsage ? ` | ~${result.tokenUsage} tokens` : "";
        return `**Research: ${result.intent || query}**\n\n${result.summary}${key}${sources}\n\n*Confidence: ${Math.round((result.confidence || 0.7) * 100)}% | ${result.stepsUsed || "?"} steps | ${tier.label} budget${tokenInfo} | ${result.model || "unknown model"}*`;
      } catch (e) {
        return `[ResearchAgent error: ${e.message}] — try web_search instead`;
      }
    }
    // Fallback: single web search
    return execTool("web_search", { query, count: 8 });
  },
};

module.exports = {
  generateVideo,
  generateMusic,
  editVideo,
  readFileChunk,
  writeSourceFile,
  patchSourceFile,
  fileSaveSmart,
  fileFindSmart,
  recallContext,
  recallOriginal,
  memoryQuery,
  queryKnowledge,
  listKnowledge,
  readDocument,
  copyToWorks,
  compareFiles,
  ingestFiles,
  researchTopic,
};
