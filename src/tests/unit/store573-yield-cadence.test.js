// [beat-1795] Regression pin for the Node fallback scan's event-loop yield cadence.
//
// _nodeSearchAsync said "Yield to event loop every 10 files" but tested
// `results.length % 10 === 0`, and `results` holds ONE entry per SESSION — appended
// only when a turn's score > 0. So the cadence keyed off HIT count, not FILE count:
//   * a corpus with few matches never reached 10 hits, so after the first hit the
//     modulo was never 0 again and the rest of the read+parse+score loop ran in a
//     single macrotask (no yield at all);
//   * before any hit landed, results.length was 0 and 0 % 10 === 0, so it yielded
//     after every one of those files — setImmediate-per-file, the opposite problem.
// The cadence now counts files ATTEMPTED, skipped/unreadable ones included.

const fs = require("fs");
const os = require("os");
const path = require("path");

const { DCIStore } = require("../../memory-dci-pure/store.js");

async function makeStore(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `beat1795-${tag}-`));
  const store = new DCIStore(dir);
  await store.init();
  store._log = { info() {}, debug() {}, warn() {}, error() {} };
  return store;
}

function countingSetImmediate() {
  const real = globalThis.setImmediate;
  const state = { yields: 0 };
  globalThis.setImmediate = (fn, ...args) => {
    state.yields += 1;
    return real(fn, ...args);
  };
  state.restore = () => {
    globalThis.setImmediate = real;
  };
  return state;
}

describe("beat-1795 _nodeSearchAsync event-loop yield cadence", () => {
  it("yields every 10 files attempted when the hit count never reaches 10", async () => {
    const store = await makeStore("cadence");
    const corpus = store._corpusDir;
    fs.mkdirSync(corpus, { recursive: true });

    // 25 corpus files, only #7 matches. results.length therefore ends at 1, so the
    // old `results.length % 10` never fired again after the first hit.
    for (let i = 1; i <= 25; i++) {
      const turn =
        i === 7
          ? { user: "needle in here", assistant: "found it", date: "2026-11-19T00:00:00.000Z" }
          : { user: `filler number ${i}`, assistant: "nothing", date: "2026-11-19T00:00:00.000Z" };
      fs.writeFileSync(path.join(corpus, `s${String(i).padStart(2, "0")}.jsonl`), JSON.stringify(turn) + "\n");
    }

    const counter = countingSetImmediate();
    let hits;
    try {
      hits = await store._nodeSearchAsync("needle");
    } finally {
      counter.restore();
    }

    expect(hits.length).toBe(1); // exactly one session matched
    expect(counter.yields).toBe(2); // 25 files attempted -> yields at 10 and 20
  });

  it("still advances the cadence across files that fail to read", async () => {
    const store = await makeStore("skipped");
    const corpus = store._corpusDir;
    fs.mkdirSync(corpus, { recursive: true });

    // 10 entries that look like corpus files but are DIRECTORIES -> readFile EISDIR,
    // so every one takes the catch branch and results stays empty. A cadence counted
    // off hits would yield 10 times here (0 % 10 === 0 after each); counted off files
    // attempted it yields exactly once, at file 10.
    for (let i = 1; i <= 10; i++) {
      fs.mkdirSync(path.join(corpus, `d${String(i).padStart(2, "0")}.jsonl`));
    }

    const counter = countingSetImmediate();
    let hits;
    try {
      hits = await store._nodeSearchAsync("needle");
    } finally {
      counter.restore();
    }

    expect(hits).toEqual([]); // nothing readable -> no hits, but no abort either
    expect(counter.yields).toBe(1); // one yield, at file 10 — skipped files still count
  });
});
