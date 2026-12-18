/**
 * Research pipeline unit tests — 2026-09-16 (P0: close zero-coverage gap)
 * Updated 2026-09-16 (P0-2): stub contracts aligned to live prompts + drift guard.
 *
 * Hermetic vitest port of the research-audit E2E harness (no network):
 *   T1  stub contract guard — every real LLM call must match exactly one stub branch
 *   T2  ResearchEngine mechanics (queries → learnings → report)
 *   T3  ResearchOrchestrator 6-phase pipeline (decompose → workers → score → validate → synth)
 *   T4  freshness-gate + place-verify wiring sanity
 *   T5  wiring assertions (tool-executor routing, web-tools key order, search-tiered providers)
 *
 * WHY THE CONTRACT GUARD EXISTS:
 *   The 2026-09-16 port shipped stubs whose regexes no longer matched the live prompts
 *   (e.g. prompt says "search engine queries" but stub matched /search quer/, and
 *   _writeReport expects `reportMarkdown` not `report`). The stubs silently fell through
 *   to an empty default, so T2/T3 failed with no signal about *why*. The guard below
 *   turns any future prompt↔stub drift into a loud, named failure.
 *
 * Network tests (real keys) stay OUT of CI on purpose — they live in
 * ~/YOY/Eric/workspace/projects/research-audit/research-audit-e2e.js
 */
const path = require("path");
const fs = require("fs");
const SRC = path.join(__dirname, "..", "..", ".."); // -> repo root

// ── Stub LLM: returns PARSED objects exactly like the real wiring ─────────────
// Real wiring calls llmCall(systemPrompt, userPrompt, schema) and receives the
// post-_parseJsonRobust object. Branch order matters (most specific first).
function makeStubLLM(track) {
  return async (sys = "", usr = "", schema = null) => {
    track.calls++;
    track.prompts.push({ sys, usr });
    const c = `${sys}\n${usr}`;

    const hit = (branch) => {
      track.matched.push(branch);
      return true;
    };

    // Orchestrator: synthesis returns a raw string (not JSON)
    if (/research synthesist/i.test(sys)) {
      hit("synth");
      return "# Synthetic Report\nConclusion from stub with specific metric 42% (2026).";
    }
    // Orchestrator: query decomposition
    if (/decompose/i.test(usr) && /sub-questions/i.test(usr)) {
      hit("decompose");
      return {
        subQuestions: [
          { question: "sub-q1 pricing aspect", researchGoal: "g1", priorKnowledge: "pk1", priority: "high" },
          { question: "sub-q2 market aspect", researchGoal: "g2", priorKnowledge: "pk2", priority: "medium" },
        ],
      };
    }
    // Orchestrator: source scoring
    if (/score each finding/i.test(usr) || /score research findings/i.test(sys)) {
      hit("score");
      return {
        scores: [
          { index: 1, relevance: 90, reliability: 85, specificity: 80, reason: "directly on-topic" },
          { index: 2, relevance: 70, reliability: 65, specificity: 60, reason: "supporting" },
        ],
      };
    }
    // Orchestrator: gap detection
    if (/critical knowledge gaps/i.test(usr)) {
      hit("gaps");
      return { gaps: [] }; // comprehensive → no gaps → sufficient
    }
    // Orchestrator: cross-validation
    if (/fact-checker|research validator/i.test(c)) {
      hit("validate");
      return { contradictions: [], confidenceLevel: "high", confidenceReason: "stub agreement" };
    }
    // Engine: query generation
    if (/search engine queries/i.test(usr)) {
      hit("queries");
      return {
        queries: [
          { query: "q1 aspect", researchGoal: "g1" },
          { query: "q2 aspect", researchGoal: "g2" },
        ],
      };
    }
    // Engine: learning extraction
    if (/extract key learnings/i.test(usr)) {
      hit("learnings");
      return {
        learnings: [
          "Learning-A: specific fact with metric 42% YoY (2026) [1]",
          "Learning-B: second fact with date 2026-03 and entity [2]",
        ],
        followUpQuestions: [],
      };
    }
    // Engine: report writing
    if (/write a comprehensive research report/i.test(usr)) {
      hit("report");
      return { reportMarkdown: "# Synthetic Report\nConclusion from stub.", confidence: 0.88 };
    }
    // Engine: concise answer mode
    if (/answer the following question concisely/i.test(usr)) {
      hit("answer");
      return { exactAnswer: "Stub answer." };
    }

    // UNMATCHED — record loudly so the contract guard can fail the suite
    track.unmatched.push({ sys: sys.slice(0, 120), usr: usr.slice(0, 160) });
    return { learnings: [], followUpQuestions: [], queries: [] };
  };
}

function makeTrack() {
  return {
    calls: 0,
    prompts: [],
    matched: [],
    unmatched: [],
    scored: false,
    validated: false,
    synth: false,
    gaps: false,
  };
}

const STUB_SEARCH = async () => [
  {
    title: "Result A",
    url: "https://example.com/a",
    snippet: "snippet long enough to pass the 20-char fallback threshold",
    source: "ddg",
  },
  {
    title: "Result B",
    url: "https://example.com/b",
    snippet: "another snippet for the fallback path",
    source: "ddg",
  },
];
const STUB_FETCH = async (url) => (url.includes("/a") ? "Full page A ".repeat(40) : "Full page B ".repeat(40));

// ── T1: Contract guard ────────────────────────────────────────────────────────
describe("T1: stub contract guard (prompts ↔ stub drift detection)", () => {
  test("every real LLM call matches a stub branch (no silent fallthrough)", async () => {
    const { ResearchEngine } = require(path.join(SRC, "src", "runtime", "research-engine.js"));
    const { ResearchOrchestrator } = require(path.join(SRC, "src", "runtime", "research-orchestrator.js"));

    const track = makeTrack();
    const llm = makeStubLLM(track);

    const engine = new ResearchEngine({ llmCall: llm, webSearch: STUB_SEARCH, webFetch: STUB_FETCH, concurrency: 2 });
    await engine.research("contract probe", { breadth: 2, depth: 1, mode: "report", timeoutMs: 20000 });

    const orch = new ResearchOrchestrator({ llmCall: llm, webSearch: STUB_SEARCH, webFetch: STUB_FETCH });
    await orch.research("contract probe orchestrator", "deep");

    expect(track.unmatched).toEqual([]);
    // Every phase the pipeline needs must have been exercised
    for (const phase of ["queries", "learnings", "report", "decompose", "score", "validate", "synth"]) {
      expect(track.matched).toContain(phase);
    }
  }, 30000);
});

// ── T2: Engine mechanics ──────────────────────────────────────────────────────
describe("T2: ResearchEngine mechanics (stub LLM, parsed objects)", () => {
  test("research() returns learnings + report + stats", async () => {
    const { ResearchEngine } = require(path.join(SRC, "src", "runtime", "research-engine.js"));
    const track = makeTrack();
    const engine = new ResearchEngine({
      llmCall: makeStubLLM(track),
      webSearch: STUB_SEARCH,
      webFetch: STUB_FETCH,
      concurrency: 2,
    });
    const res = await engine.research("test question", {
      breadth: 2,
      depth: 1,
      mode: "report",
      timeoutMs: 20000,
    });
    expect(res.learnings?.length).toBeGreaterThanOrEqual(1);
    expect(typeof res.report).toBe("string");
    expect(res.report.length).toBeGreaterThan(10);
    expect(res.report).not.toMatch(/No report generated/);
    expect(track.calls).toBeGreaterThan(0);
  }, 25000);
});

// ── T3: Orchestrator 6-phase pipeline ─────────────────────────────────────────
describe("T3: ResearchOrchestrator 6-phase multi-agent (stub LLM)", () => {
  test("deep tier runs score→gap→validate→synthesize phases", async () => {
    const { ResearchOrchestrator } = require(path.join(SRC, "src", "runtime", "research-orchestrator.js"));
    const track = makeTrack();
    const llm = makeStubLLM(track);
    // Wrap so we can observe which phases actually fire (score has no explicit stub flag)
    const observed = async (s, u, sc) => {
      const out = await llm(s, u, sc);
      if (/score each finding/i.test(u || "")) track.scored = true;
      if (/fact-checker|research validator/i.test(`${s}\n${u}`)) track.validated = true;
      if (/research synthesist/i.test(s || "")) track.synth = true;
      if (/critical knowledge gaps/i.test(u || "")) track.gaps = true;
      return out;
    };
    const orch = new ResearchOrchestrator({
      llmCall: observed,
      webSearch: async () => [
        {
          title: "R1",
          url: "https://example.com/1",
          snippet: "snippet for orchestrator worker path test",
          source: "ddg",
        },
        { title: "R2", url: "https://example.com/2", snippet: "second snippet for the workers", source: "ddg" },
      ],
      webFetch: async () => "ORCH PAGE ".repeat(30),
    });
    const res = await orch.research("orchestrator test query", "deep");
    expect(track.scored).toBe(true);
    expect(track.gaps).toBe(true);
    expect(track.validated).toBe(true);
    expect(track.synth).toBe(true);
    expect(typeof res.report).toBe("string");
    expect(res.report.length).toBeGreaterThan(10);
    // Scoring must actually attach scores to learnings (public shape: { text, score, source })
    expect((res.learnings || []).length).toBeGreaterThan(0);
    expect(res.learnings.some((l) => typeof l.score === "number")).toBe(true);
    // High-confidence stub scores (90/85/80 → 85) must sort above the mid one
    expect(res.learnings[0].score).toBeGreaterThanOrEqual(res.learnings[res.learnings.length - 1].score);
  }, 30000);
});

// ── T4: Quality layer wiring ──────────────────────────────────────────────────
describe("T4: quality layer wiring", () => {
  test("freshness-gate flags time-sensitive CJK price queries and passes neutral ones", () => {
    const fg = require(path.join(SRC, "src", "tools", "freshness-gate.js"));
    const r1 = fg.needsLiveCheck("iPhone 17 Pro 價錢 幾多錢");
    const r2 = fg.needsLiveCheck("explain quantum computing basics");
    expect(r1?.needed).toBe(true);
    expect(r2?.needed).toBe(false);
  });

  test("place-verify exports verifyPlaceBlock", () => {
    const pv = require(path.join(SRC, "src", "tools", "place-verify.js"));
    expect(typeof pv.verifyPlaceBlock).toBe("function");
  });
});

// ── T5: Pipeline wiring (behavioural) ────────────────────────────────────────
// 2026-10-18 (T-005): these assertions used to read production source through
// fs.readFileSync + String#includes/indexOf. That form cannot bite — it stays green
// when the wiring is dead (e.g. the handler stops calling the ordering helper) and it
// goes red on harmless reformatting or comment edits. They now call the real exported
// seams and assert observed behaviour.
describe("T5: pipeline wiring (observed behaviour, not source text)", () => {
  test("web-tools puts the dedicated search config ahead of general apiKeys", () => {
    const { buildSearchProviderKeys } = require(path.join(SRC, "src", "tool-handlers", "web-tools.js"));
    const keys = buildSearchProviderKeys({
      security: { enhancements: { search: { provider: "brave", apiKey: "dedicated-key" } } },
      apiKeys: [
        { provider: "perplexity", key: "general-key-1" },
        { provider: "tavily", key: "general-key-2" },
      ],
    });
    // dedicated config occupies the highest-priority slot, then user order is preserved
    expect(keys.map((k) => k.provider)).toEqual(["brave", "perplexity", "tavily"]);
    expect(keys[0].key).toBe("dedicated-key");
  });

  test("web-tools ranks general keys by web-search performance regardless of save order", () => {
    const { buildSearchProviderKeys } = require(path.join(SRC, "src", "tool-handlers", "web-tools.js"));
    const keys = buildSearchProviderKeys({
      apiKeys: [
        { provider: "tavily", key: "t-key" },
        { provider: "openai", key: "o-key" },
        { provider: "brave", key: "b-key" },
      ],
    });
    // performance order: openai > brave > tavily, independent of the saved sequence
    expect(keys.map((k) => k.provider)).toEqual(["openai", "brave", "tavily"]);
  });

  test("web-tools drops non-search-capable keys and generation-only keys", () => {
    const { buildSearchProviderKeys } = require(path.join(SRC, "src", "tool-handlers", "web-tools.js"));
    const keys = buildSearchProviderKeys({
      apiKeys: [
        { provider: "not-a-search-provider", key: "nope" },
        { provider: "openai", key: "image-only", useFor: ["image"] },
        { provider: "google", key: "chat-ok", useFor: ["chat"] },
      ],
    });
    expect(keys.map((k) => k.provider)).toEqual(["google"]);
  });

  test("web-tools carries custom endpoints and a serpapi-declared key joins the pool without the dedicated slot", () => {
    const { buildSearchProviderKeys } = require(path.join(SRC, "src", "tool-handlers", "web-tools.js"));
    const keys = buildSearchProviderKeys({
      security: { enhancements: { search: { provider: "serpapi", apiKey: "serp-key" } } },
      apiKeys: [{ provider: "custom", key: "ck", baseURL: "https://x.test/s" }],
    });
    // 2026-11-08 (C765): P1 Boss directive (p1-search-performance-order test)
    // reserves slot 0 for EXPLICIT tiered providers only — serpapi is not one,
    // so no dedicated entry; the key still joins the pool via the legacy
    // brave-format inference, and custom carries its endpoint.
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatchObject({ provider: "brave", key: "serp-key" });
    expect(keys[1]).toMatchObject({ provider: "custom", key: "ck", endpoint: "https://x.test/s" });
  });

  test("research routing infers depth and never downgrades a chosen tier", () => {
    const { _inferResearchTier, _resolveResearchTier } = require(path.join(SRC, "src", "tool-executor.js"));
    expect(_inferResearchTier("weather?")).toBe("quick");
    expect(
      _inferResearchTier(
        "compare the strategic outlook and competitive landscape across markets with a detailed analysis",
      ),
    ).toBe("deep");
    // an explicit tool arg wins over mode and inference
    expect(_resolveResearchTier("hi", "deep", {})).toBe("deep");
    // mode=standard on a short query stays standard — no silent downgrade or upgrade
    expect(_resolveResearchTier("short query", null, { research: { mode: "standard" } })).toBe("standard");
    // mode=deep is honoured even for a trivial query
    expect(_resolveResearchTier("short q", null, { research: { mode: "deep" } })).toBe("deep");
  });

  test("research orchestrator exposes the entry point the executor routes to", () => {
    const { ResearchOrchestrator } = require(path.join(SRC, "src", "runtime", "research-orchestrator.js"));
    expect(typeof ResearchOrchestrator).toBe("function");
    expect(typeof ResearchOrchestrator.prototype.research).toBe("function");
  });
});
