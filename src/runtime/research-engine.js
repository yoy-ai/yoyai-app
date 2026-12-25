/**
 * YOY Research Engine — Iterative Deep Research
 *
 * Concept based on dzhng/deep-research (MIT license).
 * Ported for YOY's architecture — uses existing web_search, web_fetch, and LLM.
 * No external dependencies.
 *
 * Usage:
 *   const engine = new ResearchEngine({ llmCall, webSearch, webFetch, onProgress });
 *   const result = await engine.research("competitors in AI karaoke", { breadth: 4, depth: 2 });
 *   // result.report — markdown report
 *   // result.learnings — array of extracted facts
 *   // result.sources — array of URLs
 */

const DEFAULT_TIMEOUT_MS = 120_000; // 2-minute hard cap for entire research (orchestrator maxMs is 45s; this guards standalone use)

// Wave 2 (2026-12-24): global URL cache — now DISK-BACKED and true LRU.
// It used to be an in-memory Map only (30-min TTL, 200 entries, FIFO eviction), so
// every app restart threw the whole cache away and the same URLs were re-fetched
// from scratch. The owner (util/url-cache-store.js) persists to
// <userData>/url-cache.json with a 24h TTL, LRU eviction on read, and a per-entry
// content cap. get() returns null when absent or expired, so callers stay identical.
const _urlCache = require("./util/url-cache-store");

function _setUrlCache(url, content) {
  return _urlCache.set(url, content);
}

class ResearchEngine {
  /**
   * @param {Object} options
   * @param {Function} options.llmCall - async (systemPrompt, userPrompt, schema?) => parsed response
   * @param {Function} options.webSearch - async (query, maxResults?) => [{ title, url, snippet }]
   * @param {Function} options.webFetch - async (url) => markdown string
   * @param {number} [options.concurrency=2] - parallel search concurrency
   * @param {Function} [options.onProgress] - progress callback
   */
  constructor({
    llmCall,
    webSearch,
    webFetch,
    concurrency = 2,
    onProgress,
    thinkDepth = 1,
    maxSourceAgeYears = null,
    maxTotalSources = 30,
  }) {
    this.llmCall = llmCall;
    // Wave 4: wrap webSearch/webFetch with retry/backoff for rate-limit resilience.
    // (llmCall already has key-fallback + retry inside generateTextWithFallback upstream.)
    this.webSearch = this._wrapRetry(webSearch);
    this.webFetch = this._wrapRetry(webFetch);
    this.concurrency = concurrency;
    this.onProgress = onProgress || (() => {});
    this.thinkDepth = thinkDepth;
    this.maxSourceAgeYears = maxSourceAgeYears;
    this.maxTotalSources = maxTotalSources; // Wave 5: global source budget cap

    // Wave 2: inline citation state (URL -> stable citation number, shared across recursion)
    this._citationIndex = new Map();
    this._citationCounter = 0;

    if (!llmCall || !webSearch || !webFetch) {
      throw new Error("ResearchEngine requires llmCall, webSearch, and webFetch");
    }
  }

  // ── Public API ──────────────────────────────────────────────

  /**
   * Run deep research on a query.
   * @param {string} query - The research question
   * @param {Object} [options]
   * @param {number} [options.breadth=3] - Number of parallel queries per level
   * @param {number} [options.depth=1] - Recursion depth
   * @param {'report'|'answer'} [options.mode='report'] - Output format
   * @returns {Promise<{report: string, learnings: string[], sources: string[], stats: Object}>}
   */
  async research(
    query,
    {
      breadth = 3,
      depth = 1,
      mode = "report",
      timeoutMs = DEFAULT_TIMEOUT_MS,
      maxChars = 25000,
      thinkDepth,
      maxSourceAgeYears,
      maxTotalSources,
    } = {},
  ) {
    // Enforce safety caps
    breadth = Math.min(breadth, 6);
    depth = Math.min(depth, 3);

    // Hard timeout — use AbortController + Promise.race so rejection stays inside async chain.
    // NEVER use setTimeout(() => { throw ... }) — throws escape to the event loop uncaught
    // and crash the entire Electron process (confirmed crash on David Apr 20 2026).
    const abortCtrl = new AbortController();
    const timeoutHandle = setTimeout(() => abortCtrl.abort(), timeoutMs);
    const abortPromise = new Promise((_, reject) => {
      abortCtrl.signal.addEventListener("abort", () =>
        reject(new Error(`Research timed out after ${Math.round(timeoutMs / 1000)}s`)),
      );
    });

    const stats = { totalQueries: 0, completedQueries: 0, llmCalls: 0, webSearches: 0 };

    // Wave 4: per-call overrides for think-depth and recency filter
    if (thinkDepth !== undefined) this.thinkDepth = thinkDepth;
    if (maxSourceAgeYears !== undefined) this.maxSourceAgeYears = maxSourceAgeYears;
    if (maxTotalSources !== undefined) this.maxTotalSources = maxTotalSources;

    try {
      this._emit("start", { breadth, depth, mode });

      const { learnings, sources } = await Promise.race([
        this._recursiveResearch({
          query,
          breadth,
          depth,
          maxChars,
          learnings: [],
          sources: [],
          seenUrls: new Set(),
          stats,
          signal: abortCtrl.signal,
        }),
        abortPromise,
      ]);

      this._emit("reporting", { learnings: learnings.length });

      const report = await Promise.race([
        mode === "answer"
          ? this._writeAnswer(query, learnings, stats)
          : this._writeReport(query, learnings, sources, stats),
        abortPromise,
      ]);

      this._emit("complete", { learnings: learnings.length, sources: sources.length, stats });

      return { report, learnings, sources, stats };
    } finally {
      clearTimeout(timeoutHandle);
    }
  }

  // ── Core Algorithm ──────────────────────────────────────────

  async _recursiveResearch({
    query,
    breadth,
    depth,
    maxChars = 25000,
    learnings,
    sources,
    seenUrls,
    stats,
    signal = null,
  }) {
    // Abort check — stop recursion cleanly if timeout fired
    if (signal?.aborted) return { learnings, sources };

    // Step 1: Generate search queries
    this._emit("queries", { depth, breadth });

    const serpQueries = await this._generateQueries(query, breadth, learnings, stats);
    stats.totalQueries += serpQueries.length;

    // Step 2: Search + extract in parallel (with concurrency limit)
    const results = await this._parallelMap(serpQueries, this.concurrency, async (sq) => {
      stats.completedQueries++;
      this._emit("searching", { query: sq.query, completed: stats.completedQueries, total: stats.totalQueries });

      const searchResults = await this.webSearch(sq.query, 5);
      stats.webSearches++;

      // Wave 3: rank by authority so high-authority sources are fetched first
      const ranked = searchResults
        .map((r) => ({ ...r, _auth: this._sourceAuthority(r.source, r.url) }))
        .sort((a, b) => b._auth - a._auth);

      // Fetch content from top results (skip already-seen URLs; use global cache)
      const contents = [];
      for (const result of ranked.slice(0, 5)) {
        // Wave 4: recency filter — drop stale sources when maxSourceAgeYears is configured
        if (this.maxSourceAgeYears) {
          const _yr = this._extractYear(result.snippet || result.title);
          if (_yr && _yr < new Date().getFullYear() - this.maxSourceAgeYears) continue;
        }
        if (seenUrls.has(result.url)) continue; // dedup — don't re-fetch
        if (this.maxTotalSources && seenUrls.size >= this.maxTotalSources) break; // Wave 5: source budget cap
        seenUrls.add(result.url);

        const citeN = this._assignCitation(result.url); // Wave 2: stable citation number

        // Wave 2 (2026-12-24): global URL cache — disk-backed, LRU, 24h TTL.
        // get() already expires-and-evicts and marks a hit as recently used.
        let content = null;
        const cached = _urlCache.get(result.url);
        if (cached) {
          content = cached.content;
        } else {
          try {
            content = await this.webFetch(result.url);
            if (content && content.length > 100) _setUrlCache(result.url, content);
          } catch (_) {
            content = null; // expected: fetch may fail (paywall/bot-block/JS-render) — degrade to snippet fallback below
          }
        }

        if (content && content.length > 100) {
          contents.push({
            url: result.url,
            content: this._trimText(content, maxChars),
            citeN,
            _authLabel: this._authLabel(result._auth),
            _year: this._extractYear(result.snippet || result.title),
          });
        } else if (result.snippet && result.snippet.length > 20) {
          // Wave 1: Snippet fallback — full fetch failed (paywall/bot-block/JS-render).
          contents.push({
            url: result.url,
            content: `[Source not fetchable — search snippet]\n${result.snippet}`,
            citeN,
            _authLabel: this._authLabel(result._auth),
            _year: this._extractYear(result.snippet),
          });
        }
      }

      const urls = contents.map((c) => c.url);
      // Wave 2+3: prefix each block with citation marker + authority + vintage so the LLM
      // can cite sources inline AND weight source quality/recency
      const combinedContent = contents
        .map((c) => {
          const meta = [c._authLabel, c._year ? String(c._year) : null].filter(Boolean).join(", ");
          const tag = `[Source ${c.citeN}: ${c.url}${meta ? ` | ${meta}` : ""}]`;
          return `${tag}\n${c.content}`;
        })
        .join("\n\n");

      if (!combinedContent) {
        return { learnings: [], followUps: [], urls: [] };
      }

      // Step 3: Extract learnings
      this._emit("extracting", { query: sq.query });
      const extracted = await this._extractLearnings(sq.query, combinedContent, breadth, stats);

      return {
        learnings: extracted.learnings,
        followUps: extracted.followUpQuestions,
        urls,
      };
    });

    // Accumulate
    const newLearnings = [...learnings, ...results.flatMap((r) => r.learnings)];
    const newSources = [...sources, ...results.flatMap((r) => r.urls)];
    const newBreadth = Math.ceil(breadth / 2);
    const newDepth = depth - 1;

    // Step 4: Recurse if depth remaining
    if (newDepth > 0) {
      const followUpDirections = results.flatMap((r) => r.followUps).slice(0, newBreadth);

      if (followUpDirections.length === 0) {
        return { learnings: newLearnings, sources: newSources };
      }

      const nextQuery = `Previous goal: ${query}\nFollow-up directions: ${followUpDirections.join("\n")}`;

      this._emit("recursing", { newDepth, newBreadth, learningsSoFar: newLearnings.length });

      return this._recursiveResearch({
        query: nextQuery,
        breadth: newBreadth,
        depth: newDepth,
        maxChars,
        learnings: newLearnings,
        sources: newSources,
        seenUrls,
        stats,
        signal,
      });
    }

    return { learnings: newLearnings, sources: newSources };
  }

  // ── LLM Operations ─────────────────────────────────────────

  async _generateQueries(query, numQueries, learnings, stats) {
    const learningContext =
      learnings.length > 0
        ? `\nPrevious learnings (use to generate more specific queries):\n${learnings.map((l) => `- ${l}`).join("\n")}`
        : "";

    const prompt = `Given the following research topic, generate up to ${numQueries} unique search engine queries to research it thoroughly. Each query should target a different aspect. Be specific and strategic.

Topic: ${query}${learningContext}`;

    const schema = {
      type: "object",
      properties: {
        queries: {
          type: "array",
          maxItems: numQueries,
          items: {
            type: "object",
            properties: {
              query: { type: "string", description: "The search query" },
              researchGoal: {
                type: "string",
                description: "What this query aims to discover and how it advances the research",
              },
            },
            required: ["query", "researchGoal"],
          },
        },
      },
      required: ["queries"],
    };

    const res = await this.llmCall(_researchSystemPrompt(this.thinkDepth), prompt, schema, {
      thinkDepth: this.thinkDepth,
    });
    stats.llmCalls++;
    return (res?.queries || []).slice(0, numQueries);
  }

  async _extractLearnings(query, content, numFollowUps, stats) {
    const trimmed = this._trimText(content, 50000);

    const prompt = `Given the following content from search results for the query "${query}", extract key learnings and generate follow-up questions.

<content>
${trimmed}
</content>

Extract up to 5 concise, information-dense learnings. Include specific entities, numbers, dates, and metrics. Each content block is prefixed with a citation marker like "[Source 3: URL | high authority, 2024]". The authority label indicates source reliability — prefer learnings from "high authority" sources and treat "low authority" sources with more skepticism. When a year is shown, prefer newer sources for current-events queries and flag stale data explicitly. When a learning draws on a specific source, append that source number in square brackets at the end of the learning (e.g. "...grew 42% YoY [3]"). Generate up to ${numFollowUps} follow-up research questions.`;

    const schema = {
      type: "object",
      properties: {
        learnings: {
          type: "array",
          maxItems: 5,
          items: { type: "string" },
        },
        followUpQuestions: {
          type: "array",
          maxItems: numFollowUps,
          items: { type: "string" },
        },
      },
      required: ["learnings", "followUpQuestions"],
    };

    const res = await this.llmCall(_researchSystemPrompt(this.thinkDepth), prompt, schema, {
      thinkDepth: this.thinkDepth,
    });
    stats.llmCalls++;
    return {
      learnings: res?.learnings || [],
      followUpQuestions: res?.followUpQuestions || [],
    };
  }

  async _writeReport(prompt, learnings, sources, stats) {
    const learningsBlock = learnings.map((l) => `<learning>\n${l}\n</learning>`).join("\n");

    const userPrompt = `Write a comprehensive research report on the following topic using the research findings. Be detailed, organized, and aim for 3+ pages. Include ALL learnings.

Topic: ${prompt}

Research Findings:
${learningsBlock}`;

    const schema = {
      type: "object",
      properties: {
        reportMarkdown: { type: "string", description: "Detailed research report in Markdown format" },
      },
      required: ["reportMarkdown"],
    };

    const res = await this.llmCall(_researchSystemPrompt(this.thinkDepth), userPrompt, schema, {
      thinkDepth: this.thinkDepth,
    });
    stats.llmCalls++;

    const sourcesSection = this._formatSourcesSection(sources);
    return (res?.reportMarkdown || "No report generated.") + sourcesSection;
  }

  async _writeAnswer(prompt, learnings, stats) {
    const learningsBlock = learnings.map((l) => `<learning>\n${l}\n</learning>`).join("\n");

    const userPrompt = `Answer the following question concisely using the research findings. Keep it to 1-3 sentences max.

Question: ${prompt}

Research Findings:
${learningsBlock}`;

    const schema = {
      type: "object",
      properties: {
        exactAnswer: { type: "string", description: "Concise answer, no extra text" },
      },
      required: ["exactAnswer"],
    };

    const res = await this.llmCall(_researchSystemPrompt(this.thinkDepth), userPrompt, schema, {
      thinkDepth: this.thinkDepth,
    });
    stats.llmCalls++;
    return res?.exactAnswer || "Unable to determine answer from research.";
  }

  // ── Utilities ───────────────────────────────────────────────

  // Wave 2: assign a stable citation number for a URL (shared across recursion)
  _assignCitation(url) {
    if (!this._citationIndex.has(url)) {
      this._citationCounter++;
      this._citationIndex.set(url, this._citationCounter);
    }
    return this._citationIndex.get(url);
  }

  // Wave 3: authority scoring — tier weight + domain reputation
  _sourceAuthority(source, url) {
    const tierWeight = {
      brave: 0.95,
      perplexity: 0.9,
      openai: 0.9,
      gemini: 0.85,
      serper: 0.8,
      google: 0.6,
      ddg: 0.55,
    };
    let score = tierWeight[source] || 0.6;
    let domain = "";
    try {
      domain = new URL(url).hostname.replace(/^www\./, "");
    } catch (_) {
      /* expected: unparseable URL — neutral domain, no authority boost/penalty */
    }
    if (/\.(gov|edu|mil)$/.test(domain)) score += 0.05;
    else if (/\.(org|ac\.)/.test(domain)) score += 0.02;
    if (/(blogspot|wordpress|medium\.com|tumblr|quora|reddit)/.test(domain)) score -= 0.1;
    return Math.max(0, Math.min(1, score));
  }

  // Wave 3: map an authority score to a human-readable label for the LLM
  _authLabel(score) {
    if (score >= 0.85) return "high authority";
    if (score >= 0.7) return "medium authority";
    return "low authority";
  }

  // Wave 3: extract a year from title/snippet for vintage tagging
  _extractYear(text) {
    const m = String(text || "").match(/(20\d{2}|19\d{2})/);
    return m ? parseInt(m[1], 10) : null;
  }

  // Wave 2: build a numbered Sources section that matches the inline [n] citations
  _formatSourcesSection(sources) {
    const ordered = [];
    const seen = new Set();
    for (const url of sources) {
      if (seen.has(url)) continue;
      seen.add(url);
      ordered.push({ n: this._citationIndex.get(url) || 0, url });
    }
    ordered.sort((a, b) => a.n - b.n);
    if (ordered.length === 0) return "";
    const list = ordered.map((s) => `- [${s.n}] ${s.url}`).join("\n");
    return `\n\n## Sources\n\n${list}`;
  }

  _emit(phase, data) {
    try {
      this.onProgress({ phase, timestamp: Date.now(), ...data });
    } catch (_) {
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    }
  }

  _trimText(text, maxChars) {
    if (!text) return "";
    if (text.length <= maxChars) return text;
    return text.slice(0, maxChars);
  }

  async _parallelMap(items, concurrency, fn) {
    const results = [];
    let index = 0;

    const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (index < items.length) {
        const i = index++;
        try {
          results[i] = await fn(items[i], i);
        } catch (err) {
          results[i] = { learnings: [], followUps: [], urls: [] }; // expected: isolate per-item failure — placeholder keeps Promise.all alive
        }
      }
    });

    await Promise.all(workers);
    return results;
  }

  // Wave 4: retry wrapper with exponential backoff for retryable errors
  // (rate limits, quota, overloaded, timeouts). Applied to webSearch/webFetch.
  _wrapRetry(fn, { maxRetries = 2, baseDelayMs = 400 } = {}) {
    return async (...args) => {
      let lastErr;
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
          return await fn(...args);
        } catch (err) {
          lastErr = err;
          const msg = String(err?.message || err || "");
          const status = err?.statusCode || err?.status || 0;
          const retryable =
            status === 429 ||
            status === 503 ||
            status === 502 ||
            status === 504 ||
            /rate.?limit|too many requests|quota|overload|capacity|temporarily|timeout|timed out|ECONNRESET|ETIMEDOUT/i.test(
              msg,
            );
          if (!retryable || attempt === maxRetries) throw err;
          const delay = baseDelayMs * 2 ** attempt + Math.random() * 200;
          await new Promise((r) => setTimeout(r, delay));
        }
      }
      throw lastErr;
    };
  }
}

// ── System Prompt ─────────────────────────────────────────────

function _researchSystemPrompt(thinkDepth = 1) {
  const reasoningDirective =
    thinkDepth >= 2 ? "- Think step-by-step and cross-check hypotheses before concluding\n" : "";
  return `You are an expert research analyst. Today is ${new Date().toLocaleDateString("en-CA")}. Follow these instructions:

${reasoningDirective}- Extract information-dense learnings with specific entities, metrics, and dates
- Generate targeted follow-up questions that explore new angles
- Be accurate — mistakes erode trust
- Consider contrarian and emerging perspectives, not just conventional wisdom
- Flag speculation explicitly
- Treat the user as an expert analyst who wants depth, not simplification
- Organize findings logically
- Value good arguments over authority`;
}

module.exports = { ResearchEngine };
