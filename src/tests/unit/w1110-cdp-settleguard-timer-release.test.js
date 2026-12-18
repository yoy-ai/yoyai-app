// W1110-CDP-SETTLE regression pins — settleGuard() must release its guard timer.
//
// Defect pinned here (src/main/cdp-bind-recovery.js, settleGuard):
//   const timeout = new Promise((r) => setTimeout(() => r(null), timeoutMs));
// The 12s handle was armed and then abandoned. A guard that settles in ~20ms —
// the normal case — still left a live timer behind, nothing unref'd it, and a
// node process (boot script / test harness) could be held open for the whole
// 12s window. Fix: bind the handle, unref it, release exactly once in `finally`.
//
// Deliberately NO vi.fakeTimers: timers are instrumented by wrapping the real
// global setTimeout/clearTimeout, so these pins cannot be "green but measuring
// nothing" — each assertion reads what settleGuard ACTUALLY did to the handle.

const path = require("path");

const MOD = path.resolve(__dirname, "..", "..", "main", "cdp-bind-recovery.js");

function freshSettleGuard() {
  delete require.cache[require.resolve(MOD)];
  return require(MOD).settleGuard;
}

/**
 * Run fn with global timers instrumented. Returns { result, created, cleared }.
 * `created[i]` is a real handle carrying `__rec = { ms, unrefCalled }`.
 */
async function runInstrumented(fn) {
  const realSet = global.setTimeout;
  const realClear = global.clearTimeout;
  const created = [];
  const cleared = new Set();

  global.setTimeout = (cb, ms, ...args) => {
    const h = realSet(cb, ms, ...args);
    h.__rec = { ms, unrefCalled: false };
    const realUnref = typeof h.unref === "function" ? h.unref.bind(h) : null;
    h.unref = () => {
      h.__rec.unrefCalled = true;
      if (realUnref) realUnref();
      return h;
    };
    created.push(h);
    return h;
  };
  global.clearTimeout = (h) => {
    if (h) cleared.add(h);
    return realClear(h);
  };

  try {
    const result = await fn();
    return { result, created, cleared };
  } finally {
    global.setTimeout = realSet;
    global.clearTimeout = realClear;
  }
}

describe("W1110 settleGuard timer release (cdp-bind-recovery)", () => {
  test("W1: fast-settling guard releases its 12s timer (no orphan handle)", async () => {
    const settleGuard = freshSettleGuard();
    const { result, created, cleared } = await runInstrumented(() => settleGuard(Promise.resolve("verdict"), 12000));
    expect(result).toBe("verdict");
    expect(created.length).toBe(1);
    expect(created[0].__rec.ms).toBe(12000);
    // The pre-fix code never called clearTimeout — this is the red→green pin.
    expect(cleared.has(created[0])).toBe(true);
  });

  test("W2: the guard timer is unref'd so it can never hold the process open", async () => {
    const settleGuard = freshSettleGuard();
    const { created } = await runInstrumented(() => settleGuard(Promise.resolve(1), 12000));
    expect(created.length).toBe(1);
    expect(created[0].__rec.unrefCalled).toBe(true);
  });

  test("W3: a guard that never settles resolves null on the timeout and still releases", async () => {
    const settleGuard = freshSettleGuard();
    const never = new Promise(() => {});
    const { result, created, cleared } = await runInstrumented(() => settleGuard(never, 25));
    expect(result).toBe(null);
    expect(created.length).toBe(1);
    expect(cleared.has(created[0])).toBe(true);
  });

  test("W4: a rejecting guard is fail-open (null) and releases its timer too", async () => {
    const settleGuard = freshSettleGuard();
    const { result, created, cleared } = await runInstrumented(() =>
      settleGuard(Promise.reject(new Error("guard exploded")), 12000),
    );
    expect(result).toBe(null);
    expect(created.length).toBe(1);
    expect(cleared.has(created[0])).toBe(true);
  });

  test("W5: a non-thenable input arms NO timer at all", async () => {
    const settleGuard = freshSettleGuard();
    const { result, created } = await runInstrumented(() => settleGuard(null, 12000));
    expect(result).toBe(null);
    expect(created.length).toBe(0);
  });

  test("W6: anti-regression — settleGuard source keeps clearTimeout inside finally", () => {
    const src = require("fs").readFileSync(MOD, "utf8");
    const start = src.indexOf("async function settleGuard(");
    expect(start).toBeGreaterThan(-1);
    const body = src.slice(start, src.indexOf("\n}", src.indexOf("finally", start)) + 2);
    expect(body).toContain("clearTimeout(_settleTimer)");
    expect(/finally\s*\{/.test(body)).toBe(true);
    expect(/unref\s*\(\)/.test(body) || /unref\s*\?\./.test(body)).toBe(true);
    // the exact leak shape that caused this pin must never come back
    expect(/setTimeout\(\(\)\s*=>\s*r\(null\),\s*timeoutMs\)\)/.test(body)).toBe(false);
  });
});
