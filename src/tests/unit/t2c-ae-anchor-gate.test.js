/**
 * T2-C (2026-11-15) AE anchor gate — regression test (vitest).
 *
 * Measured defect (T2-C bench, gibberish class): when the AE fan-out fired on
 * a thin fact base, probe results were injected UNCONDITIONALLY — the count
 * `probeFacts.length > 0` was the only gate, and FactIndex.search ranks, it
 * never returns zero for a non-empty index. The bench's junk probe
 * "no match omega" injected 15 Bruno facts ("no" ⊂ "Bru-no" substring
 * scoring in the ranker) + 15 grep snippets into a gibberish query's answer:
 * 0→90 facts across 6 queries — a "no results" correct answer became 15
 * irrelevant facts of pure noise.
 *
 * Fix under test (src/memory-dci-pure/tools.js, [AE anchor gate 2026-11-15]):
 * a probe result may be injected only when its text contains a FULL token
 * (keepWords: >=3 latin / >=2 CJK) of probe∪query. These tests pin:
 *   1. junk probes inject neither facts nor snippets (stopword-only matches
 *      like "no" are NOT anchors — the honest "No conversations or facts
 *      found" answer survives),
 *   2. topically-anchored probes still inject their facts (the LoCoMo +1
 *      recall gain the fan-out exists for is not lost),
 *   3. per-probe anchoring is selective, not all-or-nothing (1/5 logged),
 *   4. the DCI_DISABLE_QUERY_EXPANSION kill-switch still skips the LLM call,
 *   5. CJK probes anchor on CJK tokens (keepWords' 2-char CJK floor) and on
 *      latin names inside a mixed-script probe.
 */

const path = require("node:path");

const SRC = process.env.YOY_TEST_SRC || path.resolve(__dirname, "../../..");
const { DCITools } = require(path.join(SRC, "src/memory-dci-pure/tools.js"));

/** FactIndex stub: search() returns whatever the ranker-shaped map says. */
function makeFactIndex(byQuery) {
  return {
    _byEntity: new Map(),
    search: (q) => byQuery.get(String(q)) || [],
    getEntityFacts: () => [],
    getSessionFacts: () => [],
    formatFacts: (facts) => facts.map((f) => `• ${f.subject} ${f.predicate} ${f.object}`).join("\n"),
    count: () => 30,
    formatSummary: () => "30 facts",
  };
}

/** Store stub: grep() returns the snippets the map says, else []. */
function makeStore(byQuery) {
  return {
    grep: async (q) => byQuery.get(String(q)) || [],
  };
}

/** junk probe + zero-fact base: the fan-out's unconditional injection case.
 * Snippet text matches the probe only via the 2-letter stopword "no" (the
 * real bench shape: rg OR-matches stopword/substrings, never full terms). */
const JUNK_QUERY = "qwxzvbnm plugh 3 xyzzy";
const JUNK_PROBE = "no match omega";
function junkFixture() {
  const facts = [];
  for (let i = 0; i < 15; i++)
    facts.push({ subject: "Bruno", predicate: "visited", object: `place ${i}`, category: "travel" });
  const fi = makeFactIndex(new Map([[JUNK_PROBE, facts]]));
  const snippets = [];
  for (let i = 0; i < 15; i++)
    snippets.push({ session_id: `s-junk-${i}`, user: "no", assistant: `Bruno place ${i}`, date: "2026-01-01" });
  const store = makeStore(new Map([[JUNK_PROBE, snippets]]));
  const summarizer = { expandQuery: async () => [JUNK_PROBE] };
  return { fi, store, summarizer };
}

function makeTools(fi, store, summarizer, logSink) {
  const tools = new DCITools(store, null, summarizer);
  tools.setFactIndex(fi);
  if (logSink)
    tools._log = {
      debug: () => {},
      info: (...a) => logSink.push(a.join(" ")),
      warn: (...a) => logSink.push("WARN " + a.join(" ")),
    };
  return tools;
}

describe("T2-C AE anchor gate (2026-11-15)", () => {
  afterEach(() => {
    delete process.env.DCI_DISABLE_QUERY_EXPANSION;
  });

  test("1. junk probe injects neither facts nor snippets — honest 'no results' survives", async () => {
    const { fi, store, summarizer } = junkFixture();
    const tools = makeTools(fi, store, summarizer);
    const out = await tools.executeTool("memory_search", { query: JUNK_QUERY, max_results: 15 });
    expect(typeof out).toBe("string");
    expect(out).toContain("No conversations or facts found");
    expect(out).not.toContain("Bruno"); // 15 ranker-shaped facts must NOT land
    expect(out).not.toContain("place 7"); // 15 stopword-matched snippets must NOT land
  });

  test("2. topically-anchored probe still injects its facts (recall gain kept)", async () => {
    const query = "How does she like to spend her free time?";
    const probe = "Melanie camping";
    const facts = [
      { subject: "Melanie", predicate: "attended", object: "camping trip in Hakuba", category: "event" },
      { subject: "Melanie", predicate: "joined", object: "camping club", category: "hobby" },
    ];
    const fi = makeFactIndex(new Map([[probe, facts]]));
    const store = makeStore(
      new Map([
        [
          probe,
          [{ session_id: "s-1", user: "Melanie went camping in Hakuba", assistant: "powder snow", date: "2026-01-02" }],
        ],
      ]),
    );
    const tools = makeTools(fi, store, { expandQuery: async () => [probe] });
    const out = await tools.executeTool("memory_search", { query, max_results: 15 });
    expect(out).toContain("Melanie");
    expect(out).toContain("camping");
    expect(out).toContain("Hakuba");
  });

  test("3. anchoring is per-result: 1/5 anchored logged, only the anchored fact lands", async () => {
    const query = "qwxzvbnm plugh 4 xyzzy"; // gibberish base => 0 facts
    const probe = "junk probe zeta";
    const facts = [
      { subject: "Sofia", predicate: "visited", object: "zeta gardens", category: "travel" }, // "zeta" anchors
      { subject: "Alice", predicate: "visited", object: "place 1", category: "travel" },
      { subject: "Alice", predicate: "visited", object: "place 2", category: "travel" },
      { subject: "Alice", predicate: "visited", object: "place 3", category: "travel" },
      { subject: "Alice", predicate: "visited", object: "place 4", category: "travel" },
    ];
    const fi = makeFactIndex(new Map([[probe, facts]]));
    const logs = [];
    const tools = makeTools(fi, makeStore(new Map()), { expandQuery: async () => [probe] }, logs);
    const out = await tools.executeTool("memory_search", { query, max_results: 15 });
    expect(logs.some((l) => l.includes("1/5 anchored facts"))).toBe(true);
    expect(out).toContain("Sofia");
    expect(out).not.toContain("Alice");
  });

  test("4. kill-switch DCI_DISABLE_QUERY_EXPANSION=1 skips the LLM call entirely", async () => {
    let calls = 0;
    const summarizer = {
      expandQuery: async () => {
        calls++;
        return ["Melanie camping"];
      },
    };
    const fi = makeFactIndex(new Map());
    const tools = makeTools(fi, makeStore(new Map()), summarizer);
    process.env.DCI_DISABLE_QUERY_EXPANSION = "1";
    const out = await tools.executeTool("memory_search", { query: JUNK_QUERY, max_results: 15 });
    expect(calls).toBe(0);
    expect(out).toContain("No conversations or facts found");
  });

  test("5. CJK probe anchors on CJK tokens and latin names (mixed-script)", async () => {
    const query = "佢最近去咗邊度玩呀";
    const probe = "Melanie 露營 旅行";
    const facts = [{ subject: "Melanie", predicate: "visited", object: "camping site at Hakuba", category: "travel" }];
    const fi = makeFactIndex(new Map([[probe, facts]]));
    const store = makeStore(
      new Map([
        [
          probe,
          [{ session_id: "s-cjk", user: "Melanie 露營 同朋友去咗 Hakuba", assistant: "好開心", date: "2026-02-01" }],
        ],
      ]),
    );
    const tools = makeTools(fi, store, { expandQuery: async () => [probe] });
    const out = await tools.executeTool("memory_search", { query, max_results: 15 });
    expect(out).toContain("Melanie");
    expect(out).toContain("camping");
  });
});
