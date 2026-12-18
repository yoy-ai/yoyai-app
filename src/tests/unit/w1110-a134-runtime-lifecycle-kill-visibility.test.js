/**
 * W1110-A134 — LifecycleManager kill-failure visibility
 *
 * WHY (audited 2026-11-10): all three proc.kill() sites in
 * src/runtime/lifecycle/index.js swallowed the throw:
 *
 *   L326  startup-timeout cleanup  -> then unconditionally clears the slot
 *   L353  SIGTERM                  -> then waits 4s for a signal that never landed
 *   L358  SIGKILL                  -> then unconditionally clears the slot
 *
 * The throw itself is survivable. What follows it is not: the slot is dropped
 * anyway, so a process that refuses to die becomes an untracked orphan that
 * still holds cfg.port, while the watchdog believes it is stopped and spawns a
 * duplicate that collides. Zero signal anywhere — same family as A128–A133.
 *
 * Contract pinned here:
 *   1. Every kill failure is counted and warned ONCE per process.
 *   2. The caught error is never read (hostile getter must not re-throw).
 *   3. Healthy path stays byte-identical: zero warnings, zero noise.
 *   4. Pre-existing cleanup behaviour is unchanged (slot still cleared,
 *      SIGKILL still attempted after SIGTERM) — observability only.
 */
"use strict";

// [tickets-hugo 2026-11-11] Runner port: was `require("node:test")` (vitest found
// no suite inside -> permanent red file in the sweep). `test` is a vitest global
// (globals:true) with an identical call shape; assertions untouched.
const assert = require("node:assert");

const lifecycle = require("../../runtime/lifecycle");
const logger = require("../../runtime/logger");

// The module exports a live singleton; drive its internal maps directly.
const lc = lifecycle;

function captureWarnings() {
  const seen = [];
  const origConsoleWarn = console.warn;
  const origLoggerWarn = logger.warn;
  console.warn = (...a) => seen.push(a.join(" "));
  logger.warn = (...a) => seen.push(a.join(" "));
  return {
    seen,
    restore() {
      console.warn = origConsoleWarn;
      logger.warn = origLoggerWarn;
    },
  };
}

function seedProc(name, killImpl, port) {
  lc._cfg[name] = { displayName: "TestTool", port: port || 11111, idleTimeout: null };
  lc._state[name] = "ready";
  lc._procs[name] = { kill: killImpl };
  lc._external[name] = false;
  lc._timers[name] = null;
}

function cleanup(name) {
  delete lc._cfg[name];
  delete lc._state[name];
  delete lc._procs[name];
  delete lc._external[name];
  delete lc._timers[name];
  delete lc._pending[name];
}

// A thrown value whose every field access explodes (A128: a real runtime can
// hand us a hostile proxy; the handler must never touch it).
function hostileError() {
  return new Proxy(
    {},
    {
      get() {
        throw new Error("A134: handler READ the caught error — must never happen");
      },
      has() {
        throw new Error("A134: handler probed the caught error — must never happen");
      },
    },
  );
}

// ── 1. Healthy path: zero noise, behaviour unchanged ────────────────────────
test("A134-1: healthy kill emits no warnings and still clears the slot", async () => {
  const name = "a134happy";
  const calls = [];
  seedProc(name, (sig) => calls.push(sig));
  const cap = captureWarnings();
  try {
    await lc._stop(name, true);
  } finally {
    cap.restore();
  }

  assert.deepStrictEqual(calls, ["SIGTERM", "SIGKILL"], "both signals still sent in order");
  assert.strictEqual(cap.seen.length, 0, `healthy path must be silent, got: ${cap.seen.join(" | ")}`);
  assert.strictEqual(lc._procs[name], null, "slot still cleared (behaviour unchanged)");
  assert.strictEqual(lc._state[name], "stopped");
  cleanup(name);
});

// ── 2. SIGTERM + SIGKILL both refuse → visible once, never reads the error ──
test("A134-2: SIGTERM/SIGKILL failure is visible, counted once, error never read", async () => {
  const name = "a134deaf";
  const calls = [];
  seedProc(name, (sig) => {
    calls.push(sig);
    throw hostileError(); // survives only because the handler never reads it
  });
  const cap = captureWarnings();
  try {
    await lc._stop(name, true);
  } finally {
    cap.restore();
  }

  assert.deepStrictEqual(calls, ["SIGTERM", "SIGKILL"], "escalation still attempted");
  assert.strictEqual(
    cap.seen.length,
    2,
    `expected 2 warns (term + hard), got ${cap.seen.length}: ${cap.seen.join(" | ")}`,
  );
  assert.match(cap.seen[0], /SIGTERM failed/i);
  assert.match(cap.seen[0], /SIGKILL/i);
  assert.match(cap.seen[1], /SIGKILL failed/i);
  assert.match(cap.seen[1], /orphan/i, "must name the real consequence");
  assert.match(cap.seen[1], /port/i, "must name the held resource");
  // Pre-existing cleanup behaviour unchanged: the handle is still dropped.
  assert.strictEqual(lc._procs[name], null, "slot still cleared (behaviour unchanged)");
  cleanup(name);
});

// ── 3. Warn-once per process, not per stop cycle ────────────────────────────
test("A134-3: repeated failures do not re-warn (warn-once per process)", async () => {
  const name = "a134repeat";
  seedProc(name, () => {
    throw hostileError();
  });
  const cap = captureWarnings();
  try {
    await lc._stop(name, true);
    // second cycle on a fresh proc that also refuses to die
    seedProc(name, () => {
      throw hostileError();
    });
    await lc._stop(name, true);
  } finally {
    cap.restore();
  }

  assert.strictEqual(cap.seen.length, 0, `second cycle must add no warnings, got: ${cap.seen.join(" | ")}`);
  cleanup(name);
});

// ── 4. Startup-timeout kill failure → orphan risk surfaced (site 1) ─────────
test("A134-4: startup-timeout kill failure is visible and names the port collision", async () => {
  const { spawn } = require("node:child_process");
  const name = "a134timeout";
  const HOLD = "setTimeout(()=>{},30000)";
  const spawned = []; // real children created by _start, killed in teardown

  lc._cfg[name] = { displayName: "TestTool", port: 11111, startupTimeout: 1, managed: true };
  lc._state[name] = "stopped";
  lc._external[name] = false;
  lc._timers[name] = null;

  const origPing = lc._ping;
  const origResolve = lc._resolveStartCmd;
  lc._ping = async () => false; // never becomes healthy → runs into the timeout path
  // _resolveStartCmd returns a FLAT argv ([cmd, ...args]) — a nested array here
  // makes the child die instantly on bad args and the run takes the "crashed
  // during startup" branch instead of the timeout branch under test.
  lc._resolveStartCmd = () => [process.execPath, "-e", HOLD];

  const cap = captureWarnings();
  let result;
  let swapTimer;
  try {
    const pending = lc._start(name, lc._cfg[name], "http://127.0.0.1:11111/");
    // Capture the real child, then swap in a proc that refuses to die so the
    // timeout-cleanup kill() throws.
    swapTimer = setInterval(() => {
      const live = lc._procs[name];
      if (live && typeof live.pid === "number") {
        spawned.push(live);
        lc._procs[name] = {
          kill: () => {
            throw hostileError();
          },
        };
        clearInterval(swapTimer);
      }
    }, 10);
    result = await pending;
  } finally {
    clearInterval(swapTimer);
    cap.restore();
    lc._ping = origPing;
    lc._resolveStartCmd = origResolve;
    for (const p of spawned) {
      try {
        p.kill("SIGKILL");
      } catch {
        /* test teardown only */
      }
    }
  }

  assert.strictEqual(result.ready, false, "still reports not-ready (unchanged)");
  assert.match(String(result.error), /did not start within/i, "user-facing error unchanged");

  // NOTE: the pre-existing "startup timed out" notice (L324) shares this call
  // path, so filter to the warning this change is responsible for instead of
  // asserting on the total count.
  const killWarns = cap.seen.filter((s) => /could not be killed/i.test(s));
  assert.strictEqual(killWarns.length, 1, `expected 1 kill-failure warn, got: ${cap.seen.join(" | ")}`);
  assert.match(killWarns[0], /orphan/i, "must name the real consequence");
  assert.match(killWarns[0], /11111/, "must name the colliding port");
  assert.strictEqual(lc._procs[name], null, "slot still cleared (behaviour unchanged)");
  cleanup(name);
});
