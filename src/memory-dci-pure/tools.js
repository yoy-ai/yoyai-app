/**
 * DCI Tools v6 - Unified Memory Search + Atomic Facts
 *
 * CHANGES FROM v5:
 * - FactIndex integration: matching facts surfaced in ALL search results
 * - memory_search: Shows matching FACTS first, then conversation snippets
 * - memory_list: Shows fact count per session
 * - memory_read: Shows session facts at top
 * - _formatUnifiedResults: Includes fact section
 * - _keywordContext: 800+800 keyword-centered windows (unchanged from v5)
 * - _stripMetadata: Removes [Date:], [MEMORY TEST], session IDs (unchanged)
 */

const { Logger } = require("./logger");
const { buildToolDefinitions } = require("./tool-definitions.js"); // [u651 seam] window carve — Mac-first keeps call, bring the require
const { extractWords, keepWords } = require("../runtime/sdk/multilingual-tokenizer.js");
const { entryPreview, keywordContext, truncate, groupByTimePeriod } = require("./tools-helpers");
const { anchorRelativeDates } = require("./rel-date-anchor"); // [FIX-A wiring 2026-11-07] session-date anchoring
const { filterByQueryTime } = require("./temporal-validity.js"); // [BITEMPORAL 2026-11-08] query-time validity windows (kill switch DCI_BITEMPORAL)
const { FACT_CANDIDATE_DEPTH } = require("./fact-extractor.js"); // [T2-R 2026-11-15] fact candidate depth — own owner, decoupled from conv render budget
// Single owner for the fact identity key subject|predicate|object
// (AE dedupe + probe anchored-facts filter previously duplicated it inline).
const FACT_KEY = (f) => `${f.subject}|${f.predicate}|${f.object}`;

class DCITools {
  constructor(store, semantic, summarizer) {
    this._store = store;
    this._semantic = semantic || null;
    this._summarizer = summarizer || null;
    this._factIndex = null;
    this._log = new Logger("DCI:Pure");
    this._callCount = 0;
    // [T2-AF 2026-11-15] near-duplicate fan-out backoff state: the significant-
    // word set of the last query that FIRED the fan-out, plus when. Live pairs
    // ~4s apart always added 0 facts the second time (same question re-asked,
    // retry/refresh shape) and the fan-out is the expensive half of a firing
    // search. Keyed by the keepWords SET (order-insensitive) so a re-asked
    // question matches while a genuinely different phrasing does not — the
    // conservative side: recall never changes, only the redundant second bill.
    this._aeLastFire = { key: "", at: 0 };
    this._fileManager = null;
    this._entryPreview = entryPreview;
    this._keywordContext = keywordContext;
    this._truncate = truncate;
    this._groupByTimePeriod = groupByTimePeriod;
  }

  // Single owner for every optional-subsystem failure in this file. All six
  // sites used to carry a comment-only catch (zero statements), so an ABSENT
  // layer and a BROKEN layer looked identical: no evidence either way. Detail
  // is bounded to 200 chars; Logger._emit never throws, so no latch is needed.
  async _swallow(site, fn) {
    try {
      return await fn();
    } catch (err) {
      const detail = err && err.message ? err.message : String(err);
      this._log.warn("[DCI:Pure] swallowed " + site + ": " + String(detail).slice(0, 200));
      return undefined;
    }
  }

  // [T2-A 2026-11-15] Single owner for the cat-5 abstention contract. Measured
  // on the frozen LoCoMo corpus (evals/t2a-cat5-contract-probe.js): ALL 47
  // adversarial questions returned 15 weak snippets + 0 verified facts + ZERO
  // refusal instruction — the model was free to fabricate from topically
  // adjacent snippets. Facts are what an answer is built from (same signal the
  // AE gate trusts), so an empty fact base is exactly when the answer path
  // must be told to refuse EXPLICITLY instead of guessing. The contract is
  // CONDITIONAL ("no fact AND no quoted trace directly answers") so evidence
  // surfaced as snippets still legitimately answers — this is the balance the
  // Nov-4 over-refusal lesson demands (Cat1 must not be refused when the
  // trace IS there). One owner: thin-branch, empty-branch and the direct
  // search() API all inherit the same text.
  _abstentionContract(query) {
    return (
      '\n\n⚠️ ABSTENTION CONTRACT: the search above returned NO verified facts for "' +
      String(query).slice(0, 120) +
      '". Snippets alone are not proof. If after your searches no fact and no quoted trace ' +
      'directly answers the question, refuse explicitly: "I don\'t have any record of that." ' +
      "Do NOT guess, do NOT assemble an answer from unrelated snippets, and do NOT restate " +
      "the question as if it were an answer."
    );
  }

  setSemantic(semantic) {
    this._semantic = semantic;
  }

  setSummarizer(summarizer) {
    this._summarizer = summarizer;
  }

  setFactIndex(factIndex) {
    this._factIndex = factIndex;
  }

  setFileManager(fm) {
    this._fileManager = fm || null;
  }

  resetCallCount() {
    this._callCount = 0;
  }

  /**
   * [FIX-A wiring 2026-11-07] Anchor relative date phrases ("next month",
   * "last Friday") to the SESSION date instead of wall clock.
   *
   * Throw-safe passthrough contract — this helper sits on every memory-recall
   * emit path, so it must NEVER break a search:
   *   - non-string input (null/undefined/objects) coerces to ""
   *   - unparseable / missing session date returns the text unchanged
   *   - any internal error returns the text unchanged
   */
  _anchorRelDates(text, sessionDate) {
    if (typeof text !== "string") return "";
    try {
      const out = anchorRelativeDates(text, sessionDate);
      return typeof out === "string" ? out : text;
    } catch (e) {
      return text;
    }
  }

  // ===================================================================
  // DIRECT API METHODS - called by DCIPureMemory (index.js)
  // ===================================================================

  async search(query, limit = 15) {
    try {
      const result = await this.executeTool("memory_search", {
        query,
        max_results: Math.min(limit, 30),
      });
      return typeof result === "string" ? result : JSON.stringify(result);
    } catch (e) {
      this._log.warn("search() error (non-fatal): " + e.message);
      return "";
    }
  }

  getDCIFileMap(userProfile = {}) {
    try {
      const { buildRichFileMap } = require("../runtime/sdk/dci-index");
      return buildRichFileMap(userProfile);
    } catch (e) {
      this._log.warn("getDCIFileMap() error (non-fatal): " + e.message);
      return null;
    }
  }

  getToolDefinitions() {
    return buildToolDefinitions();
  }

  hasToolCalls(assistantMessage) {
    return !!(assistantMessage?.tool_calls && assistantMessage.tool_calls.length > 0);
  }

  // executeTool is a DISPATCHER and nothing else: routing plus the single error
  // boundary. Every tool body lives in its own single-owner handler below.
  // [row 5.0 cc63 2026-11-18] Was CC=63 with four cases inline, 356 of the 540
  // body lines belonging to memory_search alone, so touching any one tool
  // re-risked all four. Bodies are moved VERBATIM; only the frame changed.
  async executeTool(toolName, args) {
    this._callCount++;
    this._log.debug("Tool call #" + this._callCount + ": " + toolName + "(" + JSON.stringify(args) + ")");
    try {
      switch (toolName) {
        case "memory_search":
          return await this._toolMemorySearch(args);
        case "memory_read":
          return await this._toolMemoryRead(args);
        case "memory_list":
          return await this._toolMemoryList(args);
        case "memory_time":
          return await this._toolMemoryTime(args);
        default: {
          this._log.warn("Unknown tool: " + toolName);
          return "Unknown tool: " + toolName;
        }
      }
    } catch (err) {
      this._log.error("Tool execution error: " + err.message);
      return "Search error: " + err.message + ". Try different keywords.";
    }
  }

  // memory_search - retrieval + format ladder for one query.
  async _toolMemorySearch(args) {
    const maxResults = Math.min(args.max_results || 15, 30);
    // [T2-BB 2026-11-15] DEEP FUSION — measured, not speculative.
    // n=120 paired cat-1 run: answer accuracy 20% -> 36% (McNemar p=0.0005) when the
    // lexical lane stays shallow and the semantic lane carries the depth. The cost is
    // deliberately bounded on the expensive side only: full-depth lexical ranking is the
    // p95 tail (1238ms) while query embedding is 14ms, so depth belongs to the vector
    // lane. DEFAULT 0 = OFF: nothing changes until this is set, so enabling it is a
    // config decision with a measurement behind it, not a silent behaviour change.
    const FUSION_DEPTH = Math.max(0, Math.min(Number(process.env.YOY_FUSION_DEPTH || 0) || 0, 150));
    const deepCap = FUSION_DEPTH > maxResults ? FUSION_DEPTH : maxResults;
    const searchOpts = { maxResults };
    if (args.date_range) searchOpts.dateRange = args.date_range;

    // [P3-127 2026-10-31] Per-CALL timing object, never instance state. This used to
    // live on `this` and be nulled at the end of each search, so two overlapping
    // memory_search calls (scheduled task + live turn) raced: the finished one set
    // `this._stepTimings = null` while the other was mid-await, and the next
    // `.tN = Date.now()` threw "Cannot set properties of null". executeTool's catch
    // turned that into "Search error: ... Try different keywords", i.e. a 50s search
    // was thrown away and the agent re-searched blindly. Live evidence 2026-10-31:
    // 223 throws across 4 agents (Eric 203, HugoDay 9, GraceRoy 8, Fay 3).
    const stepT = { t0: Date.now() };

    // [T2-E 2026-11-15] The three retrieval lanes are INDEPENDENT (rg
    // child process, embedder query, fact ranker) but ran strictly
    // sequentially, so the user paid the SUM — live [MEM:SLOW] evidence:
    // grep 1026-1871ms + semantic 1188-1330ms + facts 1152-1213ms on a
    // single query. All three now dispatch together; each lane records
    // its own completion on the same per-call stepT (t1/t2/t3 measured
    // from t0 = true per-lane latency under concurrency, the signal
    // P3-54/P3-127 pin). The fact ladder below is a VERBATIM body inside
    // its lane — zero logic change, only the await point moved.
    const keywordLane = (async () => {
      const keywordResults = await this._store.grep(args.query, searchOpts);
      stepT.t1 = Date.now();
      return keywordResults;
    })();
    const semanticLane = (async () => {
      let semanticResults = [];
      if (this._semantic && typeof this._semantic.search === "function") {
        try {
          semanticResults = await this._semantic.search(args.query, { topK: deepCap });
        } catch (e) {
          this._log.warn("Semantic search error (non-fatal): " + e.message);
        }
      }
      stepT.t2 = Date.now();
      return semanticResults;
    })();
    const factsLane = (async () => {
      // STEP 3 (verbatim): Fact search - structured atomic facts.
      // Thin shell: search -> subject-recall net (single owner:
      // _factsSubjectNet) -> bitemporal filter -> format. Every catch
      // keeps its original wording so log contracts stay pinned.
      let factSection = "";
      let matchingFacts = [];
      if (this._factIndex) {
        try {
          // [T2-R 2026-11-15] Candidate depth decoupled from the
          // conversation render budget: maxResults caps what the user
          // sees per lane, FACT_CANDIDATE_DEPTH caps how deep the
          // ranker may look for evidence. Sharing maxResults here made
          // the real depth 15 (cat4 verified reach 11/20 on the frozen
          // sample); depth 50 lifts it to 15/20 for +111ms p95 with
          // cat1/cat3 accuracy unchanged (5.0%/0.0% at every depth).
          matchingFacts = this._factIndex.search(args.query, FACT_CANDIDATE_DEPTH);
          matchingFacts = await this._factsSubjectNet(matchingFacts, args.query);
          // [BITEMPORAL 2026-11-08] When the QUERY names a past point
          // in time ("where did I live in March 2026?"), facts whose
          // validity window does not cover that point are demoted to
          // the tail — mirrors _applySupersession (order-only change,
          // no deletion). Inert unless DCI_BITEMPORAL=1 (kill switch).
          try {
            matchingFacts = filterByQueryTime(matchingFacts, args.query);
          } catch (e) {
            this._log.warn("temporal filter (non-fatal): " + e.message);
          }
          if (matchingFacts.length > 0) {
            factSection = "📌 RELEVANT FACTS:\n" + this._factIndex.formatFacts(matchingFacts) + "\n\n";
          }
        } catch (e) {
          this._log.warn("Fact search error (non-fatal): " + e.message);
        }
      }
      return { factSection, matchingFacts };
    })();

    // Join point: all three lanes settle, then merge/format consume the
    // results exactly as the sequential code did. No NEW rejection path:
    // grep rejects -> executeTool catch (same as before), semantic and
    // facts lanes degrade to their old fallbacks INSIDE their lanes.
    const [keywordResults, semanticResults, factOut] = await Promise.all([keywordLane, semanticLane, factsLane]);
    // let, not const: the AE fan-out below re-filters matchingFacts and
    // rebuilds factSection (same reassignment shape the old locals had).
    let { factSection, matchingFacts } = factOut;
    stepT.t3 = Date.now();

    // STEP 4: Merge and deduplicate keyword + semantic results
    // Deep fusion (flag-gated) fuses by RANK with reciprocal-rank fusion, which is what
    // the measurement used; the default path keeps the existing merge untouched.
    const merged =
      FUSION_DEPTH > 0
        ? this._rrfFuse([keywordResults, semanticResults], deepCap)
        : this._mergeResults(keywordResults, semanticResults, maxResults);

    // [T2-V 2026-11-15] ae0: the AE fan-out below costs ONE LLM completion
    // + up to 3 probe pipelines, and all of it lands inside format =
    // t4-t3 — live readings blamed "format=1543ms/5092ms" when real
    // formatting is 38-56ms. ae=/format= split makes the cost
    // attributable. Stamps are unconditional (fan-out skipped => ae=0ms).
    stepT.ae0 = Date.now();

    ({ factSection, matchingFacts } = await this._maybeExpandQuery(
      args,
      searchOpts,
      maxResults,
      merged,
      factSection,
      matchingFacts,
    ));

    // [T2-V 2026-11-15] ae1: fan-out done (or skipped). format = t4-t3 now
    // decomposes as ae = ae1-ae0 (gate+expansion) + true formatting
    // t4-ae1. The [MEM:SLOW] line below reports BOTH so a 5s "format" is
    // finally legible as e.g. ae=4980ms format=112ms.
    stepT.ae1 = Date.now();

    if (merged.length === 0 && matchingFacts.length === 0) {
      return (
        'No conversations or facts found matching "' +
        args.query +
        '". ' +
        "Try DIFFERENT keywords - use specific terms from the question. " +
        "Use memory_list to browse all available sessions and their topics." +
        this._abstentionContract(args.query)
      );
    }

    // STEP 5: Format - facts first, then conversation snippets
    const convSection = await this._formatSection(merged, args.query, keywordResults, semanticResults);

    stepT.t4 = Date.now();
    // STEP 6 (P2): Knowledge Base previews
    const kbSection = await this._kbPreviewSection(args);

    // [P0 2026-10-28] Per-step timing, only when a step actually hurt. Boss's
    // "no response" was 40-60s turns on a one-word reply; without this we could
    // only see the tool's total, not which of grep/semantic/facts/kb ate it.
    this._reportSearchTimings(stepT);
    this._log.info(
      '[PROMPT-ECHO] memory_search "' +
        args.query +
        '" -> ' +
        merged.length +
        " conversations, " +
        matchingFacts.length +
        " facts" +
        (kbSection ? ", KB hits" : ""),
    );
    // [T2-A] Thin branch — snippets but ZERO verified facts. This is the
    // measured cat-5 failure path (47/47 adversarial questions landed
    // here with zero refusal instruction). Same single owner as the
    // empty branch.
    return factSection + convSection + kbSection + this._abstentionTail(matchingFacts, args.query);
  }

  // KB previews - single owner of the optional file-manager lookup. Returns
  // "" when the layer is absent, throws, or finds nothing relevant.

  async _maybeExpandQuery(args, searchOpts, maxResults, merged, factSection, matchingFacts) {
    // [AE fan-out gate — calibrated 2026-11-07 on a live 647-session
    // corpus] fire only when the FACT base is thin (< AE_FACT_FLOOR,
    // ~2/10 realistic queries): store.grep always returns ~15 snippets,
    // so the fact base is the honest thinness signal. Kill-switch:
    // DCI_DISABLE_QUERY_EXPANSION=1; floor: DCI_AE_FACT_FLOOR.
    const AE_FACT_FLOOR = Number(process.env.DCI_AE_FACT_FLOOR || 3);
    const aeKey = [...keepWords(extractWords(args.query))].sort().join("|");
    if (process.env.DCI_AE_DEBUG) {
      this._log.info(`[AE gate] facts=${matchingFacts.length} convs=${merged.length} floor=${AE_FACT_FLOOR}`);
    }
    // [T2-AF 2026-11-15] F1: near-duplicate fan-out backoff. Live pairs
    // ~4s apart (thin query fires, near-duplicate follows) ALWAYS added 0
    // facts on the second fire — the vocabulary-mismatch hypothesis was
    // already disproven for that corpus state by the first fire, so the
    // second fan-out only re-bills ~2.1-2.6s. Key = keepWords set of the
    // query (order-insensitive), window = DCI_AE_BACKOFF_MS (default
    // 5min). Suppressed fires log `backoff=dup` so the count stays
    // observable in [MEM:SLOW] traffic. Kill-switch:
    // DCI_AE_BACKOFF_MS=0 disables (never suppress).
    const AE_BACKOFF_MS = Number(process.env.DCI_AE_BACKOFF_MS ?? 300000);
    const lastFire = this._aeLastFire;
    const suppressedByBackoff = AE_BACKOFF_MS > 0 && lastFire.key === aeKey && Date.now() - lastFire.at < AE_BACKOFF_MS;
    if (suppressedByBackoff && process.env.DCI_AE_DEBUG) {
      this._log.info(
        `[AE gate] backoff=dup (${Math.round((Date.now() - lastFire.at) / 1000)}s < ${Math.round(AE_BACKOFF_MS / 1000)}s window)`,
      );
    }
    if (matchingFacts.length < AE_FACT_FLOOR && !suppressedByBackoff) {
      // [AE fan-out] LoCoMo v12 canary AE (+1 proven, 138/152): when the
      // fact base is thin the vocabulary likely mismatched (abstract
      // question phrasing vs diary-style entity nouns). One cheap LLM
      // call expands the question into 3 concrete keyword probes; each
      // probe re-runs the full pipeline.
      if (
        this._summarizer &&
        typeof this._summarizer.expandQuery === "function" &&
        !process.env.DCI_DISABLE_QUERY_EXPANSION
      ) {
        const factsBefore = matchingFacts.length;
        try {
          const probes = await this._summarizer.expandQuery(args.query);
          // [AE anchor gate 2026-11-15 T2-C] a probe result may be injected
          // only when its text contains a FULL token (keepWords: >=3 latin /
          // >=2 CJK) of probe∪query. Substring scoring let junk probe
          // "no match omega" inject 15 Bruno facts (no ⊂ Bru-no) + 15
          // snippets into a gibberish query's answer. Semantic leg is
          // similarity-ranked, not lexical — out of scope by design.
          const { queryAnchors, probeTexts, probeSemBatch } = await this._prepareProbes(args, probes, maxResults);
          // [T2-AF 2026-11-15] F2: the 3 probe pipelines are independent
          // (each reads grep/facts/semantic for its OWN probe text; no
          // lane consumes another's output), so they run CONCURRENTLY and
          // are collected by index — pushes keep the exact sequential
          // order, store.grep stays the single rg owner (no merged-scan
          // reimplementation of its per-probe IDF scoring).
          const probeResults = await Promise.all(
            probeTexts.map((p, pi) => this._probeOnce(p, pi, { queryAnchors, probeSemBatch, searchOpts, maxResults })),
          );
          for (const { p, probeFacts, anchoredFacts, probeMerged, err } of probeResults) {
            if (err) {
              this._log.warn(`[AE fan-out] probe "${p}" error (non-fatal): ${err.message}`);
              continue;
            }
            if (anchoredFacts.length > 0) {
              matchingFacts.push(...anchoredFacts);
            }
            if (probeMerged.length > 0) merged.push(...probeMerged);
            this._log.info(
              `[AE fan-out] probe "${p}": ${anchoredFacts.length}/${probeFacts.length} anchored facts, ${probeMerged.length} convs`,
            );
          }
          const factsAfter = matchingFacts.length;
          // [T2-AF] F1: a fire arms the backoff key — the next near-dup
          // query inside the window skips the whole fan-out.
          this._aeLastFire = { key: aeKey, at: Date.now() };
          this._log.info(
            `[AE fan-out] FIRED (facts ${factsBefore} < ${AE_FACT_FLOOR}) → ${factsAfter - factsBefore} new facts, ${merged.length} convs total`,
          );
        } catch (e) {
          this._log.warn(`[AE fan-out] expandQuery error (non-fatal): ${e.message}`);
        }
        // Dedupe facts by subject+predicate before formatting
        const seenFp = new Set();
        matchingFacts = matchingFacts.filter((f) => {
          const fp = FACT_KEY(f);
          if (seenFp.has(fp)) return false;
          seenFp.add(fp);
          return true;
        });
        factSection = this._renderFactSection(matchingFacts);
      }
    }
    return { factSection, matchingFacts };
  }

  // KB previews + slow-log + PROMPT-ECHO - verbatim move (P0/T2-V); stepT shared per-call.

  async _prepareProbes(args, probes, maxResults) {
    const queryAnchors = new Set(keepWords(extractWords(args.query)));
    // [T2-AR 2026-11-15] Batch the probe semantic lane: the fan-out's
    // 3 per-probe semantic.search() calls each paid one embed() IPC,
    // and those IPCs queue SERIALLY on the ONNX child (_ipcQueue —
    // intentional memory-safety contract), making the slow lane
    // exactly 3.00x the fast lane in live traffic (bimodal, empty
    // middle; T2-AD measured contention at only 1.55x, so this is an
    // integer embed-count difference, not load). ONE searchMany() =
    // ONE embedBatch IPC + concurrent LanceDB scans per probe.
    // null (cold child / no embedQueries / circuit open) → each
    // probe falls back to its own search() below, unchanged.
    const probeTexts = probes.slice(0, 3);
    const probeSemBatch =
      this._semantic && typeof this._semantic.searchMany === "function"
        ? await this._swallow("optional semantic layer batch probe — grep+facts answer without it", () =>
            this._semantic.searchMany(probeTexts, { topK: maxResults }),
          )
        : null;
    return { queryAnchors, probeTexts, probeSemBatch };
  }

  // [T2-AR/T2-AF] one AE probe pipeline - verbatim move of the map() lambda body.

  // [T2-AR/T2-AF] one AE probe pipeline - verbatim move of the map() lambda body.
  // [RESTORED 2026-11-18 beat0400] #3643 replaced the inline map() lambda with a
  // this._probeOnce() call, but the method body never landed: only the call site
  // and this comment survived. Every AE fire therefore threw
  // "this._probeOnce is not a function" into the non-fatal catch, so anchored
  // facts were NEVER injected and t2c-ae-anchor-gate tests 2/3/5 went red on main
  // (green before 450dc6a33). Body below is the pre-#3643 lambda verbatim.
  async _probeOnce(p, pi, { queryAnchors, probeSemBatch, searchOpts, maxResults }) {
    try {
      const anchors = new Set([...keepWords(extractWords(p)), ...queryAnchors]);
      const anchored = (t) => extractWords(String(t)).some((w) => anchors.has(w));
      const probeFacts = this._factIndex ? this._factIndex.search(p, maxResults) : [];
      const anchoredFacts = probeFacts.filter((f) => anchored(`${f.subject} ${f.predicate} ${f.object} ${f.category}`));
      const probeKw = (await this._store.grep(p, searchOpts)).filter((r) =>
        anchored(`${r.user || ""} ${r.assistant || ""}`),
      );
      // [T2-AR] Batched vector from searchMany when available (one embedBatch
      // IPC for all probes); per-probe search() is the unchanged fallback.
      let probeSem = [];
      const batched = Array.isArray(probeSemBatch) ? probeSemBatch[pi] : null;
      if (Array.isArray(batched)) {
        probeSem = batched;
      } else if (this._semantic && typeof this._semantic.search === "function") {
        probeSem =
          (await this._swallow("optional semantic layer probe — grep+facts answer without it", () =>
            this._semantic.search(p, { topK: maxResults }),
          )) || [];
      }
      // [T2-C2 2026-12-01] The semantic leg gets the SAME anchor gate as
      // probeKw. Pre-fix this lane was "out of scope by design" — but
      // similarity top-K NEVER returns zero on a non-empty table, so a
      // gibberish probe's nearest neighbours (whatever rows exist) all
      // landed verbatim in the answer: measured RED t2c2 test 1, 15/15
      // junk sessions injected into a query whose honest answer is "No
      // conversations or facts found". One gate, one filter — probe facts,
      // probe grep and probe semantic now share the exact same contract.
      // Scope guard: the MAIN query's semantic lane (semanticLane in
      // _toolMemorySearch) stays UNGATED — that is the T2-BB deep-fusion
      // accuracy path (20%→36%, McNemar p=0.0005) and is rank-based by
      // design. Only the AE fan-out's probe results are gated, mirroring
      // how T2-C gated probeFacts/probeKw without touching the main lanes.
      const anchoredSem = probeSem.filter((r) => anchored(String(r.preview || r.user || "")));
      const probeMerged = this._mergeResults(probeKw, anchoredSem, maxResults);
      return { p, probeFacts, anchoredFacts, probeMerged, err: null };
    } catch (e) {
      return { p, probeFacts: [], anchoredFacts: [], probeMerged: [], err: e };
    }
  }

  _renderFactSection(facts) {
    return facts.length > 0 ? "📌 RELEVANT FACTS:\n" + this._factIndex.formatFacts(facts) + "\n\n" : "";
  }

  // ===================================================================
  // UNIFIED RESULT MERGING
  // ===================================================================
  /**
   * Reciprocal-rank fusion of several ranked result lists, deduped by session id.
   *
   * WHY rank-based: the two lanes produce scores on incomparable scales (lexical overlap vs
   * cosine distance), so averaging scores is meaningless. RRF only uses POSITION, which is
   * exactly what the cat-1 measurement used (n=120 paired, +16pp accuracy, p=0.0005).
   * The first list wins ties, so passing the keyword lane first preserves precedence when
   * both lanes rank an item identically.
   */

  async _kbPreviewSection(args) {
    let kbSection = "";
    if (this._fileManager && typeof this._fileManager.queryKnowledge === "function") {
      try {
        const kbResult = await this._fileManager.queryKnowledge(args.query, { limit: 3 });
        if (kbResult?.brief && !kbResult.brief.startsWith("No relevant")) {
          kbSection = "\n\nKNOWLEDGE BASE PREVIEWS:\n" + kbResult.brief + "\n";
        }
      } catch (e) {
        this._log.warn("KB preview error (non-fatal): " + e.message);
      }
    }
    return kbSection;
  }

  // [P0 2026-10-28] Per-step timing report - single owner of the one [MEM:SLOW]
  // emit. Moved verbatim out of the search ladder: it only READS stepT.
  _reportSearchTimings(stepT) {
    stepT.t5 = Date.now();
    {
      const _t = stepT;
      if (_t) {
        // [T2-E 2026-11-15] Lanes run concurrently, so t1/t2/t3 are
        // completion stamps measured from t0, NOT a chain — t2-t1 could
        // be negative (semantic finished before grep) and silently
        // dropped from this report. [T2-P 2026-11-15] Labels now say
        // what the numbers ARE: lanes print as *_at (completion
        // offsets from t0, NOT durations — "grep=1112ms facts=1112ms"
        // read as "each stage took 1112ms" when the whole call took
        // 1112ms once); format/kb stay true durations (t3->t4->t5
        // chain). One total= carries the number comparable to the
        // pre-T2-E sequential baseline, and the 1000ms slow-threshold
        // gates THAT total only — a sub-second lane inside a slow
        // search is exactly the detail this report exists to reveal,
        // so it is never dropped for being fast.
        const parts = [];
        const at = (k, v) => {
          if (Number.isFinite(v)) parts.push(k + "_at=" + Math.round(v) + "ms");
        };
        const dur = (k, v) => {
          if (Number.isFinite(v)) parts.push(k + "=" + Math.round(v) + "ms");
        };
        at("grep", _t.t1 - _t.t0);
        at("semantic", _t.t2 - _t.t0);
        at("facts", _t.t3 - _t.t0);
        // [T2-V] ae = the AE gate + fan-out slice INSIDE format: without
        // this split a 5s fan-out reads as "format=5092ms" and the real
        // formatter (38-56ms) takes the blame. Printed FIRST so the
        // decomposition is total: ae + (format - ae) = format.
        if (Number.isFinite(_t.ae1) && Number.isFinite(_t.ae0)) {
          dur("ae", _t.ae1 - _t.ae0);
        }
        dur("format", _t.t4 - _t.t3);
        dur("kb", _t.t5 - _t.t4);
        const total = _t.t5 - _t.t0;
        if (total >= 1000) {
          parts.push("total=" + Math.round(total) + "ms");
          this._log.warn("[MEM:SLOW] memory_search " + parts.join(" "));
        }
      }
    }
  }

  // convSection owner: a search with zero merged rows renders no section at all.
  async _formatSection(merged, query, keywordResults, semanticResults) {
    if (merged.length === 0) return "";
    return await this._formatUnifiedResults(merged, query, keywordResults, semanticResults);
  }

  // Thin-branch owner: snippets but zero verified facts gets the REFUSAL text.
  _abstentionTail(facts, query) {
    if (facts.length === 0) return this._abstentionContract(query);
    return "";
  }

  // memory_read - one session: facts first, then entries.
  async _toolMemoryRead(args) {
    const session = await this._store.getSession(args.session_id);
    if (!session?.turns || session.turns.length === 0) {
      return 'Session "' + args.session_id + '" not found or empty. Use memory_list to see available sessions.';
    }

    // Get topic card + facts for this session
    let header = "";
    if (this._summarizer) {
      const card = await this._summarizer.getTopicCard(args.session_id);
      if (card) {
        header = "TOPIC: " + card.topic + " | ENTITIES: " + (card.entities || []).join(", ") + "\n";
      }
    }

    // Add session facts
    if (this._factIndex) {
      const facts = this._factIndex.getSessionFacts(args.session_id);
      if (facts && facts.length > 0) {
        header += "📌 FACTS IN THIS SESSION:\n" + this._factIndex.formatFacts(facts) + "\n\n";
      }
    }

    const formatted = session.turns
      .map((e) => {
        const relTime = this._store._relativeTime(e.date);
        const timeLabel = relTime ? " (" + relTime + ")" : "";
        return "[" + e.date + "]" + timeLabel + "\n  User: " + e.user + "\n  AI: " + e.assistant;
      })
      .join("\n---\n");

    this._log.info('memory_read "' + args.session_id + '" -> ' + session.turns.length + " turns");
    return header + "FULL SESSION CONTENT:\n" + formatted;
  }

  // memory_list - session index with per-session fact counts.
  async _toolMemoryList(args) {
    const sessions = await this._store.listSessions(args.limit || 200);
    if (sessions.length === 0) return "No conversations in the corpus yet.";
    const grouped = this._groupByTimePeriod(sessions);

    const formatted = await Promise.all(
      Object.entries(grouped).map(async ([period, sessList]) => {
        const items = await Promise.all(
          sessList.map(async (s) => {
            let topicLine = "";
            let factCount = "";
            if (this._summarizer) {
              const card = await this._summarizer.getTopicCard(s.session_id);
              if (card) {
                topicLine = " | TOPIC: " + card.topic;
              }
            }
            if (this._factIndex) {
              const facts = this._factIndex.getSessionFacts(s.session_id);
              if (facts && facts.length > 0) {
                factCount = " | " + facts.length + " facts";
              }
            }
            const msgCount = s.messageCount ? " \u00b7 " + s.messageCount + " msgs" : "";
            return (
              "  [" +
              s.session_id +
              "] " +
              s.date +
              " (" +
              s.relativeTime +
              ")" +
              msgCount +
              topicLine +
              factCount +
              " - " +
              this._truncate(s.preview, 80)
            );
          }),
        );
        return "=== " + period + " ===\n" + items.join("\n");
      }),
    );

    // Add global fact summary
    let factSummary = "";
    if (this._factIndex && this._factIndex.count() > 0) {
      factSummary = "\n\n📊 TOTAL: " + this._factIndex.formatSummary();
    }

    this._log.info("memory_list -> " + sessions.length + " sessions");
    return "Available conversations (" + sessions.length + " total):\n\n" + formatted.join("\n\n") + factSummary;
  }

  // memory_time - keyword / temporal browse.
  async _toolMemoryTime(args) {
    if (args.keywords) {
      const results = await this._store.grep(args.keywords, { maxResults: 20, dateRange: args.period });
      if (results.length === 0) {
        return (
          'No conversations found for "' +
          args.keywords +
          '" in period "' +
          args.period +
          '". Try different keywords or a broader time range.'
        );
      }
      const formatted = results
        .map((r, i) => {
          const timeLabel = r.relativeTime ? " (" + r.relativeTime + ")" : "";
          return (
            "[" +
            (i + 1) +
            "] Session: " +
            r.session_id +
            " | Date: " +
            r.date +
            timeLabel +
            "\n    User: " +
            this._anchorRelDates(this._keywordContext(r.user, args.keywords), r.date) +
            "\n    AI: " +
            this._anchorRelDates(this._keywordContext(r.assistant, args.keywords), r.date)
          );
        })
        .join("\n\n");
      return (
        "Found " +
        results.length +
        ' conversation(s) for "' +
        args.keywords +
        '" in ' +
        args.period +
        ":\n\n" +
        formatted
      );
    } else {
      const allSessions = await this._store.listSessions(100);
      const range = this._store._parseDateRange(args.period);
      const filtered = allSessions.filter((s) => this._store._isInRange(s.date, range.after, range.before));
      if (filtered.length === 0) {
        return (
          'No conversations found in period "' + args.period + '". Available periods can be seen with memory_list.'
        );
      }
      const formatted = filtered
        .map((s, i) => {
          const timeLabel = s.relativeTime ? " (" + s.relativeTime + ")" : "";
          return (
            "[" + (i + 1) + "] " + s.session_id + " | " + s.date + timeLabel + " - " + this._truncate(s.preview, 100)
          );
        })
        .join("\n");
      return (
        "Found " +
        filtered.length +
        " conversation(s) from " +
        args.period +
        ":\n\n" +
        formatted +
        "\n\nUse memory_read to see full details, or memory_search with keywords."
      );
    }
  }

  // ===================================================================
  // UNIFIED RESULT MERGING
  // ===================================================================
  /**
   * Reciprocal-rank fusion of several ranked result lists, deduped by session id.
   *
   * WHY rank-based: the two lanes produce scores on incomparable scales (lexical overlap vs
   * cosine distance), so averaging scores is meaningless. RRF only uses POSITION, which is
   * exactly what the cat-1 measurement used (n=120 paired, +16pp accuracy, p=0.0005).
   * The first list wins ties, so passing the keyword lane first preserves precedence when
   * both lanes rank an item identically.
   */
  // [J1 2026-11-05 subject-recall net] Single owner of the fact-rescue
  // ladder (T3 entity fallback + DF/IDF precision filter + J1 rescue +
  // J1.3 PRF hop), extracted verbatim from the facts lane. Throws are
  // contained exactly as before: the J1 catch keeps its log contract.
  async _factsSubjectNet(matchingFacts, query) {
    // [J1 2026-11-05 subject-recall net] The relevance ranker scores
    // query-term overlap only, so a fact whose subject IS the asked
    // entity ("Caroline") but whose object carries the answer
    // ("necklace from her grandma in Sweden") can rank below the
    // cut when the question is phrased "Where did Caroline move
    // from?". The subject mention is itself the strongest relevance
    // signal - never drop it. Pull the top entity's facts that the
    // ranker missed (bounded, dedup vs already-matched).
    // [PORT 2026-11-06] Proven on LoCoMo v12 canary N: 133/152 Cat1-4
    // (87.50% best) + 166/199 full-cat - nets J1/T/U + J1.3-R2 were
    // live in that chassis (v12 tools.js). This is a straight port.
    try {
      let topEntity = matchingFacts.length ? matchingFacts[0].subject : null;
      const asked = String(query || "").toLowerCase();
      // [T 2026-11-05 entity-key misfire fallback] The net used to key
      // its entity on matchingFacts[0].subject - the ranker's TOP
      // result. When pollution owns rank #1 (live evidence:
      // "When did Melanie go camping in June?" → 19/25 top facts
      // were Caroline's), it picks the WRONG entity and never fires.
      // Fallback: re-point to the entity literally named in the
      // question (known entities only, longest name wins); the
      // original net keeps firing unchanged when it didn't misfire.
      // Offline A/B (harness/replay-T.js, T3 OR-union): fail-pool
      // gold +3/-0 (camping June/July, pride parade), pass-pool
      // context churn 17/126 = 13.5%.
      if (!(topEntity && asked.includes(String(topEntity).toLowerCase()))) {
        const cands = await this._swallow(
          "entity-fallback probe (T3 OR-union) — an index miss must not abort the ladder",
          () =>
            [...this._factIndex._byEntity.keys()]
              .filter((e) => e && e.length >= 3 && asked.includes(e.toLowerCase()))
              .sort((a, b) => b.length - a.length),
        );
        if (cands && cands.length) topEntity = cands[0];
      }
      if (topEntity && asked.includes(String(topEntity).toLowerCase())) {
        const have = new Set(matchingFacts.map((f) => f.subject + "|" + f.predicate + "|" + f.object));
        // J1.2: 'answered' predicates are question-echo restatements
        // (53 of 161 Caroline facts) - they crowd out specific facts
        // like "received a necklace from her grandma in Sweden".
        // ('mentioned' is NOT echo - it carries specifics like
        // "mentioned Summer Sounds (concert)".)
        const ECHO_PREDICATES = new Set(["answered", "said"]);
        // [U 2026-11-06] Overlap-ranked net. The old storage-order
        // slice(0,12) was BLIND to relevance: live evidence - the
        // pride-fest-2022 fact sat at nonEchoPos 19/156 and the
        // camping-june fact at 54/108 in entity storage order, so the
        // J1 net could NEVER rescue them regardless of query fit.
        // Offline A/B (harness replay): fail-pool gold +1/-0
        // (pride-2022 enters context); pass-pool fact-set churn vs
        // base 57.8% of questions, but churn only re-orders WHICH of
        // the entity's facts fill the 12 rescue slots - the ranker's
        // primary 25 and the PRF hop are untouched.
        const netCands = this._factIndex
          .getEntityFacts(topEntity)
          .filter(
            (f) =>
              !f.superseded &&
              !ECHO_PREDICATES.has(String(f.predicate || "").toLowerCase()) &&
              !have.has(f.subject + "|" + f.predicate + "|" + f.object),
          );
        const qTerms4 = new Set(
          String(query || "")
            .toLowerCase()
            .match(/[a-z]{4,}/g) || [],
        );
        // [PRECISION FIX 2026-11-07] Subject-only inclusion is a
        // precision bomb in production. Measured on Eric's live corpus
        // (3707 facts, ONE identity = "Boss"): the query "what musical
        // artists has Boss watched perform live" returned 19-23 facts
        // that were ALL noise (Z.AI plans, licences, websites,
        // Tailscale, a Gmail password) and ZERO music facts, because
        // every one of the 3707 facts shares the token "boss".
        // In the LoCoMo corpus one person had a handful of facts, so
        // subject-matching was a valid recall signal; at production
        // scale it is not. The overlap therefore EXCLUDES the entity's
        // own tokens: a candidate must share at least one *topical*
        // term to earn a place. Join-type questions still work —
        // "Where did Caroline move from?" vs fact
        // "Caroline|moved from|her home country" → overlap on
        // "move"/"from" = 2 ≥ 1 → kept.
        const entityTokens = new Set(
          String(topEntity || "")
            .toLowerCase()
            .match(/[a-z]{2,}/g) || [],
        );
        for (const t of entityTokens) qTerms4.delete(t);
        const { discTerms, dfProbeFailures, dfProbeErr, termCount } = this._factsDiscTerms(qTerms4);
        if (dfProbeFailures) {
          this._log.warn(
            "[J1] fact-index DF probe failed for " +
              dfProbeFailures +
              "/" +
              termCount +
              " terms — IDF filter degraded to keep-all: " +
              dfProbeErr,
          );
        }
        const overlap = this._factsOverlapFn(discTerms);
        matchingFacts = this._factsJ1Rescue(topEntity, matchingFacts, netCands, overlap);
        matchingFacts = this._factsPrfHop(matchingFacts, query, overlap);
      }
    } catch (e) {
      this._log.warn("J1 subject net (non-fatal): " + e.message);
    }
    return matchingFacts;
  }

  // [IDF FIX 2026-11-07] Single owner of the discriminative-term filter.
  _factsDiscTerms(qTerms4) {
    // [IDF FIX 2026-11-07] Volume alone was not enough: generic
    // high-frequency query words still scored as "topical".
    // "…watched perform live" matched facts containing "live"
    // ("live chat.js", "livecodebench", "Phase 1+2 are live") —
    // i.e. the noise survived because "live" appears in hundreds of
    // facts. A term that occurs in >=DF_CAP facts carries no
    // discriminative signal, so it is dropped before scoring.
    const DF_CAP = 60;
    const discTerms = new Set();
    // [Bible §5 2026-11-09] The DF probe used to swallow index
    // failures per-term with zero voice — a persistently broken
    // fact index silently disabled the IDF filter, i.e. the
    // exact precision bomb this filter exists to prevent.
    // Fail-open (df=0 keeps the term) is unchanged; failures
    // are counted and warned ONCE after the loop, not N times.
    let dfProbeFailures = 0;
    let dfProbeErr = "";
    for (const t of qTerms4) {
      let df = 0;
      try {
        df = this._factIndex.search(t, DF_CAP).length;
      } catch (err) {
        dfProbeFailures++;
        dfProbeErr = (err && err.message) || String(err);
        df = 0;
      }
      if (df < DF_CAP) discTerms.add(t);
    }
    return { discTerms, dfProbeFailures, dfProbeErr, termCount: qTerms4.size };
  }

  // Overlap scorer against the discriminative terms. One factory, shared
  // by the J1 rescue and the PRF hop - the hop MUST score seeds with the
  // same entity-token-excluded vocabulary the rescue used.
  _factsOverlapFn(discTerms) {
    return (f) => {
      if (!discTerms.size) return 0;
      const txt = `${f.subject || ""} ${f.predicate || ""} ${f.object || ""}`.toLowerCase();
      let s = 0;
      for (const t of discTerms) if (txt.includes(t)) s++;
      return s;
    };
  }

  // J1 rescue: rank net candidates by topical overlap, keep the top 12.
  _factsJ1Rescue(topEntity, matchingFacts, netCands, overlap) {
    const scored = netCands.map((f) => ({ f, o: overlap(f) }));
    scored.sort((a, b) => b.o - a.o);
    const extra = scored
      .filter((x) => x.o > 0)
      .slice(0, 12)
      .map((x) => x.f);
    if (extra.length) {
      this._log.info(
        "[J1] subject-recall net: +" +
          extra.length +
          " facts for entity '" +
          topEntity +
          "' (dropped " +
          scored.filter((x) => x.o === 0).length +
          " zero-topic candidates)",
      );
      return matchingFacts.concat(extra);
    }
    return matchingFacts;
  }

  // [J1.3 PRF second hop] Join-type questions ("Where did she
  // move from?") match the link fact ("moved from her home
  // country") but the answer ("Sweden") lives in a DIFFERENT
  // fact that shares zero query terms. Re-search the fact index
  // with distinctive terms from the top-ranked facts -
  // "home country" then hits "...her home country, Sweden".
  // [R2 2026-11-06] Two fixes, one behaviour: (a) hop terms are
  // collected ONLY from non-echo top facts - 'answered' question-
  // echoes (rainbow sidewalk, guitar) used to own rank 1-3 and
  // crowd out the join phrase; (b) each term is re-searched as
  // its OWN single-term query instead of one 8-term mega-query -
  // single-term queries trivially clear the ranker's coverage
  // gate, so "country" reliably hits "...home country, Sweden".
  _factsPrfHop(matchingFacts, query, overlap) {
    try {
      const qWords = new Set(
        String(query || "")
          .toLowerCase()
          .match(/[a-z]+/g) || [],
      );
      const hopTerms = new Set();
      const ECHO_HOP = new Set(["answered", "said"]);
      // [PRECISION FIX 2026-11-07] Hop seeds must be TOPICALLY
      // relevant to the question (overlap>0 after entity tokens are
      // excluded). Without this gate the hop amplifies noise: the
      // music query's seeds were "live chat.js replaceState" and the
      // hop re-searched the whole index for [replacestate, accounts,
      // retained, telegram], pulling 6 more irrelevant facts. No
      // topical seed → no hop (a pure noise base cannot be widened
      // into a good one).
      const topicalSeeds = matchingFacts.filter((f) => overlap(f) > 0);
      for (const f of topicalSeeds.slice(0, 8)) {
        if (ECHO_HOP.has(String(f.predicate || "").toLowerCase())) continue;
        const txt = `${f.predicate || ""} ${f.object || ""}`.toLowerCase();
        for (const w of txt.match(/[a-z]{4,}/g) || []) {
          if (!qWords.has(w)) hopTerms.add(w);
        }
      }
      const terms = [...hopTerms].sort((a, b) => b.length - a.length).slice(0, 6);
      if (terms.length >= 2) {
        const haveNow = new Set(matchingFacts.map((f) => f.subject + "|" + f.predicate + "|" + f.object));
        const prf = [];
        const seen = new Set();
        for (const t of terms) {
          for (const f of this._factIndex.search(t, 4)) {
            const k = f.subject + "|" + f.predicate + "|" + f.object;
            if (!haveNow.has(k) && !seen.has(k)) {
              seen.add(k);
              prf.push(f);
            }
          }
          if (prf.length >= 6) break;
        }
        const prfCap = prf.slice(0, 6);
        if (prfCap.length) {
          this._log.info("[J1.3-R2] PRF hop: +" + prfCap.length + " facts via [" + terms.slice(0, 4).join(",") + "]");
          return matchingFacts.concat(prfCap);
        }
      }
    } catch (e) {
      this._log.warn("J1.3 PRF (non-fatal): " + e.message);
    }
    return matchingFacts;
  }

  _rrfFuse(lists, limit, k = 60) {
    const scores = new Map();
    const first = new Map();
    lists.forEach((list, li) => {
      (list || []).forEach((r, i) => {
        const sid = r && (r.session_id || r.sessionId);
        if (!sid) return;
        scores.set(sid, (scores.get(sid) || 0) + 1 / (k + i + 1));
        if (!first.has(sid)) first.set(sid, { r, li, i });
      });
    });
    return [...scores.entries()]
      .sort((a, b) => b[1] - a[1] || first.get(a[0]).li - first.get(b[0]).li || first.get(a[0]).i - first.get(b[0]).i)
      .slice(0, limit)
      .map(([sid]) => first.get(sid).r);
  }

  _mergeResults(keywordResults, semanticResults, limit) {
    const seen = new Set();
    const merged = [];

    for (const r of keywordResults) {
      const sid = r.session_id || r.sessionId;
      if (sid && !seen.has(sid)) {
        seen.add(sid);
        merged.push({ ...r, session_id: sid, _source: "keyword" });
      }
    }

    for (const r of semanticResults) {
      const sid = r.session_id || r.sessionId;
      if (sid && !seen.has(sid)) {
        seen.add(sid);
        merged.push({
          ...r,
          session_id: sid,
          user:
            typeof (r.user || r.preview || r.text) === "string"
              ? r.user || r.preview || r.text
              : JSON.stringify(r.user || r.preview || r.text || ""),
          assistant: typeof r.assistant === "string" ? r.assistant : String(r.assistant || ""),
          date: r.date || "unknown",
          relativeTime: r.relativeTime || "",
          _source: "semantic",
        });
      }
    }

    // [D22-F001] Hard cap: keyword+semantic may return DISJOINT sessions,
    // so union can reach 2*max_results. Trim back to the requested limit so the
    // rendered memory block never exceeds the injection cap.
    const cap = Number.isFinite(limit) && limit > 0 ? limit : merged.length;
    return merged.slice(0, cap);
  }

  // ===================================================================
  // UNIFIED RESULT FORMATTING - topic cards + expanded context + aggregation
  // ===================================================================
  async _formatUnifiedResults(merged, query, keywordResults, semanticResults) {
    const allSessionIds = merged.map((r) => r.session_id);

    // [T2-E 2026-11-15] Each entry's enrichment (topic card via loadCache,
    // digest via readFile) is an independent read, but the loop awaited them
    // one entry at a time — 15 entries paid their read latency serially
    // (live [MEM:SLOW] format=1737ms). Body unchanged; entries now render
    // concurrently and Promise.all preserves merged order, so the output is
    // byte-identical to the sequential loop.
    const parts = await Promise.all(
      merged.map(async (r, i) => {
        const timeLabel = r.relativeTime ? " (" + r.relativeTime + ")" : "";
        const sourceLabel = r._source === "semantic" ? " [semantic match]" : "";

        let topicCard = "";
        if (this._summarizer) {
          const card = await this._swallow("topic-card enrichment — map-first entry stays valid without it", () =>
            this._summarizer.getTopicCard(r.session_id),
          );
          if (card) {
            topicCard = " | TOPIC: " + card.topic;
            if (card.entities && card.entities.length > 0) topicCard += " | ENTITIES: " + card.entities.join(", ");
          }
        }

        // A2: map-first entry - pure pointer + optional keyword window
        const userText = r.user || r.text || "";
        const aiText = r.assistant || "";
        const userKw = this._keywordContext(userText, query, { before: 200, after: 200, requireHit: true });
        const aiKw = this._keywordContext(aiText, query, { before: 200, after: 200, requireHit: true });
        let entry =
          "[" +
          (i + 1) +
          "] Session: " +
          r.session_id +
          " | Date: " +
          (r.date || "unknown") +
          timeLabel +
          sourceLabel +
          topicCard;
        if (userKw || aiKw) {
          // Real keyword hit — short relevant window only
          entry += "\n    User: " + this._anchorRelDates(userKw || this._entryPreview(userText, 120), r.date);
          if (aiKw || (aiText && aiText.trim().length > 0)) {
            entry += "\n    AI: " + this._anchorRelDates(aiKw || this._entryPreview(aiText, 120), r.date);
          } // C1: empty AI responses omitted from map
        } else {
          // F6: digest-first - old sessions show digest summary, NOT raw dump
          const dg = await this._swallow("digest enrichment (F6) — falls through to raw preview, by design", () =>
            this._store && typeof this._store.getDigest === "function" ? this._store.getDigest(r.session_id) : null,
          );
          const dgText =
            dg && dg.digest
              ? dg.digest
                  .map((d) => d.summary)
                  .filter(Boolean)
                  .join(" ")
              : "";
          const digestLine = dgText ? " | DIGESTED: " + this._entryPreview(dgText, 300) : "";
          entry += digestLine
            ? "\n    " + this._anchorRelDates(digestLine, r.date) + " \u2192 memory_read for full original"
            : "\n    " + this._anchorRelDates(this._entryPreview(userText, 200), r.date);
        }

        return entry;
      }),
    );

    // Build aggregation hints
    let aggregationHint = "";
    if (this._summarizer && merged.length > 0) {
      const related = await this._swallow("related-sessions hint (aggregation) — omitted on summarizer failure", () =>
        this._summarizer.findRelated(merged[0].session_id, allSessionIds),
      );
      if (related && related.length > 0) {
        const relatedList = related.map((r) => (typeof r === "string" ? r : r.sessionId)).join(", ");
        aggregationHint =
          "\n\n📋 RELATED SESSIONS (same topic/entities): " +
          relatedList +
          "\n   → Read these sessions with memory_read for complete information.";
      }
    }

    // Add fact aggregation hint
    if (this._factIndex && this._factIndex.count() > 0) {
      const matchingFacts = this._factIndex.search(query, 5);
      // C2: facts older than 14d get stale label (durable categories exempt)
      const VOLATILE = ["system_state", "bug_status", "work_task"];
      const now = Date.now();
      for (const fact of matchingFacts) {
        const factAge = await this._swallow(
          "stale-label (C2) — fact stays usable if date parsing fails",
          () => now - new Date(fact.date || fact.timestamp || 0).getTime(),
        );
        const isVolatile = VOLATILE.includes(fact.category) || VOLATILE.includes(fact.type);
        if (isVolatile && factAge > 14 * 24 * 3600 * 1000) fact.stale = true;
      }
      if (matchingFacts.length > 3) {
        aggregationHint += "\n\n📊 " + matchingFacts.length + "+ facts match this query across all sessions.";
      }
    }

    return parts.join("\n\n") + aggregationHint;
  }

  // ===================================================================
  // ENTRY PREVIEW - one-line ~200 char preview for map entries (A1)
  // Pure DCI: map shows pointers, NOT content. Pull full text via memory_read.
  // ===================================================================
}

module.exports = { DCITools };
