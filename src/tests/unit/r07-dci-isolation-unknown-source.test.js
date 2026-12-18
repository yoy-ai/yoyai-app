/**
 * R07 — DCI deferred items: three-in-one E2E (synthetic data only)
 *
 * 1. AGENT ISOLATION E2E — two real corpus dirs (two agents). Each FactIndex
 *    loads ONLY from its own dataDir. Agent A can never recall Agent B's facts.
 *    (Topic-level search inside ONE agent is cross-session BY DESIGN — memory
 *    must recall across topics; that's what found the "AI Provider blackhole"
 *    messages. Isolation guarantee is at the AGENT/dataDir boundary.)
 *
 * 2. 「未知不補作」 GOLD SET — querying for something that was never said
 *    must return NO facts (IDF coverage gate), so the LLM is never fed
 *    fabricated-memory fodder on unknown questions.
 *
 * 3. SOURCE TRACEBACK — recalled facts display their origin sessionId
 *    (formatFacts 〔src: ...〕), completing the source-check chain.
 */
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");
const { FactIndex } = require("../../memory-dci-pure/fact-extractor.js");

function tmpCorpusDir(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r07-dci-" + name + "-"));
  fs.mkdirSync(path.join(dir, "dci-corpus"), { recursive: true });
  return dir;
}

function writeFactsFile(corpusDir, sessionId, facts, sessionDate) {
  fs.writeFileSync(path.join(corpusDir, sessionId + ".facts.json"), JSON.stringify({ sessionDate, facts }));
}

// ── Build two isolated agents (real dirs, real files, real load()) ──────────
const DIR_A = tmpCorpusDir("agentA");
const DIR_B = tmpCorpusDir("agentB");

writeFactsFile(
  path.join(DIR_A, "dci-corpus"),
  "telegram-2026-09-01",
  [
    { subject: "Andy", predicate: "lives in", object: "Sydney", category: "personal", date: "2026-09-01" },
    {
      subject: "Liteco",
      predicate: "is building",
      object: "Porter Street project",
      category: "work_project",
      date: "2026-09-02",
    },
  ],
  "2026-09-01",
);

writeFactsFile(
  path.join(DIR_B, "dci-corpus"),
  "desktop-2026-09-03",
  [
    { subject: "Grace", predicate: "manages", object: "Mac mini 2", category: "work_project", date: "2026-09-03" },
    { subject: "Hugo", predicate: "runs on", object: "port 9262", category: "work_project", date: "2026-09-03" },
  ],
  "2026-09-03",
);

describe("R07 deferred — agent isolation / unknown-no-fabrication / source traceback", () => {
  const idxA = new FactIndex(DIR_A);
  const idxB = new FactIndex(DIR_B);

  beforeAll(async () => {
    await idxA.load();
    await idxB.load();
  });

  // ── 1. Agent isolation ────────────────────────────────────────────────────
  test("AGENT-ISO-1: agent A loads ONLY its own facts (2, not 4)", () => {
    expect(idxA._facts.length).toBe(2);
    expect(idxB._facts.length).toBe(2);
  });

  test("AGENT-ISO-2: agent A cannot recall agent B's facts (Grace/Hugo invisible)", () => {
    const hits = idxA.search("Grace Hugo Mac mini");
    const subjects = hits.map((f) => f.subject);
    expect(subjects).not.toContain("Grace");
    expect(subjects).not.toContain("Hugo");
  });

  test("AGENT-ISO-3: agent B cannot recall agent A's facts (Andy/Liteco invisible)", () => {
    const hits = idxB.search("Andy lives Sydney Liteco Porter Street");
    const subjects = hits.map((f) => f.subject);
    expect(subjects).not.toContain("Andy");
    expect(subjects).not.toContain("Liteco");
  });

  test("AGENT-ISO-4: correct agent still recalls its own facts", () => {
    const hits = idxA.search("Where does Andy live");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].subject).toBe("Andy");
  });

  // ── 2. Unknown → no fabrication (IDF coverage gate) ────────────────────────
  test("UNKNOWN-1: query for never-said topic returns ZERO facts (no fabricated memory)", () => {
    const hits = idxA.search("quantum entanglement superconductivity");
    expect(hits.length).toBe(0);
  });

  test("UNKNOWN-2: unrelated common-word query returns ZERO facts (no glue injection)", () => {
    // Common words that appear in NO fact — coverage gate must reject all
    const hits = idxA.search("the weather forecast temperature rainfall");
    expect(hits.length).toBe(0);
  });

  // ── 3. Source traceback ────────────────────────────────────────────────────
  test("SRC-1: formatFacts shows origin sessionId 〔src: ...〕", () => {
    const hits = idxA.search("Where does Andy live");
    expect(hits.length).toBeGreaterThan(0);
    const text = idxA.formatFacts(hits);
    expect(text).toContain("〔src: telegram-2026-09-01〕");
  });

  test("SRC-2: every recalled fact carries sessionId for traceback", () => {
    const hits = idxA.search("Porter Street");
    expect(hits.length).toBeGreaterThan(0);
    for (const f of hits) expect(f.sessionId).toBeTruthy();
  });

  afterAll(() => {
    for (const d of [DIR_A, DIR_B]) fs.rmSync(d, { recursive: true, force: true });
  });
});
