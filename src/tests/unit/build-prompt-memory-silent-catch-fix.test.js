/**
 * Pin test — buildPromptMemoryPackage silent-catch fixes (2026-11-09, Bible §5).
 *
 * WHY (audited 2026-11-09): the canonical memory injection path (main.js:2272,
 * runs on EVERY message) had three silently-swallowed stages — search, factIndex
 * search, store.getRecent. A persistent failure quietly zeroed the memory in
 * every prompt, with zero signal to anyone.
 *
 * This test pins:
 *   1. A stage failure warns ONCE per persistent outage (not per message).
 *   2. A DIFFERENT error message re-warns (the outage changed character).
 *   3. Recovery re-arms the warn — the same failure after a success warns again.
 *   4. Fail-open: a dead stage never poisons the healthy stages' output.
 *   5. Happy path emits ZERO warns (no log spam).
 */

const { DCIPureMemory } = require("../../memory-dci-pure/index.js");

function makeMemoryDouble(overrides = {}) {
  const memory = Object.create(DCIPureMemory.prototype);
  memory.search = overrides.search || (async () => "mem");
  memory._factIndex = overrides._factIndex || { search: () => [{ fact: "f1" }] };
  memory._store = overrides._store || { getRecent: async () => [] };
  const warns = [];
  memory._log = { warn: (m) => warns.push(String(m)) };
  // warnHits is the single owner of the "which stage warned" scan — every
  // assertion asks the double instead of re-spelling warns.filter(...includes).
  return { memory, warns, warnHits: (marker) => warns.filter((w) => w.includes(marker)) };
}

describe("buildPromptMemoryPackage silent-catch fix (index.js)", () => {
  it("warns ONCE per persistent outage — repeated failures do not spam", async () => {
    const boom = Object.assign(new Error("corpus unreadable"), {});
    const { memory, warnHits } = makeMemoryDouble({
      search: async () => {
        throw boom;
      },
    });
    await memory.buildPromptMemoryPackage("q");
    await memory.buildPromptMemoryPackage("q");
    await memory.buildPromptMemoryPackage("q");
    const hits = warnHits("search failed");
    expect(hits).toHaveLength(1); // once per persistent outage, not per message
  });

  it("a DIFFERENT error message re-warns (outage changed character)", async () => {
    let err = new Error("disk error");
    const { memory, warnHits } = makeMemoryDouble({
      search: async () => {
        throw err;
      },
    });
    await memory.buildPromptMemoryPackage("q");
    err = new Error("index locked"); // same stage, new failure mode
    memory.search = async () => {
      throw err;
    };
    await memory.buildPromptMemoryPackage("q");
    const hits = warnHits("search failed");
    expect(hits).toHaveLength(2);
    expect(hits[0]).toContain("disk error");
    expect(hits[1]).toContain("index locked");
  });

  it("recovery re-arms the warn — same failure after a success warns again", async () => {
    let failing = true;
    const { memory, warnHits } = makeMemoryDouble({
      search: async () => {
        if (failing) throw new Error("flaky");
        return "mem";
      },
    });
    await memory.buildPromptMemoryPackage("q"); // fail → warn
    failing = false;
    await memory.buildPromptMemoryPackage("q"); // recover → re-arm, no warn
    failing = true;
    await memory.buildPromptMemoryPackage("q"); // same failure again → warn again
    const hits = warnHits("search failed");
    expect(hits).toHaveLength(2);
  });

  it("fail-open: a dead search stage never poisons facts/recent stages", async () => {
    const { memory, warnHits } = makeMemoryDouble({
      search: async () => {
        throw new Error("search dead");
      },
      _store: { getRecent: async () => [{ session_id: "s9", date: "2026-11-09", turns: [{ user: "hello there" }] }] },
    });
    const r = await memory.buildPromptMemoryPackage("q");
    expect(r.facts).toEqual([{ fact: "f1" }]); // factIndex stage survived
    expect(r.memoryContext).toContain("hello there"); // recent stage survived
    expect(r.memoryContext).not.toContain("Relevant Memories"); // dead stage absent
    expect(warnHits("search failed")).toHaveLength(1);
  });

  it("happy path emits ZERO warns (no log spam)", async () => {
    const { memory, warns } = makeMemoryDouble();
    const r = await memory.buildPromptMemoryPackage("q");
    expect(r.memoryContext).toContain("mem");
    expect(warns).toHaveLength(0);
  });

  it("getRecent stage failure warns once and fail-opens (same family)", async () => {
    const { memory, warnHits } = makeMemoryDouble({
      _store: {
        getRecent: async () => {
          throw new Error("store locked");
        },
      },
    });
    const r = await memory.buildPromptMemoryPackage("q");
    expect(r.memoryContext).toContain("mem"); // search stage survived
    expect(warnHits("getRecent failed")).toHaveLength(1);
  });
});
