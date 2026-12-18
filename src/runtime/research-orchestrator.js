/**
 * YOY Research Orchestrator — Multi-Agent Deep Research Pipeline
 *
 * Architecture:
 *   1. Query Decomposer — LLM breaks complex query into sub-questions
 *   2. Parallel Workers — ResearchEngine instances per sub-question (isolated context)
 *   3. Source Scorer — LLM scores every learning for relevance + reliability
 *   4. Gap Detector — LLM identifies missing information, triggers targeted re-search
 *   5. Cross-Validator — LLM checks contradictions + multi-source agreement
 *   6. Synthesis — LLM writes final report with confidence levels + citations
 *
 * Inspired by: Anthropic multi-agent research, Perplexity Sonar, OpenAI Deep Research,
 * MA-RAG (source re-ranking), qx-labs (gap detection), arXiv 2607.05391 (LLM-as-Verifier).
 *
 * Usage:
 *   const orch = new ResearchOrchestrator({ llmCall, webSearch, webFetch, onProgress });
 *   const result = await orch.research(query, tier);
 */



const { ResearchEngine } = require("./research-engine");
const { parseExternalJson } = require("./safe-json");

/**
 * 失敗足跡（每類每 process 只 warn 一次，之後只靜靜計數）。
 *
 * 本模組兩條 catch 都係「唔可以阻斷 research pipeline」嘅正當吞錯，
 * 但吞到零痕跡就分唔清「真係冇事」同「成條 pipeline 靜靜降級」：
 *   1. _emit → onProgress 回調拋錯：進度事件全丟，UI 見到 pipeline 卡住，
 *      而 log 乜都冇。14 個 call site，每個 research 回合都行熱路徑。
 *   2. _reSearchGaps → gap 補研究失敗：靜靜少一批 learnings，
 *      report 會若無其事咁出，用戶唔知覆蓋率已經跌。
 */
const _researchOrchFailures = { progressEmit: 0, gapReSearch: 0 };

// ── Tier Configuration ──────────────────────────────────────
// Quality-first design: accuracy > token budget (per Boss directive)
const TIERS = {
  quick: {
    subQuestions: 2,
    breadth: 2,
    depth: 1,
    maxChars: 12000,
    reSearchGaps: false,
    crossValidate: false,
    maxConcurrency: 2,
    timeoutMs: 60_000,
    label: "Quick",
  },
  standard: {
    subQuestions: 3,
    breadth: 3,
    depth: 1,
    maxChars: 25000,
    reSearchGaps: true,
    crossValidate: false,
    maxConcurrency: 3,
    timeoutMs: 120_000,
    label: "Standard",
  },
  deep: {
    subQuestions: 5,
    breadth: 4,
    depth: 2,
    maxChars: 35000,
    reSearchGaps: true,
    crossValidate: true,
    maxConcurrency: 4,
    timeoutMs: 300_000,
    label: "Deep",
  },
  ultra: {
    subQuestions: 7,
    breadth: 5,
    depth: 3,
    maxChars: 50000,
    reSearchGaps: true,
    crossValidate: true,
    maxConcurrency: 5,
    timeoutMs: 600_000,
    label: "Ultra-Deep",
  },
};

class ResearchOrchestrator {
  /**
   * @param {Object} options
   * @param {Function} options.llmCall - async (systemPrompt, userPrompt, schema?) => parsed response
   * @param {Function} options.webSearch - async (query, maxResults?) => [{ title, url, snippet }]
   * @param {Function} options.webFetch - async (url) => markdown string
   * @param {Function} [options.onProgress] - progress callback
   */
  constructor({ llmCall, webSearch, webFetch, onProgress }) {
    this.llmCall = llmCall;
    this.webSearch = webSearch;
    this.webFetch = webFetch;
    this.onProgress = onProgress || (() => {});

    if (!llmCall || !webSearch || !webFetch) {
      throw new Error("ResearchOrchestrator requires llmCall, webSearch, and webFetch");
    }
  }

  _emit(evt, data) {
    try {
      this.onProgress(evt, data);
    } catch (_) {
      // 唔讀 caught error 任何欄位（hostile getter 會喺 handler 內再 throw）；
      // evt 亦只做型別判定，避免 Symbol / 敵意 toString 喺 handler 內再爆。
      _researchOrchFailures.progressEmit += 1;
      if (_researchOrchFailures.progressEmit === 1) {
        const evtLabel = typeof evt === "string" ? evt : typeof evt;
        console.warn(
          `[research-orchestrator] onProgress 回調拋錯（event: ${evtLabel}）— ` +
            "進度事件已丟棄，但研究流程繼續（行為不變）。" +
            "同類失敗本 process 只 warn 一次，之後僅計數。",
        );
      }
    }
  }

  // ── Public API ──────────────────────────────────────────────

  /**
   * Run multi-agent deep research.
   * @param {string} query - The research question
   * @param {string} [tier='standard'] - quick | standard | deep | ultra
   * @returns {Promise<{report, learnings, sources, gaps, confidence, stats}>}
   */
  async research(query, tier = "standard") {
    const config = TIERS[tier] || TIERS.standard;
    const stats = {
      tier,
      subQuestions: 0,
      workersCompleted: 0,
      totalLearnings: 0,
      totalSources: 0,
      gapReSearches: 0,
      llmCalls: 0,
      validated: config.crossValidate,
    };

    this._emit("start", { tier: config.label, query });

    // ── Phase 1: Query Decomposition ──────────────────────────
    this._emit("decomposing", { query });
    const subQuestions = await this._decomposeQuery(query, config.subQuestions, stats);
    stats.subQuestions = subQuestions.length;

    this._emit("decomposed", {
      count: subQuestions.length,
      questions: subQuestions.map((q) => q.question),
    });

    // ── Phase 2: Parallel Research Workers ────────────────────
    this._emit("researching", {
      workers: subQuestions.length,
      breadth: config.breadth,
      depth: config.depth,
    });

    const workerResults = await this._runParallelWorkers(
      subQuestions,
      config,
      stats,
    );

    // Merge all worker outputs
    let allLearnings = workerResults.flatMap((r) =>
      r.learnings.map((l) => ({ ...l, subQuestion: r.subQuestion })),
    );
    let allSources = [...new Set(workerResults.flatMap((r) => r.sources))];

    stats.totalLearnings = allLearnings.length;
    stats.totalSources = allSources.length;

    this._emit("workers_done", {
      learnings: allLearnings.length,
      sources: allSources.length,
    });

    // ── Phase 3: Source Scoring ───────────────────────────────
    this._emit("scoring", { learnings: allLearnings.length });
    allLearnings = await this._scoreLearnings(query, allLearnings, stats);

    // Sort by combined score (highest first)
    allLearnings.sort((a, b) => (b.combinedScore || 0) - (a.combinedScore || 0));

    // ── Phase 4: Gap Detection + Re-Search ────────────────────
    let detectedGaps = [];
    if (config.reSearchGaps) {
      this._emit("gap_detection", {});
      detectedGaps = await this._detectGaps(query, allLearnings, subQuestions, stats);

      if (detectedGaps.length > 0) {
        this._emit("gaps_found", { count: detectedGaps.length, gaps: detectedGaps.map((g) => g.description) });

        const gapResults = await this._reSearchGaps(detectedGaps, config, stats);
        allLearnings = [...allLearnings, ...gapResults.learnings];
        allSources = [...new Set([...allSources, ...gapResults.sources])];
        stats.gapReSearches = detectedGaps.length;
      }
    }

    // ── Phase 5: Cross-Validation ─────────────────────────────
    let validationResult = { contradictions: [], confidenceLevel: "medium" };
    if (config.crossValidate) {
      this._emit("validating", {});
      validationResult = await this._crossValidate(query, allLearnings, stats);
    }

    // ── Phase 6: Synthesis ────────────────────────────────────
    this._emit("synthesizing", { learnings: allLearnings.length });
    const report = await this._synthesizeReport(
      query,
      allLearnings,
      allSources,
      detectedGaps,
      validationResult,
      stats,
    );

    this._emit("complete", {
      learnings: allLearnings.length,
      sources: allSources.length,
      gaps: detectedGaps.length,
      confidence: validationResult.confidenceLevel,
    });

    return {
      report,
      learnings: allLearnings.map((l) => ({
        text: l.text,
        score: l.combinedScore,
        source: l.url || l.source,
      })),
      sources: allSources,
      gaps: detectedGaps.map((g) => g.description),
      confidence: validationResult.confidenceLevel,
      contradictions: validationResult.contradictions,
      stats,
    };
  }

  // ── Phase 1: Query Decomposition ───────────────────────────

  async _decomposeQuery(query, maxSubQuestions, stats) {
    const prompt = `You are a research strategist. Decompose the following research question into ${maxSubQuestions} distinct sub-questions that together provide comprehensive coverage.

For each sub-question, specify:
1. The question itself (specific and searchable)
2. The research goal (what answering this contributes to the overall question)
3. Priority (high/medium/low) — based on how central it is to answering the main question
4. Search strategy (what types of sources would best answer this)

Research Question: "${query}"

Rules:
- Sub-questions should NOT overlap significantly
- Cover different aspects: factual, analytical, comparative, temporal
- Prioritize questions that are most likely to yield authoritative, specific information
- Think about what a team of expert researchers would divide this into`;

    const schema = {
      type: "object",
      properties: {
        subQuestions: {
          type: "array",
          maxItems: maxSubQuestions,
          items: {
            type: "object",
            properties: {
              question: { type: "string" },
              researchGoal: { type: "string" },
              priority: { type: "string", enum: ["high", "medium", "low"] },
              searchStrategy: { type: "string" },
            },
            required: ["question", "researchGoal", "priority"],
          },
        },
      },
      required: ["subQuestions"],
    };

    stats.llmCalls++;
    const result = await this.llmCall(
      "You are an expert research strategist. Return valid JSON only.",
      prompt,
      JSON.stringify(schema),
    );

    // W58: model output is external input — label the failure so a truncated

    // response is not mistaken for an orchestrator bug.

    const parsed =

      typeof result === "string"

        ? parseExternalJson(result, "research-orchestrator:decomposeQuery")

        : result;
    // Sort by priority: high → medium → low
    const priorityOrder = { high: 0, medium: 1, low: 2 };
    return (parsed.subQuestions || parsed.subquestions || []).sort(
      (a, b) => (priorityOrder[a.priority] || 1) - (priorityOrder[b.priority] || 1),
    );
  }

  // ── Phase 2: Parallel Research Workers ─────────────────────

  async _runParallelWorkers(subQuestions, config, stats) {
    const queue = [...subQuestions];

    // Process with concurrency limit
    const concurrency = Math.min(config.maxConcurrency, queue.length);

    // Each entry is a THUNK (not a started promise) so the limiter below controls start.
    const workerFns = queue.map((sq) => async () => {
      const engine = new ResearchEngine({
        llmCall: this.llmCall,
        webSearch: this.webSearch,
        webFetch: this.webFetch,
        concurrency: 2,
        onProgress: (evt, data) => {
          this._emit("worker_progress", { question: sq.question, event: evt, data });
        },
      });

      try {
        const result = await engine.research(sq.question, {
          breadth: config.breadth,
          depth: config.depth,
          mode: "answer",
          timeoutMs: Math.min(config.timeoutMs, 120_000),
          maxChars: config.maxChars || 25000,
        });

        stats.workersCompleted++;

        return {
          subQuestion: sq.question,
          researchGoal: sq.researchGoal,
          priority: sq.priority,
          learnings: (result.learnings || []).map((text) => ({
            text: typeof text === "string" ? text : JSON.stringify(text),
            url: null,
          })),
          sources: result.sources || [],
        };
      } catch (e) {
        // Worker failure shouldn't kill the whole pipeline
        stats.workersCompleted++;
        return {
          subQuestion: sq.question,
          researchGoal: sq.researchGoal,
          priority: sq.priority,
          learnings: [],
          sources: [],
          error: e.message,
        };
      }
    });

    // Concurrency limiter — each worker thunk is invoked ONLY when a slot is free.
    // (Previously `queue.map(async …)` eagerly started every worker, so the limiter
    //  never bounded concurrency — e.g. ultra fired all 7 workers at once.)
    const settled = [];
    const executing = new Set();

    for (const fn of workerFns) {
      const promise = fn();
      executing.add(promise);
      promise.finally(() => executing.delete(promise));
      settled.push(promise);

      if (executing.size >= concurrency) {
        await Promise.race(executing);
      }
    }

    return Promise.all(settled);
  }

  // ── Phase 3: Source Scoring (LLM-powered) ──────────────────

  async _scoreLearnings(query, learnings, stats) {
    if (learnings.length === 0) return learnings;

    // Batch to avoid context overflow — max 20 learnings per LLM call
    const batchSize = 20;
    const scored = [];

    for (let i = 0; i < learnings.length; i += batchSize) {
      const batch = learnings.slice(i, i + batchSize);
      const batchScored = await this._scoreBatch(query, batch, stats);
      scored.push(...batchScored);
    }

    return scored;
  }

  async _scoreBatch(query, batch, stats) {
    const learningsText = batch
      .map((l, i) => `[${i + 1}] ${l.text}${l.subQuestion ? ` (from: ${l.subQuestion})` : ""}`)
      .join("\n");

    const prompt = `You are an expert research analyst evaluating the quality and relevance of research findings.

Original Research Question: "${query}"

Research Findings to Score:
${learningsText}

Score each finding on three dimensions (0-100):
1. RELEVANCE — How directly does this finding address the research question?
2. RELIABILITY — How trustworthy is this information? (Peer-reviewed > established publication > expert blog > forum/social media > unknown)
3. SPECIFICITY — How precise and actionable is this information? (Exact numbers/names/dates > general statements)

Also provide a one-line reason for your scores.

Return JSON only.`;

    const schema = {
      type: "object",
      properties: {
        scores: {
          type: "array",
          items: {
            type: "object",
            properties: {
              index: { type: "number" },
              relevance: { type: "number" },
              reliability: { type: "number" },
              specificity: { type: "number" },
              reason: { type: "string" },
            },
            required: ["index", "relevance", "reliability", "specificity"],
          },
        },
      },
      required: ["scores"],
    };

    stats.llmCalls++;
    try {
      const result = await this.llmCall(
        "You are an expert research analyst. Score research findings accurately. Return valid JSON only.",
        prompt,
        JSON.stringify(schema),
      );

      // W58: model output is external input — label the failure so a truncated

      // response is not mistaken for an orchestrator bug.

      const parsed =

        typeof result === "string"

          ? parseExternalJson(result, "research-orchestrator:scoreBatch")

          : result;
      const scoreMap = {};
      for (const s of (parsed.scores || [])) {
        scoreMap[s.index - 1] = s;
      }

      return batch.map((l, i) => ({
        ...l,
        relevanceScore: scoreMap[i]?.relevance ?? 50,
        reliabilityScore: scoreMap[i]?.reliability ?? 50,
        specificityScore: scoreMap[i]?.specificity ?? 50,
        combinedScore: Math.round(
          ((scoreMap[i]?.relevance ?? 50) +
            (scoreMap[i]?.reliability ?? 50) +
            (scoreMap[i]?.specificity ?? 50)) /
            3,
        ),
        scoreReason: scoreMap[i]?.reason || "",
      }));
    } catch (_) {
      // Fallback: neutral scores
      return batch.map((l) => ({
        ...l,
        relevanceScore: 50,
        reliabilityScore: 50,
        specificityScore: 50,
        combinedScore: 50,
        scoreReason: "Scoring unavailable",
      }));
    }
  }

  // ── Phase 4: Gap Detection + Re-Search ─────────────────────

  async _detectGaps(query, learnings, subQuestions, stats) {
    const allLearnings = learnings
      .filter((l) => l.combinedScore >= 40) // Only consider reasonably relevant findings
      .map((l) => `- ${l.text} [score: ${l.combinedScore}]`)
      .join("\n");

    const subQText = subQuestions.map((sq) => `- ${sq.question} (priority: ${sq.priority})`).join("\n");

    const prompt = `You are a senior research reviewer. Analyze the research conducted so far and identify critical knowledge gaps.

Original Research Question: "${query}"

Sub-questions investigated:
${subQText}

Key findings so far:
${allLearnings}

Identify knowledge gaps — information that is MISSING, INSUFFICIENT, or CONTRADICTORY that a comprehensive answer needs. For each gap:
1. Describe what information is missing
2. Explain why it matters for answering the research question
3. Suggest a specific search query that would fill this gap
4. Rate severity: critical (answer is incomplete without it) | moderate | minor

Return only gaps rated "critical" or "moderate". If the research is comprehensive, return an empty array.

Return JSON only.`;

    const schema = {
      type: "object",
      properties: {
        gaps: {
          type: "array",
          items: {
            type: "object",
            properties: {
              description: { type: "string" },
              whyItMatters: { type: "string" },
              searchQuery: { type: "string" },
              severity: { type: "string", enum: ["critical", "moderate", "minor"] },
            },
            required: ["description", "searchQuery", "severity"],
          },
        },
      },
      required: ["gaps"],
    };

    stats.llmCalls++;
    try {
      const result = await this.llmCall(
        "You are a senior research reviewer. Identify knowledge gaps with precision. Return valid JSON only.",
        prompt,
        JSON.stringify(schema),
      );

      // W58: model output is external input — label the failure so a truncated

      // response is not mistaken for an orchestrator bug.

      const parsed =

        typeof result === "string"

          ? parseExternalJson(result, "research-orchestrator:detectGaps")

          : result;
      return (parsed.gaps || []).filter((g) => g.severity === "critical" || g.severity === "moderate");
    } catch (_) {
      return [];
    }
  }

  async _reSearchGaps(gaps, config, stats) {
    // Run targeted research for each gap — max 3 gaps to keep it bounded
    const gapsToSearch = gaps.slice(0, 3);
    const allLearnings = [];
    const allSources = [];

    for (const gap of gapsToSearch) {
      this._emit("gap_research", { query: gap.searchQuery });

      const engine = new ResearchEngine({
        llmCall: this.llmCall,
        webSearch: this.webSearch,
        webFetch: this.webFetch,
        concurrency: 2,
      });

      try {
        const result = await engine.research(gap.searchQuery, {
          breadth: 2,
          depth: 1,
          mode: "answer",
          timeoutMs: 60_000,
        });

        allLearnings.push(
          ...(result.learnings || []).map((text) => ({
            text: typeof text === "string" ? text : String(text),
            url: null,
            combinedScore: 50,
            fromGapResearch: true,
            gapDescription: gap.description,
          })),
        );
        allSources.push(...(result.sources || []));
      } catch (_) {
        // 唔讀 caught error 任何欄位（同上）。跳過失敗嘅 gap 研究係刻意設計，
        // 但必須留痕：靜靜少一批 learnings 會令 report 覆蓋率跌而無人知。
        _researchOrchFailures.gapReSearch += 1;
        if (stats) stats.gapReSearchFailures = (_researchOrchFailures.gapReSearch);
        if (_researchOrchFailures.gapReSearch === 1) {
          const gapLabel =
            gap && typeof gap.description === "string" ? gap.description.slice(0, 120) : "(未提供描述)";
          console.warn(
            `[research-orchestrator] gap 補研究失敗（${gapLabel}）— 已跳過，該 gap 嘅 learnings 會缺失。` +
              "同類失敗本 process 只 warn 一次，之後僅計數（stats.gapReSearchFailures）。",
          );
        }
      }
    }

    return { learnings: allLearnings, sources: allSources };
  }

  // ── Phase 5: Cross-Validation ──────────────────────────────

  async _crossValidate(query, learnings, stats) {
    // Only validate learnings with meaningful content
    const toValidate = learnings.filter((l) => l.text && l.text.length > 20).slice(0, 40);

    if (toValidate.length < 3) {
      return { contradictions: [], confidenceLevel: "low" };
    }

    const learningsText = toValidate
      .map((l, i) => `[${i + 1}] ${l.text} (score: ${l.combinedScore || "N/A"})`)
      .join("\n");

    const prompt = `You are a fact-checker and research validator. Analyze the following research findings for contradictions, consistency, and overall confidence.

Research Question: "${query}"

Findings:
${learningsText}

Tasks:
1. Identify any CONTRADICTIONS between findings (statements that directly conflict)
2. Assess MULTI-SOURCE AGREEMENT — are key claims supported by multiple independent findings?
3. Assign overall CONFIDENCE LEVEL:
   - "high": Multiple independent sources agree, no contradictions, strong reliability scores
   - "medium": Good coverage but some gaps or moderate reliability
   - "low": Significant contradictions, single-source claims, or insufficient coverage

Return JSON only.`;

    const schema = {
      type: "object",
      properties: {
        contradictions: {
          type: "array",
          items: {
            type: "object",
            properties: {
              finding1: { type: "string" },
              finding2: { type: "string" },
              description: { type: "string" },
            },
          },
        },
        multiSourceAgreement: { type: "string" },
        confidenceLevel: { type: "string", enum: ["high", "medium", "low"] },
        confidenceReason: { type: "string" },
      },
      required: ["contradictions", "confidenceLevel"],
    };

    stats.llmCalls++;
    try {
      const result = await this.llmCall(
        "You are a meticulous fact-checker. Return valid JSON only.",
        prompt,
        JSON.stringify(schema),
      );

      // W58: model output is external input — label the failure so a truncated

      // response is not mistaken for an orchestrator bug.

      const parsed =

        typeof result === "string"

          ? parseExternalJson(result, "research-orchestrator:crossValidate")

          : result;
      return {
        contradictions: parsed.contradictions || [],
        confidenceLevel: parsed.confidenceLevel || "medium",
        confidenceReason: parsed.confidenceReason || "",
        multiSourceAgreement: parsed.multiSourceAgreement || "",
      };
    } catch (_) {
      return { contradictions: [], confidenceLevel: "medium" };
    }
  }

  // ── Phase 6: Synthesis ─────────────────────────────────────

  async _synthesizeReport(query, learnings, sources, gaps, validation, stats) {
    // Group learnings by score tier
    const topTier = learnings.filter((l) => (l.combinedScore || 0) >= 70);
    const midTier = learnings.filter((l) => {
      const s = l.combinedScore || 0;
      return s >= 40 && s < 70;
    });
    const lowTier = learnings.filter((l) => (l.combinedScore || 0) < 40);

    const formatLearnings = (arr, label) => {
      if (arr.length === 0) return "";
      return `\n### ${label}\n${arr.map((l) => `- ${l.text}${l.scoreReason ? ` _(${l.scoreReason})_` : ""}`).join("\n")}\n`;
    };

    const contradictionsText =
      validation.contradictions && validation.contradictions.length > 0
        ? `\n### ⚠️ Contradictions Detected\n${validation.contradictions.map((c) => `- **Conflict:** ${c.description}`).join("\n")}\n`
        : "";

    const gapsText =
      gaps.length > 0
        ? gaps
            .filter((g) => !g.filled)
            .map((g) => `- ${g.description}`)
            .slice(0, 5)
            .join("\n")
        : "";

    const gapsSection =
      gapsText.length > 0
        ? `\n### 📋 Remaining Knowledge Gaps\n${gapsText}\n`
        : "";

    const confidenceEmoji = {
      high: "🟢",
      medium: "🟡",
      low: "🔴",
    };

    const prompt = `You are an expert research synthesist. Write a comprehensive, well-structured research report based on the following validated findings.

Research Question: "${query}"

Confidence Level: ${validation.confidenceLevel} ${confidenceEmoji[validation.confidenceLevel] || ""}
${validation.confidenceReason ? `Confidence Reason: ${validation.confidenceReason}` : ""}

${formatLearnings(topTier, "Key Findings (High Confidence)")}
${formatLearnings(midTier, "Supporting Evidence (Medium Confidence)")}
${formatLearnings(lowTier, "Supplementary Information (Lower Confidence)")}
${contradictionsText}
${gapsSection}

Sources: ${sources.length} unique URLs consulted

Instructions:
- Write a clear, authoritative report that directly answers the research question
- Lead with the most important findings (inverted pyramid)
- Use specific data, numbers, dates from the findings — avoid vague generalizations
- Clearly distinguish between high-confidence and lower-confidence claims
- If contradictions exist, present both sides objectively
- Note any remaining gaps that future research should address
- Include a brief methodology note at the end
- Use markdown formatting with headers, bullet points, and bold for key data`;

    stats.llmCalls++;
    try {
      const report = await this.llmCall(
        "You are an expert research synthesist. Write comprehensive, authoritative reports.",
        prompt,
      );
      return typeof report === "string" ? report : JSON.stringify(report);
    } catch (_) {
      // Fallback: structured raw output
      return [
        `# Research Report: ${query}`,
        "",
        `**Confidence:** ${validation.confidenceLevel}`,
        "",
        formatLearnings(topTier, "Key Findings"),
        formatLearnings(midTier, "Supporting Evidence"),
        contradictionsText,
        gapsSection,
        `\n*Sources: ${sources.length} URLs consulted | Methodology: Multi-agent research (${stats.tier} tier)*`,
      ].join("\n");
    }
  }
}

module.exports = { ResearchOrchestrator };
