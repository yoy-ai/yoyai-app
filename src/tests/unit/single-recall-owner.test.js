// ══ [single-recall-owner] ONE memory search per turn ═════════════════════════
// Measured on main (2026-11-29 13:51): inside ONE agent._runInner run the turn
// paid TWO full memory searches of the SAME query text —
//   echo1  runMemoryRecall      (memory-recall.js      → searchMemories, adaptive 4/8/12)
//   echo2  getDciMemoryMsg      (dci-memory-inject.js  → getMemoryMessageForQuery, 15)
// measured 1.8 s + 1.0 s in a single turn. No LLM cost — pure latency/CPU
// duplication (grep + semantic + facts lanes run twice for the same string).
//
// Fix pinned here: ONE search per turn, issued by the recall pass at the DEEPER
// of the two budgets (DCI inject = 15). The DCI inject path CONSUMES that
// formatted result instead of issuing its own search. Both consumers keep their
// own budget, so neither path silently changes how many memories it sees:
//   • recall consumer  — still at most its adaptive limit (4 / 8 / 12)
//   • DCI inject       — still exactly 15
//
// The tests below run the REAL production call sites (memory-recall.js and
// dci-memory-inject.js) against the REAL memory-system methods
// (working-memory.searchMemories + index.getMemoryMessageForQuery) with only
// DCITools.search stubbed, so the counter measures the actual searches a turn
// would issue.
const path = require("path");

const REPO = path.join(__dirname, "..", "..");
const { DCIPureMemory } = require(path.join(REPO, "memory-dci-pure", "index.js"));
const { runMemoryRecall } = require(path.join(REPO, "runtime", "sdk", "memory-recall.js"));
const { getDciMemoryMsg } = require(path.join(REPO, "runtime", "sdk", "dci-memory-inject.js"));
const { DCI_INJECT_LIMIT, stashRecall, takeRecall } = require(
  path.join(REPO, "memory-dci-pure", "turn-recall-stash.js"),
);

const quietLog = { debug() {}, info() {}, warn() {}, error() {} };

// A query that the adaptive ladder scores as COMPLEX → recall budget 12
// (" and " matches _multiClause). Kept free of "?" so the ladder is stable.
const QUERY = "summarise the release notes and the incident timeline from yesterday";

// The real memory_search returns a formatted multi-line string; searchMemories
// turns it into one pseudo-result per line. Mirror that shape so the counts the
// consumers receive are measurable.
function rawFor(depth) {
  const lines = [];
  for (let i = 1; i <= depth; i++) lines.push("memory #" + i + " (search depth " + depth + ")");
  return lines.join("\n\n");
}

function makeMs(opts = {}) {
  const ms = Object.create(DCIPureMemory.prototype);
  ms.isDCI = opts.isDCI !== false;
  ms._log = quietLog;
  ms._searches = [];
  ms._tools = {
    search: async (q, limit) => {
      ms._searches.push({ query: q, limit });
      return rawFor(limit);
    },
  };
  return ms;
}

// ── G1: the whole point — one turn, one search ──────────────────────────────
describe("single-recall-owner", () => {
  it("G1: both echo paths in ONE turn issue exactly ONE memory search", async () => {
    const ms = makeMs();
    const agent = { memorySystem: ms };
    const _stageT = {};

    // echo1 — the recall arm (runs inside the recall Promise.all)
    const _results = await runMemoryRecall(agent, {
      text: QUERY,
      _isTrivial: false,
      _recallGate: { recall: true },
      _qaBench: false,
      _stageT,
    });

    // echo2 — the DCI inject path (agent-run-inner.js, after the recall arm)
    const _dciMsg = await getDciMemoryMsg(agent, QUERY, false, true);

    expect(ms._searches.length).toBe(1);
    expect(ms._searches[0].query).toBe(QUERY);
    // the one search must run at the DEEPER budget so neither consumer is short
    expect(ms._searches[0].limit).toBe(DCI_INJECT_LIMIT);

    // recall honesty: still at most the adaptive budget (12 for this query)
    expect(_results.length).toBe(12);
    // DCI honesty: still the full 15-deep message
    expect(_dciMsg).toBe(rawFor(DCI_INJECT_LIMIT));
  });

  // ── G2: recall consumer sees a PREFIX of the deeper result ────────────────
  it("G2: recall gets the first N of the 15-deep result, not a different search", async () => {
    const ms = makeMs();
    const agent = { memorySystem: ms };
    const _results = await runMemoryRecall(agent, {
      text: QUERY,
      _isTrivial: false,
      _recallGate: { recall: true },
      _qaBench: false,
      _stageT: {},
    });
    const _dciMsg = await getDciMemoryMsg(agent, QUERY, false, true);

    const deepLines = _dciMsg.split(/\n+/).filter((l) => l.trim().length > 3);
    expect(_results.length).toBe(12);
    for (let i = 0; i < _results.length; i++) {
      expect(_results[i].text).toBe(deepLines[i]);
    }
  });

  // ── G3: qa-bench suppression still suppresses RECALL only ─────────────────
  it("G3: qa-bench mode — recall suppressed, DCI still injected, still ONE search", async () => {
    const ms = makeMs();
    const agent = { memorySystem: ms };
    const _results = await runMemoryRecall(agent, {
      text: QUERY,
      _isTrivial: false,
      _recallGate: { recall: true },
      _qaBench: true,
      _stageT: {},
    });
    const _dciMsg = await getDciMemoryMsg(agent, QUERY, false, true);

    expect(_results).toBe(null);
    expect(_dciMsg).toBe(rawFor(DCI_INJECT_LIMIT));
    expect(ms._searches.length).toBe(1);
  });

  // ── G4: no over-injection — a deeper stash is never reused for a 15 ask ───
  it("G4: a stash built at a DEEPER budget is not reused for the 15-deep inject", async () => {
    const ms = makeMs();
    // e.g. MemoryKeeper asks for limit*3 = 20 → depth 20
    await ms.searchMemories(QUERY, { limit: 20 });
    const msg = await ms.getMemoryMessageForQuery(QUERY, DCI_INJECT_LIMIT);

    expect(msg).toBe(rawFor(DCI_INJECT_LIMIT)); // its own 15-deep answer
    expect(ms._searches.length).toBe(2); // honest fallback, no silent 20-item inject
  });

  // ── G5: the handoff is query-scoped ───────────────────────────────────────
  it("G5: a stash for a DIFFERENT query is never reused", async () => {
    const ms = makeMs();
    await ms.searchMemories(QUERY, { limit: 12 });
    const msg = await ms.getMemoryMessageForQuery(QUERY + " but different", DCI_INJECT_LIMIT);

    expect(msg).toBe(rawFor(DCI_INJECT_LIMIT));
    expect(ms._searches.length).toBe(2);
  });

  // ── G6: the handoff expires (a stale turn's result must not leak) ─────────
  it("G6: an expired stash is not reused", async () => {
    const ms = makeMs();
    stashRecall(ms, QUERY, rawFor(DCI_INJECT_LIMIT), DCI_INJECT_LIMIT);
    ms._turnRecallStash.at = Date.now() - 60 * 60 * 1000; // 1 h old
    expect(takeRecall(ms, QUERY, DCI_INJECT_LIMIT)).toBe(null);

    const msg = await ms.getMemoryMessageForQuery(QUERY, DCI_INJECT_LIMIT);
    expect(msg).toBe(rawFor(DCI_INJECT_LIMIT));
    expect(ms._searches.length).toBe(1); // had to search: no stale reuse
  });

  // ── G7: non-DCI memory systems keep the old single-echo behaviour ─────────
  it("G7: non-DCI memory system — recall unchanged, DCI inject is a no-op", async () => {
    const calls = [];
    const ms = {
      isDCI: false,
      searchMemories: async (q, opts) => {
        calls.push({ q, limit: opts.limit });
        return [{ id: "x", text: "one", title: "one", score: 1 }];
      },
    };
    const agent = { memorySystem: ms };
    const _results = await runMemoryRecall(agent, {
      text: QUERY,
      _isTrivial: false,
      _recallGate: { recall: true },
      _qaBench: false,
      _stageT: {},
    });
    const _dciMsg = await getDciMemoryMsg(agent, QUERY, false, true);

    expect(calls.length).toBe(1); // exactly the one recall search, on the ≤12 budget
    expect(calls[0].limit).toBe(12);
    expect(_results.length).toBe(1);
    expect(_dciMsg).toBe(null);
  });

  // ── G8: trivial / gated turns still cost ZERO searches ────────────────────
  it("G8: trivial or gate-closed turns issue no search at all", async () => {
    const ms = makeMs();
    const agent = { memorySystem: ms };
    await runMemoryRecall(agent, {
      text: "ok",
      _isTrivial: true,
      _recallGate: { recall: true },
      _qaBench: false,
      _stageT: {},
    });
    await getDciMemoryMsg(agent, "ok", true, true);
    expect(ms._searches.length).toBe(0);
  });
});
