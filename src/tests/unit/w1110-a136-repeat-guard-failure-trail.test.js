/**
 * W1110-A136 — repeat-guard recovery trail pin (2026-11-10, AME heartbeat)
 *
 * WHY THIS EXISTS
 * ---------------
 * `src/runtime/loop-engine/repeat-guard.js` is the loop-breaker that stops the
 * agent from firing the SAME failing tool call forever (E4/E5: up to 136× in a
 * row). Both of its recovery paths were silent:
 *
 *   site 1 — the pattern-hub require in a swallowed catch (trail: hubLoad). The
 *            guard keeps tripping locally, but cross-agent / cross-restart loop
 *            propagation dies with ZERO trace. An instance that had quietly
 *            stopped publishing looked identical to a healthy one.
 *
 *   site 2 — the fingerprint fallback (trail: fingerprintFallback). This one is
 *            not just missing observability, it hides a detection bug: String()
 *            on any non-serialisable payload returns "[object Object]", so EVERY
 *            unserialisable argument set for the SAME tool collapses onto ONE
 *            fingerprint. Three unrelated failures of that tool then look like a
 *            repeat streak and the guard blocks a call it has never seen before.
 *
 * WHAT THIS LOCKS
 * ---------------
 *  G1 serialisable args: no warn, fingerprint deterministic + distinct per payload
 *  G2 unserialisable args: warns exactly ONCE per process (bounded, not per call)
 *  G3 fallback behaviour is byte-identical to before the fix
 *  G4 the collapse is documented and pinned (two payloads → one fingerprint)
 *  G5 the guard still trips on real repeats (the fix must not defang it)
 *  G6 no empty catch survives the census vocabulary debt-scan.py scores
 */

const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "../../runtime/loop-engine/repeat-guard.js");
const MOD = "../../runtime/loop-engine/repeat-guard";

// Single owner: identical vocabulary to debt-scan.py's silent_catch signal.
const EMPTY_CATCH = /catch\s*\([^)]*\)\s*\{\s*(?:\/\/[^\n]*)?\s*\}/g;
const TRAIL_KEY = /_repeatGuardFailures\.(hubLoad|fingerprintFallback)/g;

/**
 * Fresh module instance per test — the failure counters are module-scope.
 * vi.resetModules() alone does NOT clear the CJS require cache for this file
 * (proven: G2's warn leaked into G2b and suppressed it), so evict explicitly.
 */
function fresh() {
  delete require.cache[require.resolve(MOD)];
  return require(MOD);
}

/** One construction owner — every test needs a guard on a freshly evicted module. */
function newGuard(options) {
  const { RepeatGuard } = fresh();
  return new RepeatGuard(options);
}

/** A getter that throws on access: the caught error object must never be read. */
function hostilePayload() {
  const o = {};
  Object.defineProperty(o, "boom", {
    enumerable: true,
    get() {
      throw new Error("hostile getter must not escape the handler");
    },
  });
  return o;
}

describe("W1110-A136 repeat-guard recovery trail", () => {
  let warnSpy;

  beforeEach(() => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
    vi.restoreAllMocks();
  });

  it("G1 serialisable args: silent, deterministic and payload-specific", () => {
    const g = newGuard();

    const a = g._fingerprint("tool_a", { x: 1, y: [1, 2] });
    const b = g._fingerprint("tool_a", { x: 1, y: [1, 2] });
    const c = g._fingerprint("tool_a", { x: 2, y: [1, 2] });

    expect(a).toBe(b); // stable
    expect(a).not.toBe(c); // not collapsed
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("G2 unserialisable (BigInt): warns once, not once per call", () => {
    const g = newGuard();

    g._fingerprint("tool_bigint", { n: 1n });
    g._fingerprint("tool_bigint", { n: 2n });
    g._fingerprint("tool_bigint", { n: 3n });

    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(String(warnSpy.mock.calls[0][0])).toMatch(/fingerprint degraded/i);
  });

  it("G2b a throwing getter is swallowed by the trail, never escapes", () => {
    const g = newGuard();

    expect(() => g._fingerprint("tool_getter", hostilePayload())).not.toThrow();
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it("G3 fallback is byte-identical to pre-fix behaviour", () => {
    const { hash } = fresh();
    const g = newGuard();

    // Pre-fix: a = String(args) → "[object Object]". One assertion: the old pair
    // compared the same string twice (String({n:1n}) is that literal).
    expect(g._fingerprint("tool_x", { n: 1n })).toBe(hash("tool_x|[object Object]"));
  });

  it("G4 pins the collapse: distinct unserialisable payloads share one fingerprint", () => {
    const g = newGuard();

    const one = g._fingerprint("same_tool", { n: 1n });
    const two = g._fingerprint("same_tool", { m: 999n });

    // This is the documented over-trip risk the counter now makes visible.
    expect(one).toBe(two);
  });

  it("G5 guard still trips on 3 identical failures (any payload shape), resets on success", () => {
    const g = newGuard({ threshold: 3 });

    expect(g.preCheck("t", { z: 1 }).tripped).toBe(false);
    for (let i = 0; i < 3; i++) g.record("t", { z: 1 }, { success: false });
    expect(g.preCheck("t", { z: 1 }).tripped).toBe(true);

    g.record("t", { z: 1 }, { success: true });
    expect(g.preCheck("t", { z: 1 }).tripped).toBe(false);
    expect(warnSpy).not.toHaveBeenCalled(); // happy path stays silent

    // Same trip contract for unserialisable args — the trail must not defang it.
    const g2 = newGuard({ threshold: 3 });
    for (let i = 0; i < 3; i++) g2.record("t2", { n: 1n }, { success: false });
    expect(g2.preCheck("t2", { n: 1n }).tripped).toBe(true);
  });

  it("G6 census is zero and both recovery trails stay written", () => {
    // Raw source on purpose: stripping comments would turn the legitimate
    // comment-only sentinel site into a bare empty block and fail a clean file.
    // The census pattern above is the scorer's, not a second dialect.
    const raw = fs.readFileSync(SRC, "utf8");
    expect(raw.match(EMPTY_CATCH) || []).toEqual([]);

    // Both recovery paths must keep a written trail — one pattern, both keys.
    const keys = new Set((raw.match(TRAIL_KEY) || []).map((k) => k.split(".")[1]));
    expect([...keys].sort()).toEqual(["fingerprintFallback", "hubLoad"]);
  });
});
