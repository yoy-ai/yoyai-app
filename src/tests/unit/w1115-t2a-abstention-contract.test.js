// ══ [W1115] T2-A cat-5 abstention contract — unit pin for PR #3020 ════════
// Bug pinned here (queue 2026-11-15, score 3.6):
//   PR #3020 shipped the cat-5 abstention contract in
//   src/memory-dci-pure/tools.js with NO unit test — the only proof was the
//   frozen-sample eval (evals/t2a-cat5-contract-probe.js, cat5 0/60 -> 60/60).
//   This file pins the CONTRACT at unit level so a refactor that silently
//   drops the refusal instruction from tools.js turns the suite RED:
//     (1) empty fact base -> memory_search returns the explicit no-record
//         refusal contract
//     (2) >= 1 verified fact -> answer path is NOT refused (Nov-4
//         over-refusal lesson: Cat1 must answer when evidence exists)
//     (3) the contract appears exactly ONCE per call (single owner text,
//         not one per internal search hop) — on repeated calls on the same
//         instance and on the direct search() API alike
//     (4) thin branch (snippets present, ZERO verified facts) — the
//         measured cat-5 failure path (47/47 adversarial questions) — must
//         still carry the contract
const { DCITools } = require("../../../src/memory-dci-pure/tools");

const CONTRACT_MARK = "ABSTENTION CONTRACT";
// Deleting this exact instruction from tools.js must make this suite fail.
const REFUSAL_TEXT = 'refuse explicitly: "I don\'t have any record of that."';

const mkStore = (convs) => ({ grep: async () => convs });
const mkFactIndex = (facts) => ({
  search: () => facts,
  count: () => facts.length,
  getSessionFacts: () => facts,
  formatFacts: (f) => f.map((x) => `• ${x.subject} ${x.predicate} ${x.object}`).join("\n"),
});
const mkTools = (convs, facts) => {
  const t = new DCITools(mkStore(convs), null, null); // no semantic, no summarizer -> AE/J1 outer paths stay inert
  t.setFactIndex(mkFactIndex(facts));
  return t;
};
const conv = (id) => ({
  session_id: id,
  user: "filler user turn text",
  assistant: "filler assistant turn text",
  date: "2026-11-01",
});
const fact = () => ({
  subject: "Boss",
  predicate: "lives in",
  object: "Taipei",
  category: "personal",
  source: "session-1",
  ts: "2026-11-01T00:00:00Z",
});
const count = (hay, needle) => String(hay).split(needle).length - 1;

describe("[W1115] T2-A cat-5 abstention contract (PR #3020 pin)", () => {
  it("W1115-1: empty fact base -> explicit no-record refusal contract", async () => {
    const tools = mkTools([], []);
    const out = await tools.executeTool("memory_search", { query: "where did the cat migrate last winter" });
    expect(typeof out).toBe("string");
    expect(out).toContain(CONTRACT_MARK);
    expect(out).toContain(REFUSAL_TEXT);
    expect(out).toContain("Do NOT guess");
    expect(out).toContain("No conversations or facts found");
  });

  it("W1115-2: at least one verified fact -> answer path NOT refused", async () => {
    const tools = mkTools([conv("s1")], [fact()]);
    const out = await tools.executeTool("memory_search", { query: "where does Boss live" });
    expect(out).not.toContain(CONTRACT_MARK);
    expect(out).not.toContain(REFUSAL_TEXT);
    expect(out).toContain("RELEVANT FACTS"); // evidence surfaced -> model may answer
  });

  it("W1115-3: contract appears exactly ONCE per call, and direct search() API inherits the same owner text", async () => {
    const tools = mkTools([], []);
    const q = "unanswerable adversarial question xyzzy";
    const out1 = await tools.executeTool("memory_search", { query: q });
    expect(count(out1, CONTRACT_MARK)).toBe(1);
    const out2 = await tools.executeTool("memory_search", { query: q }); // same instance, second call
    expect(count(out2, CONTRACT_MARK)).toBe(1);
    const direct = await tools.search(q); // direct API -> same single owner
    expect(count(direct, CONTRACT_MARK)).toBe(1);
    expect(direct).toContain(REFUSAL_TEXT);
  });

  it("W1115-4: thin branch — snippets but ZERO verified facts -> contract still applied exactly once", async () => {
    const tools = mkTools([conv("s1"), conv("s2")], []);
    const out = await tools.executeTool("memory_search", { query: "anything at all" });
    expect(out).toContain(CONTRACT_MARK);
    expect(count(out, CONTRACT_MARK)).toBe(1);
    expect(out).not.toContain("No conversations or facts found"); // snippets WERE found; refusal is conditional, not blanket
  });
});
