/**
 * T2-C2 (2026-12-01) AE fan-out SEMANTIC lane anchor gate — RED-first.
 *
 * Measured gap (T2-C follow-up): _probeOnce anchors probeFacts and probeKw
 * (keepWords token match against probe∪query), but the SEMANTIC leg's
 * results (probeSem → probeMerged → merged → answer text) never pass any
 * anchor or score gate — src/memory-dci-pure/tools.js comment says
 * "Semantic leg is similarity-ranked, not lexical — out of scope by
 * design." Similarity-ranked top-K never returns zero on a non-empty
 * table: for a gibberish query the probe's top-K nearest neighbours are
 * whatever rows exist, and all of them land verbatim in the answer.
 *
 * This file pins:
 *   1. A junk probe's semantic results must NOT appear in the answer
 *      (honest "No conversations or facts found" survives), same contract
 *      t2c-ae-anchor-gate.test.js test 1 already pins for facts+grep.
 *   2. A topically-anchored probe's semantic results still land (LoCoMo
 *      recall gain preserved — the fan-out's whole purpose).
 *
 * Scope guard: this test does NOT touch the MAIN query's semantic lane
 * (semanticLane in _toolMemorySearch) — that lane is the measured T2-BB
 * deep-fusion accuracy path (20%→36%, p=0.0005) and stays untouched.
 * Only the AE fan-out probe path is gated, mirroring how T2-C gated only
 * probeFacts/probeKw.
 */

const path = require("node:path");

const SRC = process.env.YOY_TEST_SRC || path.resolve(__dirname, "../../..");
const { DCITools } = require(path.join(SRC, "src/memory-dci-pure/tools.js"));

/** Same stub shapes as t2c-ae-anchor-gate.test.js (single harness contract). */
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

function makeStore(byQuery) {
  return {
    grep: async (q) => byQuery.get(String(q)) || [],
  };
}

/**
 * Semantic stub: search() returns top-K "nearest" rows for ANY query —
 * this is exactly the property that makes the un-gated leg dangerous:
 * it never returns zero on a non-empty corpus.
 */
function makeSemantic(byQuery) {
  return {
    search: async (q, opts) => (byQuery.get(String(q)) || []).slice(0, (opts && opts.topK) || 15),
    searchMany: null,
  };
}

/** Gibberish base query (0 facts, 0 grep hits) fires the AE fan-out. */
const JUNK_QUERY = "qwxzvbnm plugh 6 xyzzy";
const JUNK_PROBE = "no match omega";

describe("T2-C2 AE semantic-lane anchor gate (2026-12-01)", () => {
  test("1. junk probe semantic results must NOT inject — honest 'no results' survives", async () => {
    // Fan-out fires: fact base thin (probe returns 15 ranker-shaped facts
    // which are already anchored OUT by T2-C), grep empty. The semantic
    // stub returns 15 sessions for the junk probe — pre-fix, all 15 land.
    const probeFacts = [];
    for (let i = 0; i < 15; i++)
      probeFacts.push({ subject: "Bruno", predicate: "visited", object: `place ${i}`, category: "travel" });
    const fi = makeFactIndex(new Map([[JUNK_PROBE, probeFacts]]));
    const store = makeStore(new Map());

    const semRows = [];
    for (let i = 0; i < 15; i++)
      semRows.push({
        session_id: `s-sem-junk-${i}`,
        preview: `Bruno unrelated place ${i}`,
        date: "2026-01-01",
        score: 0.4,
        source: "semantic",
      });
    const semantic = makeSemantic(new Map([[JUNK_PROBE, semRows]]));

    const tools = new DCITools(store, semantic, { expandQuery: async () => [JUNK_PROBE] });
    tools.setFactIndex(fi);
    tools._log = { debug: () => {}, info: () => {}, warn: () => {} };

    const out = await tools.executeTool("memory_search", { query: JUNK_QUERY, max_results: 15 });
    expect(typeof out).toBe("string");
    expect(out).toContain("No conversations or facts found");
    expect(out).not.toContain("unrelated place 7"); // semantic junk must NOT land
  });

  test("2. topically-anchored probe semantic results still land (recall gain kept)", async () => {
    const query = "How does she like to spend her free time?";
    const probe = "Melanie camping";
    const fi = makeFactIndex(new Map());
    const store = makeStore(new Map());
    const semantic = makeSemantic(
      new Map([
        [
          probe,
          [
            {
              session_id: "s-sem-1",
              preview: "Melanie went camping in Hakuba with friends",
              date: "2026-01-02",
              score: 0.8,
              source: "semantic",
            },
          ],
        ],
      ]),
    );
    const tools = new DCITools(store, semantic, { expandQuery: async () => [probe] });
    tools.setFactIndex(fi);
    tools._log = { debug: () => {}, info: () => {}, warn: () => {} };

    const out = await tools.executeTool("memory_search", { query, max_results: 15 });
    expect(out).toContain("Melanie");
    expect(out).toContain("camping");
    expect(out).toContain("Hakuba");
  });
});
