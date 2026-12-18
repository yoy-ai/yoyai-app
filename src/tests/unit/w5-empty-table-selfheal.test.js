/**
 * [W5 2026-11-03] Empty vector table must self-heal on legacy machines.
 *
 * Live incident: `setApiKey()` only backfilled when `wasNull` was true (key
 * unset → set) AND `isReady()` was true. Two ways that lost data silently:
 *
 *   1. Machines configured BEFORE the backfill feature existed never see
 *      `wasNull` again — Fay held 2,782 real corpus files against a 0-row
 *      vector table, Grace/Hugo/Brian held 0. Forecast: "memory never works".
 *   2. `isReady()` is false whenever the local embedder child is spun down
 *      (IDLE_SPIN_DOWN_MS frees ~1.3GB). So even a first-time key set could
 *      be skipped on an idle machine — the FOURTH instance of this bug class
 *      (store write path, rebuild(), deferred call, this trigger).
 *
 * Pinned behaviour:
 *   1. vectors > 0                → NO rebuild (idempotent across restarts)
 *   2. vectors == 0 + corpus>0    → rebuild exactly once
 *   3. vectors == 0 + corpus==0   → NO rebuild (nothing to recover)
 *   4. index handle not open yet  → retry, then rebuild once it opens
 *   5. never throws into the caller (self-heal is non-critical)
 *
 * Every precondition below has ONE owner (see ALREADY_SET_KEY / emptyTable /
 * expectNoHeal / expectHealedOnce / expectHealFailedOnce) because a hand-copied
 * precondition is how this bug class got shipped four times: the copies drift,
 * and the drifted copy still goes green while asserting a branch nobody cares
 * about.
 *
 * [DEBT 2026-11-14] Both wall-clock waits are gone. The heal used to be pinned
 * by a 250ms settle window plus a 25ms poll loop, i.e. "is it done yet?" asked
 * on a timer: a guess that fails on a loaded machine and that asserted the same
 * absence over three different durations. The chain's own control flow is the
 * clock — `_scheduleEmptyTableSelfHeal()` calls `getStats()` once before the
 * decision and once more only AFTER `rebuild()`, and its last statement on the
 * error path is the bounded `Self-heal failed` warn. Call counts and that warn
 * are terminal events, so the helpers below await them instead of sleeping.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { DCIPureMemory } = require("../../memory-dci-pure");
const { getPath } = require("../../runtime/paths");

/**
 * The ONE key value for every "set a key that is already set" proof.
 * It is load-bearing — `wasNull === false` is what routes the call past the old
 * `wasNull` gate — so a single drifted copy would test the key-unset branch
 * instead of the bug under test, and still pass.
 */
const ALREADY_SET_KEY = "already-set-key";

/**
 * ONE owner for "hand the chain back to the event loop, once".
 *
 * NOT a delay: a turn boundary. The decision path after `await getStats()`
 * resolves is synchronous (fs.existsSync / readdirSync → return or rebuild), so
 * draining microtasks is enough to know the chain has committed. One turn is a
 * correctness statement about ordering; 250ms was a guess about speed.
 */
const turn = () => new Promise((resolve) => setImmediate(resolve));

/**
 * ONE owner for "this stub has been invoked at least N times" — so no test has
 * to poll for progress. `hit()` is called by the stub; `atLeast(n)` resolves
 * immediately if the count is already there (no missed-signal race).
 */
function calledAtLeast() {
  const waiters = [];
  const messages = [];
  let count = 0;
  return {
    messages,
    get count() {
      return count;
    },
    hit(message) {
      count += 1;
      if (message !== undefined) messages.push(String(message));
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        if (count >= waiters[i].n) {
          waiters[i].resolve();
          waiters.splice(i, 1);
        }
      }
    },
    atLeast(n) {
      if (count >= n) return Promise.resolve();
      return new Promise((resolve) => waiters.push({ n, resolve }));
    },
  };
}

/** Build an instance WITHOUT running the heavy constructor / opening DBs. */
function makeMemory({ vectors, rebuildImpl, isIndexOpenImpl, dataDir = null }) {
  const obj = Object.create(DCIPureMemory.prototype);

  // The heal chain's progress, recorded by the stubs below. Production awaits
  // getStats() twice on the happy path (pre-decision, post-rebuild) and warns
  // once on the error path — those are the only terminal events there are.
  const heal = { stats: calledAtLeast(), warns: calledAtLeast() };

  obj._dataDir = dataDir;
  obj._log = {
    info() {},
    debug() {},
    error() {},
    warn(message) {
      heal.warns.hit(message);
    },
  };
  obj._agent = null;
  obj._summarizer = null;
  obj._heal = heal;
  obj._apiKey = ALREADY_SET_KEY; // crucially NOT null → old code never fired
  obj._semantic = {
    rebuildCalls: [],
    setApiKey() {},
    isIndexOpen: isIndexOpenImpl || (() => true),
    getStats: async () => {
      heal.stats.hit();
      return { vectors: typeof vectors === "function" ? vectors() : vectors };
    },
    rebuild: async (dir) => {
      obj._semantic.rebuildCalls.push(dir);
      if (rebuildImpl) return rebuildImpl(dir);
      return undefined; // real rebuild() returns nothing
    },
  };
  return obj;
}

/**
 * ONE owner for "an EMPTY vector table pointed at this data dir".
 * `vectors: 0` is the entire trigger for the bug, so it is spelled once.
 */
function emptyTable(dataDir, overrides = {}) {
  return makeMemory({ vectors: 0, dataDir, ...overrides });
}

/** ONE owner for "the heal must NOT fire": absence proven at the decision point. */
async function expectNoHeal(mem) {
  await mem._heal.stats.atLeast(1); // getStats() #1 == the chain reached its decision
  await turn(); // let the synchronous decision tail commit
  expect(mem._semantic.rebuildCalls).toHaveLength(0);
}

/**
 * ONE owner for "the heal fired EXACTLY once".
 * getStats() #2 is only reachable AFTER `await rebuild(corpusDir)` returns, so
 * waiting for it proves both the fire and the "does not retry" half — with no
 * settle window to widen.
 */
async function expectHealedOnce(mem, { dir } = {}) {
  await mem._heal.stats.atLeast(2);
  await turn();
  const calls = mem._semantic.rebuildCalls;
  expect(calls).toHaveLength(1);
  if (dir !== undefined) expect(calls[0]).toBe(dir);
  return calls;
}

/**
 * ONE owner for "the heal failed LOUDLY and did not retry".
 * A throwing rebuild never reaches getStats() #2, so the chain's bounded
 * `Self-heal failed (...)` warn IS its terminal event — and asserting it also
 * pins that the failure is logged rather than swallowed.
 */
async function expectHealFailedOnce(mem) {
  await mem._heal.warns.atLeast(1);
  await turn();
  expect(mem._semantic.rebuildCalls).toHaveLength(1);
  expect(mem._heal.warns.messages[0]).toMatch(/Self-heal failed/);
}

describe("W5 — empty-table self-heal backfill", () => {
  let tmpDir = "";

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "w5-selfheal-"));
  });

  afterEach(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (e) {
      // Bounded: a leaked tmp tree must be visible in CI, never swallowed.
      console.warn(`[w5] tmp teardown failed path=${tmpDir} err=${String(e && e.message).slice(0, 200)}`);
    }
  });

  /** Create a corpus dir with N jsonl files where the real code will look. */
  function seedCorpus(count) {
    const corpusDir = getPath("dciCorpus", tmpDir);
    fs.mkdirSync(corpusDir, { recursive: true });
    for (let i = 0; i < count; i += 1) {
      fs.writeFileSync(path.join(corpusDir, `s${i}.jsonl`), "{}\n", "utf8");
    }
    return corpusDir;
  }

  it("does NOT rebuild when the table already has vectors (idempotent)", async () => {
    seedCorpus(5);
    const mem = makeMemory({ vectors: 1234, dataDir: tmpDir });

    mem.setApiKey(ALREADY_SET_KEY);

    await expectNoHeal(mem);
  });

  it("rebuilds ONCE when table is empty and corpus has files (Fay's case)", async () => {
    const corpusDir = seedCorpus(3);
    const mem = emptyTable(tmpDir);

    mem.setApiKey(ALREADY_SET_KEY); // wasNull === false
    await expectHealedOnce(mem, { dir: corpusDir });
  });

  it("does NOT rebuild when table is empty but there is no corpus", async () => {
    // no seedCorpus()
    const mem = emptyTable(tmpDir);

    mem.setApiKey(ALREADY_SET_KEY);

    await expectNoHeal(mem);
  });

  it("waits for the index handle to open, then heals (boot race)", async () => {
    seedCorpus(2);
    let opens = 0;
    const mem = emptyTable(tmpDir, {
      isIndexOpenImpl: () => {
        opens += 1;
        return opens > 2; // closed for the first two polls
      },
    });

    mem.setApiKey(ALREADY_SET_KEY);
    // No timeout argument: the production retry timer (RETRY_MS) is the only
    // clock here, and getStats() #2 is the event that ends the wait.
    await expectHealedOnce(mem);
    expect(opens).toBeGreaterThan(2);
  }, 20000); // outer deadline only — a deadlock breaker, not a settle window

  it("never throws into the caller when the rebuild blows up", async () => {
    seedCorpus(1);
    const mem = emptyTable(tmpDir, {
      rebuildImpl: () => {
        throw new Error("lancedb exploded");
      },
    });

    expect(() => mem.setApiKey(ALREADY_SET_KEY)).not.toThrow();
    // A failed heal must not retry forever — the warn is the chain's last word.
    await expectHealFailedOnce(mem);
  });
});
