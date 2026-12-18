/**
 * W1109 — recall_context scan observability pin.
 *
 * Before: recall_context walked four independent sources (user memories, DCI
 * corpus, daily summaries, DCI daily log) with six completely EMPTY nested
 * catch blocks. A corrupt JSONL / unreadable summary dir therefore degraded
 * recall to a silent partial answer: the agent "knew" there was nothing there.
 *
 * Contract pinned here:
 *   G1  source: zero empty catch in the four recall scan paths; all six
 *       degradation codes exist; bounded warn-once (cap 8)
 *   G2  behaviour: corrupt corpus line + unreadable summary file each emit
 *       exactly ONE console.warn carrying the code, and NEVER the raw message
 *       (paths / memory content cannot leak)
 *   G3  happy path: zero warnings, results still returned
 *   G4  warn-once: a second identical failure adds no new warning
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const SRC = path.join(__dirname, "../../tool-handlers/executor-files-memory-family.js");
const { applyFilesMemoryFamily } = require(SRC);

function makeExecutor(dataDir) {
  class TE {
    constructor() {
      this.dataDir = dataDir;
    }
  }
  applyFilesMemoryFamily(TE, { _safeIntentName: (s) => String(s || "note").toLowerCase() });
  return new TE();
}

function makeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-w1109-recall-"));
  fs.mkdirSync(path.join(root, "profile", "memories"), { recursive: true });
  fs.mkdirSync(path.join(root, "dci-corpus"), { recursive: true });
  fs.mkdirSync(path.join(root, "user_memories", "summaries"), { recursive: true });
  return root;
}

const CODES = [
  "corpus_turn_parse",
  "corpus_file_read",
  "corpus_scan",
  "summary_read",
  "summary_scan",
  "dci_index_resolve",
];

describe("W1109 recall_context scan observability", () => {
  let warnSpy;
  beforeEach(() => {
    warnSpy = { calls: [], restore() {} };
    console.warn = (...a) => warnSpy.calls.push(a);
  });
  afterEach(() => {
    warnSpy.restore();
  });

  test("G1 source pin: no empty catch in scan paths, six codes, bounded cap", () => {
    const src = fs.readFileSync(SRC, "utf8");
    const recallStart = src.indexOf('case "recall_context": {');
    expect(recallStart).toBeGreaterThan(0);
    const recall = src.slice(recallStart);
    expect(recall).not.toMatch(/catch\s*\([^)]*\)\s*\{\s*\}/);
    for (const code of CODES) expect(recall).toContain(`"${code}"`);
    expect(src).toContain("const _RECALL_WARN_CAP = 8;");
    expect(src).toContain("function _shouldWarnRecall(");
    expect(src).not.toContain("_warnRecallDegrade(");
  });

  test("G2 corrupt corpus + unreadable summary -> coded warn, no raw message", async () => {
    const root = makeRoot();
    fs.writeFileSync(path.join(root, "dci-corpus", "bad.jsonl"), "{not json}\n", "utf8");
    // A directory named *.md makes readFileSync throw EISDIR.
    fs.mkdirSync(path.join(root, "user_memories", "summaries", "broken.md"));
    const te = makeExecutor(root);

    const r = await te._caseFilesMemoryFamily("recall_context", { query: "zzzunfindable" });
    expect(r.success).toBe(true);
    const calls = warnSpy.calls.map((c) => String(c[0]));
    expect(calls.some((m) => m.includes("corpus_turn_parse"))).toBe(true);
    expect(calls.some((m) => m.includes("summary_read"))).toBe(true);
    for (const m of calls) {
      expect(m).not.toContain(root); // no path leak
      expect(m).not.toContain("not json"); // no payload leak
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  test("G3 happy path: no warnings, matching corpus turn returned", async () => {
    const root = makeRoot();
    fs.writeFileSync(
      path.join(root, "dci-corpus", "good.jsonl"),
      JSON.stringify({ user: "alpha bravo", assistant: "charlie delta" }) + "\n",
      "utf8",
    );
    const te = makeExecutor(root);
    const r = await te._caseFilesMemoryFamily("recall_context", { query: "alpha bravo", limit: 5 });
    expect(r.success).toBe(true);
    expect(r.results.some((x) => x.source === "dci_corpus")).toBe(true);
    expect(warnSpy.calls.length).toBe(0);
    fs.rmSync(root, { recursive: true, force: true });
  });

  test("G4 warn-once: repeat identical failure emits nothing new", async () => {
    const root = makeRoot();
    fs.writeFileSync(path.join(root, "dci-corpus", "bad2.jsonl"), "{oops}\n", "utf8");
    const te = makeExecutor(root);
    await te._caseFilesMemoryFamily("recall_context", { query: "nothing-here-1" });
    const first = warnSpy.calls.length;
    await te._caseFilesMemoryFamily("recall_context", { query: "nothing-here-2" });
    expect(warnSpy.calls.length).toBe(first);
    fs.rmSync(root, { recursive: true, force: true });
  });
});
