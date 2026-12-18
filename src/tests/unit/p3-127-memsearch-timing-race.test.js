// P3-127 — [2026-10-31] memory_search: overlapping calls lost their results.
//
// Per-step timings lived on the INSTANCE (`this._stepTimings`) and were nulled at
// the end of every search. Two overlapping memory_search calls — a scheduled-task
// turn and a live Boss turn, which is normal on Eric — raced: the finished call set
// `this._stepTimings = null` while the other was still awaiting grep/semantic, so
// the next `this._stepTimings.tN = Date.now()` threw
// "Cannot set properties of null (setting 'tN')". executeTool's catch turned that
// into "Search error: … Try different keywords", i.e. the whole (often 50s) search
// result — facts, snippets, KB previews — was dropped and the agent re-searched
// blindly. Live evidence on the fleet 2026-10-31: 223 throws across 4 agents
// (Eric 203, HugoDay 9, GraceRoy 8, Fay 3).
//
// Fix: timings are a per-call local object; the instance keeps no search state.
// Pin: no instance-level timing writes may come back, and concurrent searches
// must ALL return real results.
//
// Ordering: this pin used to sequence the race with a fixed 2ms pause plus a
// per-query delay table, so the interleave was "about right" rather than exact and
// the delays were the file's entire debt score. A gate below is a promise the test
// opens by hand: each search parks on a known statement, so the interleave is exact
// and no timer decides the schedule.
"use strict";
// test/expect are provided by the vitest runner (house style — see r63 pins)

const fs = require("fs");
const path = require("path");
const { DCITools } = require("../../memory-dci-pure/tools");

const FILE = path.resolve(__dirname, "../../memory-dci-pure/tools.js");
const src = fs.readFileSync(FILE, "utf8");
// Prose in the fix's own comments quotes the old buggy line — strip comments
// before asserting on code.
const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

// A hand-opened gate: `arrived` fires when a search reaches the gate, `opened` is
// what that search awaits. The test therefore controls exactly where each call
// pauses, instead of racing it with a delay.
function makeGate() {
  let open;
  let arrive;
  const opened = new Promise((r) => {
    open = r;
  });
  const arrived = new Promise((r) => {
    arrive = r;
  });
  return { opened, arrived, open: () => open(), arrive: () => arrive() };
}

function makeHarness() {
  const gates = new Map();
  const gate = (kind, query) => {
    const key = kind + ":" + query;
    if (!gates.has(key)) gates.set(key, makeGate());
    return gates.get(key);
  };
  const park = async (kind, query) => {
    const g = gate(kind, query);
    g.arrive();
    await g.opened;
  };

  const store = {
    grep: async (query) => {
      await park("grep", query);
      return [
        {
          session_id: "sess-" + query,
          date: "2026-10-31T00:00:00.000Z",
          relativeTime: "today",
          user: "user asked about " + query,
          assistant: "assistant answered " + query,
          score: 2,
          keywordScore: 2,
          recencyBoost: 0,
        },
      ];
    },
    getSession: async () => null,
  };
  const semantic = {
    search: async (query) => {
      await park("semantic", query);
      return [];
    },
  };

  const tools = new DCITools(store, semantic, null);
  // Keep formatting out of the test's critical path — this test is about the
  // timing bookkeeping, not about snippet rendering.
  tools._formatUnifiedResults = async (merged) => "FORMATTED " + merged.map((m) => m.session_id).join(",");
  return { tools, gate };
}

test("P3-127: two overlapping memory_search calls both keep their results", async () => {
  const { tools, gate } = makeHarness();

  const fastP = tools.executeTool("memory_search", { query: "fast", max_results: 3 });
  const slowP = tools.executeTool("memory_search", { query: "slow", max_results: 3 });

  // Both calls are parked on their own grep step, each with its own timing object
  // installed — precisely the state the race used to destroy.
  await gate("grep", "fast").arrived;
  await gate("grep", "slow").arrived;

  // Let 'slow' reach its semantic step and park there, mid-await.
  gate("grep", "slow").open();
  await gate("semantic", "slow").arrived;

  // 'fast' now runs to completion while 'slow' is still awaiting semantic: the
  // exact interleave that used to null the other call's timing object.
  gate("grep", "fast").open();
  gate("semantic", "fast").open();

  const fastRes = await fastP;
  expect(typeof fastRes).toBe("string");
  expect(fastRes).not.toMatch(/^Search error:/);
  expect(fastRes).toContain("FORMATTED sess-fast");

  gate("semantic", "slow").open();
  const slowRes = await slowP;
  expect(typeof slowRes).toBe("string");
  expect(slowRes).not.toMatch(/^Search error:/);
  expect(slowRes).toContain("FORMATTED sess-slow");
});

test("P3-127: three overlapping searches (scheduled burst) all survive", async () => {
  const { tools, gate } = makeHarness();
  const labels = ["a", "b", "c"];

  const pending = labels.map((q) => tools.executeTool("memory_search", { query: q, max_results: 3 }));
  for (const q of labels) await gate("grep", q).arrived;

  // Enter the semantic steps in one order and release them in another, so all
  // three calls overlap while every transition stays deterministic.
  for (const q of ["b", "c", "a"]) {
    gate("grep", q).open();
    await gate("semantic", q).arrived;
  }
  for (const q of ["c", "a", "b"]) gate("semantic", q).open();

  const results = await Promise.all(pending);
  results.forEach((res, i) => {
    const label = labels[i];
    expect(typeof res).toBe("string");
    expect(res).not.toMatch(/^Search error:/);
    expect(res).toContain("FORMATTED sess-" + label);
  });
});

test("P3-127: memory_search keeps no per-call timing state on the instance", () => {
  // No instance-level timing object may come back: that is precisely what let one
  // call destroy another's results.
  expect(code).not.toContain("this._stepTimings");
  expect((code.match(/stepT\.t5 = Date\.now\(\);/g) || []).length).toBe(1);
  // …and the step log still reports every stage (same signal, per call).
  //
  // [2026-11-15 re-anchor] T2-E replaced the literal push("stage", …) calls with a
  // generic loop: lane completion stamps print as `k + "_at="` (offsets from t0,
  // because concurrent lanes make deltas negative), true durations print as
  // `k + "="`, and one `total=` gates the threshold. The invariant is unchanged —
  // every stage is still reported per call — so the assertion moves to the new
  // mechanism rather than being dropped.
  expect(code).toContain('k + "_at="');
  expect(code).toContain('k + "="');
  expect(code).toContain('"total="');
  // the lane table must still name every retrieval lane and the two tail stages
  for (const stage of ["grep", "semantic", "facts", "format", "kb"]) {
    expect(code).toContain('"' + stage + '"');
  }
});
