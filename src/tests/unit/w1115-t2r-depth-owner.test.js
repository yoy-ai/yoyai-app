// ══ [W1115] T2-R candidate-depth owner — unit pin ═════════════════════
// Bug pinned here (queue 2026-11-15, T2-R 5.0):
//   The fact lane's candidate depth shared ONE budget with the conversation
//   render budget (maxResults, default 15): `this._factIndex.search(args.query,
//   maxResults)`. Two budgets, two semantics, one parameter — so the real
//   candidate depth of every production memory_search was 15, not the
//   signature default 20 (frozen sample cat4 verified reach 11/20@15,
//   13/20@20, 15/20@50; cat1/cat3 accuracy unchanged at every depth).
//   This suite pins the decoupling so a refactor that re-couples them (or
//   drops the depth back to the render budget) turns RED:
//     (1) FACT_CANDIDATE_DEPTH is exported and equals the measured 50
//     (2) memory_search asks the fact index for depth 50 even when the caller
//         caps max_results (render budget) at 15 — explicitly and defaulted
//     (3) AE probe path is untouched by this contract (own mechanism)
const { DCITools } = require("../../../src/memory-dci-pure/tools");
const { FACT_CANDIDATE_DEPTH } = require("../../../src/memory-dci-pure/fact-extractor");

const mkStore = (convs) => ({ grep: async () => convs });
const mkSpyFactIndex = (facts, calls) => ({
  search: (q, n) => {
    calls.push({ q, n });
    return facts;
  },
  count: () => facts.length,
  getSessionFacts: () => facts,
  getEntityFacts: () => [],
  _byEntity: new Map(),
  _facts: facts,
  formatFacts: (f) => f.map((x) => `• ${x.subject} ${x.predicate} ${x.object}`).join("\n"),
});
const mkTools = (convs, facts, calls) => {
  const t = new DCITools(mkStore(convs), null, null); // no semantic, no summarizer -> AE gate inert
  t.setFactIndex(mkSpyFactIndex(facts, calls));
  return t;
};
const conv = (id) => ({ session_id: id, user: "u", assistant: "a", date: "2026-11-01" });
const fact = () => ({
  subject: "Boss",
  predicate: "lives in",
  object: "Taipei",
  category: "personal",
  source: "session-1",
  ts: "2026-11-01T00:00:00Z",
});

describe("[W1115] T2-R fact candidate depth owns its own budget", () => {
  it("T2R-1: FACT_CANDIDATE_DEPTH is exported and equals the measured 50 (frozen curve: cat4 15/20@50, flat beyond)", () => {
    expect(typeof FACT_CANDIDATE_DEPTH).toBe("number");
    expect(FACT_CANDIDATE_DEPTH).toBe(50);
  });

  it("T2R-2: memory_search fact lane ranks to depth 50 even when max_results (render budget) is explicitly capped at 15", async () => {
    const calls = [];
    const tools = mkTools([conv("s1")], [fact()], calls);
    const out = await tools.executeTool("memory_search", { query: "where does Boss live", max_results: 15 });
    expect(out).toContain("RELEVANT FACTS"); // lane succeeded, facts rendered
    expect(calls.length).toBeGreaterThanOrEqual(1);
    expect(calls[0].n).toBe(FACT_CANDIDATE_DEPTH); // NOT the render budget 15
    expect(calls[0].n).not.toBe(15);
  });

  it("T2R-3: defaulted max_results also ranks to depth 50 (decoupling holds without explicit render budget)", async () => {
    const calls = [];
    const tools = mkTools([conv("s1")], [fact()], calls);
    await tools.executeTool("memory_search", { query: "where does Boss live" });
    expect(calls[0].n).toBe(FACT_CANDIDATE_DEPTH);
  });
});
