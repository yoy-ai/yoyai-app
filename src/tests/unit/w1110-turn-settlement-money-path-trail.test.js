/**
 * W1110-1702 — "the auto-refund could not load, and nobody ever knew"
 *
 * `settleTurn()` is the one entry EVERY top-level turn crosses, and its two
 * dependency requires are deliberately fail-open (settlement must never break
 * or mask a turn). The flaw was that "fail-open" was spelled `catch (_) {}`:
 * when `deep-task-auto-refund` could not be loaded, the user's Deep Task was
 * consumed and there was NO trail in any log, any telemetry, anywhere. Same
 * for `task-state` — the turn ran untracked and looked normal.
 *
 * Contract pinned here:
 *   TS-1  a missing task-state tracker reaches the log (not the void)
 *   TS-2  a missing auto-refund module reaches the log — this is the money path
 *   TS-3  each source warns ONCE per process (settleTurn runs every turn)
 *   TS-4  warn-once state is PER SOURCE: the refund line must not be swallowed
 *         because some other dependency already warned, and vice versa
 *
 * NOTE (2026-11-14 beat) the old TS-4 claim — "the failure counter still counts
 * every occurrence" — was UNPINNABLE and is retired: `settleDepFailures` is not
 * in module.exports ({ settleTurn } only) and nothing in src reads it, so no
 * test can observe it. Keeping the line was worse than deleting it: it named a
 * money-path guarantee that this suite has never actually held.
 *   TS-5  fail-open is preserved: settleTurn must not throw because a dep failed
 *   TS-6  happy path stays silent (noise floor = 0 new warns)
 *
 * Hermetic: Module._load is intercepted only for the two money-path requests.
 * No network, no Electron. Breaker/counter state files land only in the
 * test-local .tmp-ts-1702 sandbox, wiped before every test and after the
 * suite (zero residue, zero cross-test coupling).
 *
 * [C935 2026-11-12] FRESH-STATE DETERMINISM FIX (4 red on a clean checkout).
 * Root cause: the fake agent shipped NO _runInner method, so every turn that
 * the W348 repeat-task breaker ALLOWED (fresh state, count < 4) died with
 * "agent._runInner is not a function" — the file only ever looked green when
 * a leftover .tmp-ts-1702/repeat-task-breaker.json (count >= 4) made the
 * breaker refuse turns BEFORE the inner call. I.e. the old "green" was the
 * breaker-refusal path, not the settleTurn path this suite exists to pin.
 * Fix: stub _runInner (recognisable result), wipe the breaker state dir
 * before each test, and TS-1/TS-6 now PROVE the inner turn body executed —
 * a breaker-refusal can never masquerade as a pass again.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import path from "node:path";
import fs from "node:fs";
import Module from "node:module";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MODPATH = path.resolve(HERE, "../../runtime/sdk/turn-settlement.js");
const req = createRequire(import.meta.url);

const BLOCK_TASK_STATE = "../../task-state";
const BLOCK_REFUND = "../../account/deep-task-auto-refund.js";

// One owner per pinned string. Both messages were hand-copied below (3
// occurrences each) and the trail tag twice, so a production reword would have
// left a stale copy asserting against a line nothing emits — a green suite
// guarding a dead contract.
const UNAVAILABLE = Object.freeze({
  taskState: "task-state tracker unavailable",
  refund: "deep-task-auto-refund unavailable",
});
const TRAIL_TAG = "[turn-settlement]";

// W348 breaker state sandbox. Wiped per-test so every test starts at count 0:
// fresh-state runs (CI, new clones, rebase A/B) must behave exactly like
// warm-state runs — that equivalence is the bug this file used to have.
const TMPDIR = path.join(HERE, ".tmp-ts-1702");
function wipeBreakerState() {
  fs.rmSync(TMPDIR, { recursive: true, force: true });
}

let blocked = [];
let warns = [];
let origLoad;
let origWarn;

function loadFresh() {
  delete req.cache[MODPATH];
  return req(MODPATH);
}

// Single owner of "advance ONE module instance by n turns". The same idea was
// spelled three ways (a bare await, a for-loop, three copy-pasted awaits); the
// per-source dedupe contract is about one module instance, so how the repeats
// are issued must not vary from test to test.
async function settleTurns(mod, n) {
  let out;
  for (let i = 0; i < n; i += 1) out = await mod.settleTurn(fakeTurn());
  return out;
}

// Single owner of "how many trail lines mention this tag". Replaces a
// hand-rolled /.../g match carrying its own copy of the message literal.
function countLogged(tag) {
  return warns.filter((line) => line.includes(tag)).length;
}

// Recognisable inner result: usage set + non-guard provider => _clearIfClean
// treats it as a clean success, exactly like a real SDKAgent success tail.
const INNER_RAN = Object.freeze({ text: "inner-ran", provider: "echo", usage: { total: 0 } });

function fakeTurn() {
  return {
    agent: {
      dataDir: TMPDIR,
      run: () => {},
      // C935: SDKAgent#run delegates to _runInner; settleTurn calls the inner
      // method directly, so the fake must expose it too.
      _runInner: async () => INNER_RAN,
      toolExecutor: {},
    },
    opts: { text: "w1110-1702 pin probe", _cascadeAttempt: 0, __turnResumeRound: 0 },
    logger: { warn: () => {}, info: () => {}, debug: () => {}, error: () => {} },
  };
}

async function runTurn() {
  const mod = loadFresh();
  try {
    const out = await mod.settleTurn(fakeTurn());
    return { threw: false, out };
  } catch (e) {
    return { threw: true, err: e };
  }
}

function trail() {
  return warns.join("\n");
}

beforeEach(() => {
  wipeBreakerState(); // fresh breaker state: count starts at 0 every test
  warns = [];
  blocked = [];
  origWarn = console.warn;
  console.warn = (...args) => {
    warns.push(args.map((a) => (typeof a === "string" ? a : String(a))).join(" "));
  };
  origLoad = Module._load;
  Module._load = function (request) {
    if (blocked.includes(request)) {
      const e = new Error("Cannot find module '" + request + "'");
      e.code = "MODULE_NOT_FOUND";
      throw e;
    }
    return origLoad.apply(this, arguments);
  };
});

afterEach(() => {
  Module._load = origLoad;
  console.warn = origWarn;
  delete req.cache[MODPATH];
  wipeBreakerState();
});

describe("W1110 turn-settlement money-path trail", () => {
  it("TS-1/TS-5: missing task-state tracker is logged and the turn still runs", async () => {
    blocked = [BLOCK_TASK_STATE];
    const r = await runTurn();
    expect(r.threw).toBe(false);
    // C935: the turn body must ACTUALLY execute. The pre-C935 version passed
    // this case only when a stale breaker state file refused the turn before
    // agent._runInner — i.e. it pinned the refusal path, not the fail-open
    // path. INNER_RAN proves settlement really failed open into the turn.
    expect(r.out && r.out.text).toBe("inner-ran");
    expect(countLogged(UNAVAILABLE.taskState)).toBe(1);
    expect(trail()).toContain(TRAIL_TAG);
  });

  it("TS-2: missing auto-refund module is logged — the money path is never silent", async () => {
    blocked = [BLOCK_REFUND];
    const r = await runTurn();
    expect(r.threw).toBe(false);
    expect(countLogged(UNAVAILABLE.refund)).toBe(1);
  });

  it("TS-3: both missing together add one line each, never a flood", async () => {
    blocked = [BLOCK_TASK_STATE, BLOCK_REFUND];
    // ONE module instance: warn-once state is per-process, so reloading between
    // turns would manufacture a flood that production can never produce.
    const mod = loadFresh();
    await settleTurns(mod, 1);
    const first = warns.length;
    await settleTurns(mod, 5);
    expect(warns.length).toBe(first); // dedupe holds across repeats
    // EXACTLY 2, not a [1,2] band: the band was a proven false-green. Mutating
    // _warnSettleDepOnce to a single global flag (`if (set.size > 0) return`)
    // makes this 1 instead of 2 — and the band accepted it, so a regression
    // that silences the money-path warning whenever ANY other dep warned first
    // shipped green. "one line each" is 2; pin 2.
    expect(first).toBe(2);
    // Same claim as the old toContain pair, stated as the per-source count the
    // contract is actually about: the total is 2 and each source logs, so each
    // source logs exactly once.
    expect(countLogged(UNAVAILABLE.taskState)).toBe(1);
    expect(countLogged(UNAVAILABLE.refund)).toBe(1);
  });

  it("TS-4: dedupe is per source — a refund failure is not swallowed by another source", async () => {
    blocked = [BLOCK_REFUND];
    const mod = loadFresh();
    await settleTurns(mod, 3);
    // 3 attempts, 1 money-path line — and the tracker source must stay silent.
    // Per-source dedupe is the mechanism that survives here; if dedupe were
    // keyed globally, blocking only the refund would still print 1 line, so
    // TS-3's exact-2 assertion is the guard against that. This case pins the
    // complementary half: source A's warning never suppresses source B's.
    expect(countLogged(UNAVAILABLE.refund)).toBe(1);
    expect(countLogged(UNAVAILABLE.taskState)).toBe(0);
  });

  it("TS-6: happy path adds zero noise", async () => {
    const r = await runTurn();
    expect(r.threw).toBe(false);
    expect(r.out && r.out.text).toBe("inner-ran"); // real turn, not a refusal
    expect(trail()).not.toContain(TRAIL_TAG);
  });
});
