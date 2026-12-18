const _tok = require("./multilingual-tokenizer.js");
/**
 * Semantic Tools — Internal AI Extended Functions
 *
 * 6 read-only, embedding-based tools that enrich YOY's intelligence:
 *   1. semantic_find_files     — Find files by meaning, not filename
 *   2. semantic_find_duplicates — Detect near-duplicate files/memories
 *   3. semantic_recall         — Find memories by semantic meaning
 *   4. semantic_cluster        — Auto-group files/memories into topics
 *   5. semantic_similarity     — Compare two texts, score + classification
 *   6. semantic_priority_score — Score urgency of messages/documents
 *
 * All tools are READ-ONLY — never auto-delete, never auto-modify.
 * Zero external API calls — uses Qwen3-Embedding from Phase 1.
 *
 * @module semantic-tools
 */

const path = require("path");
const fs = require("fs");
const { getPath } = require("../paths");
const { jsonSchema } = require("ai");

// ─── Lazy-loaded services (resolved at execution time) ───

let _embeddingService = null;
let _semanticSearch = null;
let _knowledgeBase = null;
let _dataDir = null;

// Single owner for every "optional source unavailable" degradation trail.
// Was 7 hand-copied silent swallows; bounded to 200 chars so a chatty error
// can never flood the log, and it never throws.
function _optionalSourceTrail(site, e) {
  const msg = e && e.message ? String(e.message) : String(e || "no detail");
  console.warn(`[SEM-TOOLS] optional source unavailable (${site}): ${msg.slice(0, 200)}`);
}

// Single owner for relevance rounding (was inlined 3x).
function _score(s) {
  return s ? Math.round(s * 100) / 100 : null;
}

// Single owner for the recall result row shape (was hand-copied 4x).
function _pushHit(results, source, key, relevance, text) {
  results.push({ source, key: key || "unknown", relevance, content: String(text || "").slice(0, 500) });
}

/**
 * Initialize semantic tools with service references.
 * Called once at agent startup.
 */
function initSemanticTools({ embeddingService, semanticSearch, knowledgeBase, dataDir }) {
  _embeddingService = embeddingService;
  _semanticSearch = semanticSearch;
  _knowledgeBase = knowledgeBase;
  _dataDir = dataDir;
}

// ─── Helpers ───

// [u285 seam-1] pure helpers + urgency signals lifted byte-verbatim
// -> src/runtime/sdk/semantic-tools-pure.js (leaf, no require-back)
const {
  _cosineSim,
  _kMeans,
  URGENCY_SIGNALS,
  _classifySimilarity,
} = require("./semantic-tools-pure.js");

/**
 * Read all memory files from disk
 */
function _readAllMemories() {
  if (!_dataDir) return [];
  const memDir = getPath("memories", _dataDir);
  if (!fs.existsSync(memDir)) return [];
  const results = [];
  try {
    const files = fs.readdirSync(memDir).filter(f => f.endsWith(".json"));
    for (const file of files) {
      try {
        const raw = fs.readFileSync(path.join(memDir, file), "utf8");
        const data = JSON.parse(raw);
        results.push({
          key: file.replace(".json", ""),
          value: typeof data === "string" ? data : JSON.stringify(data),
          raw: data,
        });
      } catch (e) { console.warn("[SEM-TOOLS] skip corrupted memory file:", file, e.message); }
    }
  } catch (e) { console.warn("[SEM-TOOLS] memory dir not readable:", memDir, e.message); }
  return results;
}

// Single owner for scope item collection — was hand-copied inside both
// semantic_find_duplicates and semantic_cluster (only minLen/kbLimit differ).
function _collectScopeItems(toolName, scope, minLen, kbLimit) {
  const items = [];
  if (scope === "memories" || scope === "all") {
    for (const m of _readAllMemories()) {
      if (m.value.length > minLen) { // skip trivially short entries
        items.push({ id: `memory:${m.key}`, text: m.value.slice(0, 500), source: "memory" });
      }
    }
  }
  if (scope === "knowledge" || scope === "all") {
    if (_knowledgeBase && typeof _knowledgeBase.query === "function") {
      try {
        for (const item of _knowledgeBase.list({ limit: kbLimit })) {
          const text = item.rawText || item.summary || item.what_about || "";
          if (text.length > minLen) {
            items.push({ id: `kb:${item.fileId || item.filename}`, text: text.slice(0, 500), source: "knowledge" });
          }
        }
      } catch (e) { /* optional source — KB unavailable for scan */ _optionalSourceTrail(`${toolName}/kb`, e); }
    }
  }
  return items;
}

// Single owner for pairwise duplicate grouping — was inlined nested loops
// inside semantic_find_duplicates.
function _groupDuplicates(items, embeddings, threshold, limit) {
  const duplicateGroups = [];
  const seen = new Set();
  for (let i = 0; i < embeddings.length; i++) {
    if (!embeddings[i] || seen.has(i)) continue;
    const group = { items: [items[i]], similarity: 1.0 };
    for (let j = i + 1; j < embeddings.length; j++) {
      if (!embeddings[j] || seen.has(j)) continue;
      const sim = _cosineSim(embeddings[i], embeddings[j]);
      if (sim >= threshold) {
        group.items.push(items[j]);
        group.similarity = Math.min(group.similarity, sim);
        seen.add(j);
      }
    }
    if (group.items.length > 1) {
      seen.add(i);
      group.similarity = Math.round(group.similarity * 100) / 100;
      duplicateGroups.push(group);
    }
    if (duplicateGroups.length >= limit) break;
  }
  return duplicateGroups;
}

// Single owner for the recall source fan-out — the semantic-index,
// knowledge-base and domain-facts blocks were hand-copied 3x inside
// semantic_recall; each source stays optional (bounded degradation trail).
async function _collectRecallSources(query, limit) {
  const results = [];

  // 1. Semantic search (vector-based)
  if (_semanticSearch && typeof _semanticSearch.search === "function") {
    try {
      const ssResults = await _semanticSearch.search(query, { limit });
      if (ssResults) {
        for (const r of ssResults.slice(0, limit)) {
          _pushHit(results, "semantic-index", r.id, _score(r.score), r.text || r.content);
        }
      }
    } catch (e) { /* optional source — unavailable, skip to next search source */ _optionalSourceTrail("semantic_recall/search", e); }
  }

  // 2. Knowledge base search
  if (_knowledgeBase && typeof _knowledgeBase.query === "function") {
    try {
      const kbRaw = await _knowledgeBase.query(query, { limit });
      const kbResults = Array.isArray(kbRaw) ? kbRaw : (kbRaw?.results || []);
      if (kbResults.length > 0) {
        for (const r of kbResults.slice(0, limit)) {
          _pushHit(results, "knowledge-base", r.fileId || r.filename, _score(r.score), r.rawText || r.summary || r.what_about);
        }
      }
    } catch (e) { /* optional source — unavailable, skip to next search source */ _optionalSourceTrail("semantic_recall/kb", e); }
  }

  // 3. Domain facts search
  if (_semanticSearch && typeof _semanticSearch.searchAllDomainFacts === "function") {
    try {
      const factResults = await _semanticSearch.searchAllDomainFacts(query, limit);
      if (factResults) {
        for (const r of factResults.slice(0, limit)) {
          _pushHit(results, "domain-facts", r.factId || r.id, _score(r.score), r.text || r.fact);
        }
      }
    } catch (e) { /* optional source — unavailable, skip to next search source */ _optionalSourceTrail("semantic_recall/domain-facts", e); }
  }

  return results;
}

// Single owner for sort-by-relevance + key-dedupe + cap — was inlined
// inside semantic_recall.
function _dedupeByRelevance(results, limit) {
  results.sort((a, b) => (b.relevance || 0) - (a.relevance || 0));
  const seen = new Set();
  return results.filter(r => {
    if (seen.has(r.key)) return false;
    seen.add(r.key);
    return true;
  }).slice(0, limit);
}

// Single owner for the keyword-over-raw-memories fallback — was inlined
// inside semantic_recall.
function _keywordMemoryHits(results, query, limit) {
  const queryWords = _tok.tokenize(query.toLowerCase()).filter(w => w.length > 2 || /[\u2E80-\u9FFF\uAC00-\uD7AF]/.test(w));
  for (const mem of _readAllMemories()) {
    if (results.length >= limit) break;
    const textLower = mem.value.toLowerCase();
    const matchCount = queryWords.filter(w => textLower.includes(w)).length;
    if (matchCount > 0 && !results.find(r => r.key === mem.key)) {
      _pushHit(results, "memory-file", mem.key, Math.round((matchCount / queryWords.length) * 100) / 100, mem.value);
    }
  }
}

// ═══════════════════════════════════════════════════════════════
// TOOL 1: semantic_find_files
// ═══════════════════════════════════════════════════════════════

const semanticFindFiles = {
  description:
    "Find files by semantic meaning, not just filename. Searches file contents and knowledge base to find files related to what you're looking for. More powerful than filename-based search.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "What you're looking for — described in natural language (e.g. 'the contract with Microsoft', 'Q3 financial report')",
      },
      limit: {
        type: "number",
        description: "Max results to return (default: 10)",
      },
    },
    required: ["query"],
  }),
  execute: async ({ query, limit = 10 }) => {
    try {
      // 1. Try knowledge base search first
      if (_knowledgeBase && typeof _knowledgeBase.query === "function") {
        try {
          const kbRaw = await _knowledgeBase.query(query, { limit });
          const kbResults = Array.isArray(kbRaw) ? kbRaw : (kbRaw?.results || []);
          if (kbResults.length > 0) {
            const formatted = kbResults.slice(0, limit).map((r, i) => ({
              rank: i + 1,
              source: "knowledge-base",
              title: r.filename || r.what_about || "untitled",
              relevance: r.score ? Math.round(r.score * 100) / 100 : null,
              excerpt: (r.rawText || r.summary || r.what_about || "").slice(0, 200),
            }));
            return JSON.stringify({ tool: "semantic_find_files", query, results: formatted, total: formatted.length }, null, 2);
          }
        } catch (e) { /* optional source — KB unavailable, continue to semantic search */ _optionalSourceTrail("semantic_find_files/kb", e); }
      }

      // 2. Try semantic search (vector search)
      if (_semanticSearch && typeof _semanticSearch.search === "function") {
        try {
          const ssResults = await _semanticSearch.search(query, { limit });
          if (ssResults && ssResults.length > 0) {
            const formatted = ssResults.slice(0, limit).map((r, i) => ({
              rank: i + 1,
              source: r.type || "semantic-index",
              title: r.id || "untitled",
              relevance: r.score ? Math.round(r.score * 100) / 100 : null,
              excerpt: (r.text || r.content || "").slice(0, 200),
            }));
            return JSON.stringify({ tool: "semantic_find_files", query, results: formatted, total: formatted.length }, null, 2);
          }
        } catch (e) { /* optional source — semantic search unavailable, continue to memory fallback */ _optionalSourceTrail("semantic_find_files/search", e); }
      }

      // 3. Fallback: keyword search through memories
      const memories = _readAllMemories();
      // Keyword fallback is pure text matching — it must NOT require embeddings.
      if (memories.length > 0) {
        const queryLower = query.toLowerCase();
        const queryWords = _tok.tokenize(queryLower).filter(w => w.length > 2 || /[\u2E80-\u9FFF\uAC00-\uD7AF]/.test(w));

        // Score each memory by keyword overlap (pure text — no embedding needed)
        const scored = [];
        for (const mem of memories) {
          const textLower = mem.value.toLowerCase();
          // Keyword overlap score
          const keywordScore = queryWords.filter(w => textLower.includes(w)).length / Math.max(queryWords.length, 1);
          scored.push({ ...mem, keywordScore });
        }

        // Sort by keyword score
        scored.sort((a, b) => b.keywordScore - a.keywordScore);

        const topResults = scored.filter(m => m.keywordScore > 0).slice(0, limit);
        if (topResults.length > 0) {
          const formatted = topResults.map((r, i) => ({
            rank: i + 1,
            source: "memory",
            key: r.key,
            relevance: Math.round(r.keywordScore * 100) / 100,
            excerpt: r.value.slice(0, 200),
          }));
          return JSON.stringify({ tool: "semantic_find_files", query, results: formatted, total: formatted.length, note: "Keyword fallback — vector search unavailable" }, null, 2);
        }
      }

      return JSON.stringify({ tool: "semantic_find_files", query, results: [], total: 0, note: "No matching files found" }, null, 2);
    } catch (e) {
      return `[semantic_find_files error: ${e.message}]`;
    }
  },
};

// ═══════════════════════════════════════════════════════════════
// TOOL 2: semantic_find_duplicates
// ═══════════════════════════════════════════════════════════════

const semanticFindDuplicates = {
  description:
    "Detect near-duplicate files or memories. Compares content semantically to find items that say the same thing in different words. Useful for cleanup and deduplication.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      scope: {
        type: "string",
        enum: ["memories", "knowledge", "all"],
        description: "Where to search for duplicates (default: all)",
      },
      threshold: {
        type: "number",
        description: "Similarity threshold 0-1 (default: 0.85). Higher = stricter matching.",
      },
      limit: {
        type: "number",
        description: "Max duplicate groups to return (default: 20)",
      },
    },
  }),
  execute: async ({ scope = "all", threshold = 0.85, limit = 20 }) => {
    try {
      if (!_embeddingService) {
        return "[semantic_find_duplicates: embedding service unavailable — cannot compute similarity]";
      }

      // Collect all text items (single owner — shared with semantic_cluster)
      const items = _collectScopeItems("semantic_find_duplicates", scope, 10, 100);

      if (items.length < 2) {
        return JSON.stringify({ tool: "semantic_find_duplicates", duplicateGroups: [], totalItems: items.length, note: "Not enough items to compare" }, null, 2);
      }

      // Embed all items (256D fast path — sufficient for duplicate detection)
      const texts = items.map(i => i.text);
      let embeddings;
      try {
        embeddings = await _embeddingService.embedBatchFast(texts);
      } catch (_) {
        return "[semantic_find_duplicates: embedding failed — cannot compute similarity]";
      }

      // Pairwise comparison (single owner)
      const duplicateGroups = _groupDuplicates(items, embeddings, threshold, limit);

      // Format output
      const formatted = duplicateGroups.map(g => ({
        similarity: g.similarity,
        items: g.items.map(i => ({ id: i.id, source: i.source, excerpt: i.text.slice(0, 150) })),
      }));

      return JSON.stringify({
        tool: "semantic_find_duplicates",
        scope,
        threshold,
        duplicateGroups: formatted,
        totalItems: items.length,
        totalDuplicates: formatted.reduce((sum, g) => sum + g.items.length, 0),
      }, null, 2);
    } catch (e) {
      return `[semantic_find_duplicates error: ${e.message}]`;
    }
  },
};

// ═══════════════════════════════════════════════════════════════
// TOOL 3: semantic_recall
// ═══════════════════════════════════════════════════════════════

const semanticRecall = {
  description:
    "Find memories by semantic meaning. Unlike memory_read (exact key), this finds memories related to what you're thinking about, even if you don't remember the exact key name. Searches across all stored memories, knowledge, and context.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "What you're trying to remember — in natural language (e.g. 'that client meeting about pricing', 'the API key setup process')",
      },
      limit: {
        type: "number",
        description: "Max results (default: 5)",
      },
    },
    required: ["query"],
  }),
  execute: async ({ query, limit = 5 }) => {
    try {
      // Sources 1-3 fan-out (single owner: semantic-index / knowledge-base / domain-facts)
      const results = await _collectRecallSources(query, limit);

      // 4. Keyword fallback through raw memories (single owner)
      if (results.length < limit) _keywordMemoryHits(results, query, limit);

      // Sort by relevance and deduplicate (single owner)
      const deduped = _dedupeByRelevance(results, limit);

      return JSON.stringify({
        tool: "semantic_recall",
        query,
        results: deduped,
        total: deduped.length,
      }, null, 2);
    } catch (e) {
      return `[semantic_recall error: ${e.message}]`;
    }
  },
};

// ═══════════════════════════════════════════════════════════════
// TOOL 4: semantic_cluster
// ═══════════════════════════════════════════════════════════════

const semanticCluster = {
  description:
    "Auto-group files, memories, or documents into topics by semantic similarity. Discovers natural clusters without predefined categories. Useful for understanding what topics exist in your knowledge base.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      scope: {
        type: "string",
        enum: ["memories", "knowledge", "all"],
        description: "What to cluster (default: all)",
      },
      k: {
        type: "number",
        description: "Number of clusters to find (default: auto-detect)",
      },
      limit: {
        type: "number",
        description: "Max items per cluster to list (default: 5)",
      },
    },
  }),
  execute: async ({ scope = "all", k, limit = 5 }) => {
    try {
      if (!_embeddingService) {
        return "[semantic_cluster: embedding service unavailable]";
      }

      // Collect items (single owner — shared with semantic_find_duplicates)
      const items = _collectScopeItems("semantic_cluster", scope, 20, 200);

      if (items.length < 3) {
        return JSON.stringify({ tool: "semantic_cluster", clusters: [], totalItems: items.length, note: "Not enough items to cluster (need at least 3)" }, null, 2);
      }

      // Auto-detect k if not provided
      const numClusters = k || Math.max(2, Math.min(Math.ceil(Math.sqrt(items.length)), 10));

      // Embed all items (256D fast path)
      const texts = items.map(i => i.text);
      let embeddings;
      try {
        embeddings = await _embeddingService.embedBatchFast(texts);
      } catch (_) {
        return "[semantic_cluster: embedding failed]";
      }

      // Filter out failed embeddings
      const validVectors = [];
      const validItems = [];
      for (let i = 0; i < embeddings.length; i++) {
        if (embeddings[i]) {
          validVectors.push(embeddings[i]);
          validItems.push(items[i]);
        }
      }

      if (validVectors.length < 3) {
        return JSON.stringify({ tool: "semantic_cluster", clusters: [], totalItems: validVectors.length, note: "Not enough valid embeddings" }, null, 2);
      }

      // Run K-means
      const actualK = Math.min(numClusters, validVectors.length);
      const clusters = _kMeans(validVectors, actualK);

      // Generate topic labels using centroid keywords
      const formatted = clusters.map((cluster, idx) => {
        const members = cluster.indices.map(i => validItems[i]);
        // Find most common meaningful words across members as topic label
        const wordFreq = {};
        for (const m of members) {
          const words = _tok.tokenize(m.text.toLowerCase()).filter(w => w.length > 4 || /[\u2E80-\u9FFF\uAC00-\uD7AF]/.test(w));
          for (const w of words) {
            wordFreq[w] = (wordFreq[w] || 0) + 1;
          }
        }
        const topWords = Object.entries(wordFreq)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 5)
          .map(([w]) => w);

        return {
          clusterId: idx + 1,
          topicKeywords: topWords,
          memberCount: members.length,
          members: members.slice(0, limit).map(m => ({
            id: m.id,
            source: m.source,
            excerpt: m.text.slice(0, 120),
          })),
        };
      });

      return JSON.stringify({
        tool: "semantic_cluster",
        scope,
        totalItems: validVectors.length,
        clusterCount: formatted.length,
        clusters: formatted.sort((a, b) => b.memberCount - a.memberCount),
      }, null, 2);
    } catch (e) {
      return `[semantic_cluster error: ${e.message}]`;
    }
  },
};

// ═══════════════════════════════════════════════════════════════
// TOOL 5: semantic_similarity
// ═══════════════════════════════════════════════════════════════

const semanticSimilarity = {
  description:
    "Compare two pieces of text and return a semantic similarity score with classification. Useful for checking if two documents say the same thing, if a response matches a question, or if content is duplicated.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      text_a: {
        type: "string",
        description: "First text to compare",
      },
      text_b: {
        type: "string",
        description: "Second text to compare",
      },
      detailed: {
        type: "boolean",
        description: "Include per-dimension analysis (default: false)",
      },
    },
    required: ["text_a", "text_b"],
  }),
  execute: async ({ text_a, text_b, detailed = false }) => {
    try {
      if (!_embeddingService) {
        return "[semantic_similarity: embedding service unavailable]";
      }

      // Embed both texts (256D fast path — sufficient for comparison)
      const [embA, embB] = await _embeddingService.embedBatchFast([text_a, text_b]);

      if (!embA || !embB) {
        return "[semantic_similarity: embedding failed for one or both texts]";
      }

      const similarity = _cosineSim(embA, embB);
      const classification = _classifySimilarity(similarity);

      const result = {
        tool: "semantic_similarity",
        similarity: Math.round(similarity * 10000) / 10000,
        classification,
        text_a_preview: text_a.slice(0, 100),
        text_b_preview: text_b.slice(0, 100),
      };

      if (detailed) {
        // Word overlap analysis
        const wordsA = new Set(_tok.tokenize(text_a.toLowerCase()).filter(w => w.length > 3 || /[\u2E80-\u9FFF\uAC00-\uD7AF]/.test(w)));
        const wordsB = new Set(_tok.tokenize(text_b.toLowerCase()).filter(w => w.length > 3 || /[\u2E80-\u9FFF\uAC00-\uD7AF]/.test(w)));
        const overlap = [...wordsA].filter(w => wordsB.has(w));
        const jaccard = overlap.length / (wordsA.size + wordsB.size - overlap.length) || 0;

        result.analysis = {
          wordOverlap: overlap.length,
          jaccardIndex: Math.round(jaccard * 10000) / 10000,
          sharedWords: overlap.slice(0, 10),
          text_a_length: text_a.length,
          text_b_length: text_b.length,
        };
      }

      return JSON.stringify(result, null, 2);
    } catch (e) {
      return `[semantic_similarity error: ${e.message}]`;
    }
  },
};

// ═══════════════════════════════════════════════════════════════
// TOOL 6: semantic_priority_score
// ═══════════════════════════════════════════════════════════════

const semanticPriorityScore = {
  description:
    "Score the urgency/priority of a message or document. Returns a priority level (critical/high/medium/low) with confidence score. Useful for triaging messages, prioritizing tasks, or deciding what to address first.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      text: {
        type: "string",
        description: "The message or document text to score",
      },
      context: {
        type: "string",
        description: "Optional context about the source (e.g. 'email from client', 'slack message')",
      },
    },
    required: ["text"],
  }),
  execute: async ({ text, context }) => {
    try {
      // Keyword scoring (Step 1) needs no embeddings; Step 2 degrades gracefully
      // on its own if the embedding service is unavailable.
      const textLower = text.toLowerCase();

      // Step 1: Keyword-based urgency signals
      let maxWeight = 0;
      let detectedLevel = "low";
      const matchedSignals = [];

      for (const [level, config] of Object.entries(URGENCY_SIGNALS)) {
        for (const keyword of config.keywords) {
          if (textLower.includes(keyword)) {
            if (config.weight > maxWeight) {
              maxWeight = config.weight;
              detectedLevel = level;
            }
            matchedSignals.push({ level, keyword });
          }
        }
      }

      // Step 2: Semantic comparison against urgency prototypes
      // These represent the "ideal" urgent vs non-urgent message
      const urgencyPrototypes = {
        critical: "emergency critical system down crashed security breach data loss urgent asap right now immediately",
        high: "important deadline today tonight blocker blocking stuck fix bug error fail need to resolve",
        medium: "should need please review check update next step when can you",
        low: "when you have time no rush eventually later maybe consider think about",
      };

      let bestSemanticLevel = "low";
      let bestSemanticScore = 0;

      try {
        const textEmbedding = await _embeddingService.embedFast(text);
        if (textEmbedding) {
          const prototypeTexts = Object.values(urgencyPrototypes);
          const prototypeEmbeddings = await _embeddingService.embedBatchFast(prototypeTexts);

          for (let i = 0; i < prototypeEmbeddings.length; i++) {
            if (!prototypeEmbeddings[i]) continue;
            const sim = _cosineSim(textEmbedding, prototypeEmbeddings[i]);
            if (sim > bestSemanticScore) {
              bestSemanticScore = sim;
              bestSemanticLevel = Object.keys(urgencyPrototypes)[i];
            }
          }
        }
      } catch (e) {
        // Semantic scoring failed — rely on keyword analysis only (non-fatal — keyword signals weighted 70%)
        console.warn("[SEM-TOOLS] urgency embedding failed — keyword-only scoring:", e.message);
      }

      // Step 3: Combine keyword + semantic scores
      // Keyword signals are stronger (explicit urgency words) — weighted 70%
      // Semantic similarity catches implicit urgency — weighted 30%
      const levelOrder = { critical: 4, high: 3, medium: 2, low: 1 };
      const combinedLevel = levelOrder[detectedLevel] >= levelOrder[bestSemanticLevel]
        ? detectedLevel
        : bestSemanticLevel;

      // Confidence: how strong the signals are
      const confidence = maxWeight > 0
        ? Math.round(Math.min(maxWeight * 0.7 + bestSemanticScore * 0.3, 1.0) * 100) / 100
        : Math.round(bestSemanticScore * 100) / 100;

      return JSON.stringify({
        tool: "semantic_priority_score",
        priority: combinedLevel,
        confidence,
        analysis: {
          keywordLevel: detectedLevel,
          semanticLevel: bestSemanticLevel,
          semanticScore: Math.round(bestSemanticScore * 10000) / 10000,
          matchedSignals: matchedSignals.slice(0, 5),
          context: context || null,
        },
        recommendation: combinedLevel === "critical"
          ? "Address immediately"
          : combinedLevel === "high"
            ? "Address soon — likely time-sensitive"
            : combinedLevel === "medium"
              ? "Normal priority — address in due course"
              : "Low priority — address when convenient",
      }, null, 2);
    } catch (e) {
      return `[semantic_priority_score error: ${e.message}]`;
    }
  },
};

// ═══════════════════════════════════════════════════════════════
// Exports
// ═══════════════════════════════════════════════════════════════

module.exports = {
  initSemanticTools,
  semantic_find_files: semanticFindFiles,
  semantic_find_duplicates: semanticFindDuplicates,
  semantic_recall: semanticRecall,
  semantic_cluster: semanticCluster,
  semantic_similarity: semanticSimilarity,
  semantic_priority_score: semanticPriorityScore,
};
