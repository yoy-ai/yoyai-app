/**
 * [AME v2 Wave 0.3] STEP 0 Preflight — the self-check every AME tick runs
 * BEFORE opening an LLM session or pulling a unit.
 *
 * Born from the 2026-11-01 eight-agent AME retrospective (Boss-directed R&D):
 *   - David R1/R3/R4: blind prompts with no ledger awareness, watchdog
 *     disabled for two days unnoticed, hardcoded paths dying on every move
 *   - Eric pillar 1/3: engine self-check + watchdog heartbeat in STEP 0
 *   - Brian's ledger discipline: STOP gate + fire log
 *   - Jason: env path self-verification before any work
 *
 * Pure decision core with injectable probes (same pattern as P3-148
 * cdp-bind-recovery): testable without touching a real machine.
 *
 * Usage (engine side):
 *   const pf = runStep0Preflight({ missionsDir, dataDir, probes });
 *   if (!pf.pass) { throwOrLogPreflightFailures(pf) }
 *
 * Usage (prompt-side ticks paste this as their STEP 0 contract):
 *   See src/runtime/ame/AME-tick-protocol.md (Wave 4.1 — tracked file, next to this code)
 *
 * [debt 2026-11-18] runStep0Preflight was a single 69-CC monolith; the six
 * checks now live in single-purpose _check* helpers (same order, same push
 * order, same verdicts) with this function as a pure orchestrator. Behaviour
 * is unchanged: sync probes → sync result, any async probe → Promise.
 */

const fs = require("fs");
const path = require("path");
const { MissionStore } = require("./mission-store");

const CHECKS = Object.freeze({
  STOP_GATE: "stop-gate",
  LEDGER_PARSEABLE: "ledger-parseable",
  LOCK_HYGIENE: "lock-hygiene",
  ENV_PATHS: "env-paths",
  WATCHDOG_ALIVE: "watchdog-alive",
  BUDGET: "budget",
});

/**
 * Orchestrator: runs checks 1-6 in the original order and assembles the
 * verdict. Each check lives in its own _check* helper below.
 * @param {object} opts
 * @param {string} opts.missionsDir   missions directory (STOP gate + sweep)
 * @param {string} [opts.homeDir]     expected home (env self-check)
 * @param {string} [opts.repoDir]     expected repo root (env self-check)
 * @param {number} [opts.budgetRemaining] remaining tick budget (actions). Omit to skip.
 * @param {number} [opts.minBudget=3] floor below which we refuse to start
 * @param {number} [opts.probeTimeoutMs=2000] wall-clock bound per async probe.
 *   A probe that never settles is an UNREADABLE answer → fail closed (stop the
 *   tick / flag the watchdog dead) instead of hanging the tick forever.
 *   <= 0 disables the bound (kept for callers that manage their own timeout).
 * @param {object} [opts.probes]      injectable probes (all optional):
 *   - stopGateExists(): boolean|Promise  — default: fs.existsSync(missionsDir/AME-STOP)
 *   - watchdogAlive(): boolean|Promise   — default: null (skipped — platform-specific)
 *   - now(): number
 * @returns {{pass:boolean, failures:Array, notes:Array, at:string}|Promise<{pass:boolean, failures:Array, notes:Array, at:string}>}
 *   sync when all probes settle synchronously, Promise when any probe is async.
 */
function runStep0Preflight(opts = {}) {
  const probes = opts.probes || {};
  const now = probes.now || Date.now;
  const failures = [];
  const notes = [];
  const asyncBools = [];
  const missionsDir = opts.missionsDir || "";

  // 1. STOP gate → 2. Ledger parseable → 3. Lock hygiene → 4. Env paths →
  // 5. Watchdog alive → 6. Budget (order preserved from the original monolith).
  _checkStopGate({ probes, missionsDir, failures, asyncBools });
  _checkLedgers({ missionsDir, failures, notes });
  _checkLockHygiene({ missionsDir, failures, notes });
  _checkEnvPaths({ opts, failures });
  _checkWatchdog({ probes, failures, asyncBools });
  _checkBudget({ opts, failures });

  const stamp = _isoStamp(now);

  // No async probes → classic synchronous shape (tests and callers keep
  // their existing contract). With async probes → Promise of the same shape.
  if (asyncBools.length === 0) {
    return { pass: failures.length === 0, failures, notes, at: stamp };
  }
  // [W1110] Each async probe is bounded. Before this, a probe that never
  // settled made Promise.all() never resolve → runTick() hung with no failure
  // and no ledger note: the heartbeat died silently, which is exactly the
  // "watchdog off for two days unnoticed" class this module was born from.
  const probeTimeoutMs =
    typeof opts.probeTimeoutMs === "number" ? opts.probeTimeoutMs : DEFAULT_PROBE_TIMEOUT_MS;
  return Promise.all(asyncBools.map((a) => _settleBounded(a.v, probeTimeoutMs))).then((settled) =>
    _mergeAsyncVerdicts({ settled, asyncBools, failures, notes, probeTimeoutMs, stamp }),
  );
}

/** [W1110] default wall-clock bound for one async probe (ms). */
const DEFAULT_PROBE_TIMEOUT_MS = 2000;

/**
 * [W1110] Resolve a probe promise within `ms`, never rejecting, never leaking
 * the timer (cleared on settle + unref'd so a pending probe can't hold the
 * process open — the same settle-once pattern used across the W1110 sweeps).
 * @returns {Promise<{v:*, rejected:boolean, timedOut:boolean}>}
 */
function _settleBounded(maybePromise, ms) {
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    const finish = (v, rejected, timedOut) => {
      if (done) return; // settle-once: a late probe can't overwrite the verdict
      done = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      resolve({ v, rejected, timedOut });
    };
    if (ms > 0) {
      timer = setTimeout(() => finish(false, false, true), ms);
      if (timer && typeof timer.unref === "function") timer.unref();
    }
    Promise.resolve(maybePromise).then(
      (v) => finish(v, false, false),
      () => finish(false, true, false),
    );
  });
}

/** [W1110] sentinel: the probe threw, so we have no answer (never `false`). */
const PROBE_UNREADABLE = Symbol("ame.step0.probe-unreadable");

/** [B4] call a probe (function or value) without throwing. */
function safeCall(fnOrVal) {
  try {
    return typeof fnOrVal === "function" ? fnOrVal() : fnOrVal;
  } catch {
    // [W1110] Was `return false`, which every caller read as a real "false"
    // answer — for the STOP gate that meant "no stop order on disk".
    return PROBE_UNREADABLE;
  }
}

/** [B4] true when the value is a thenable (Promise-class probe result). */
function _isThenable(v) {
  return !!v && (typeof v === "object" || typeof v === "function") && typeof v.then === "function";
}

/**
 * Check 1 — STOP gate: a tick must never run while a stop order is on disk.
 * [C-Eric B4 fix 2026-11-01] Probes are documented as boolean|Promise, but
 * safeBool's `v === true` made EVERY thenable read as false: an async STOP
 * probe returning true → tick ran anyway (stop order ignored); an async
 * watchdog probe returning true → flagged dead. We keep the maybe-Promise
 * and resolve it before the verdict (async merge at return).
 */
function _checkStopGate({ probes, missionsDir, failures, asyncBools }) {
  const stopGateExists =
    probes.stopGateExists != null
      ? probes.stopGateExists
      : () => (missionsDir ? fs.existsSync(path.join(missionsDir, "AME-STOP")) : false);
  const stopVal = safeCall(stopGateExists);
  if (stopVal === PROBE_UNREADABLE) {
    // [W1110] A probe that THREW is not an answer. The old path let safeCall's
    // `false` stand in for "no stop order on disk" → a broken/unreadable STOP
    // probe was a licence to run. Block instead (same verdict as a rejection).
    failures.push({
      check: CHECKS.STOP_GATE,
      reason: "STOP probe threw — unreadable answer is not a licence to run (fail-closed)",
    });
  } else if (_isThenable(stopVal)) {
    asyncBools.push({ check: CHECKS.STOP_GATE, reason: "AME-STOP present — tick must stand down", v: stopVal });
  } else if (stopVal === true) {
    failures.push({ check: CHECKS.STOP_GATE, reason: "AME-STOP present — tick must stand down" });
  }
}

/**
 * Check 2 — Ledger parseable: mission.json files in the missions dir must
 * load. (BOM or torn JSON here would make the whole tick reason about ghosts.)
 */
function _checkLedgers({ missionsDir, failures, notes }) {
  if (!missionsDir) return;
  let entries = [];
  try {
    entries = fs.readdirSync(missionsDir, { withFileTypes: true });
  } catch (e) {
    // [LaneB 2026-11-09] §5: unreadable missions dir was silently treated as
    // "zero missions" — preflight must see this, not reason about ghosts.
    entries = [];
    failures.push({
      check: CHECKS.LEDGER_PARSEABLE,
      reason: `missions dir unreadable: ${String((e && e.message) || e).slice(0, 120)}`,
    });
  }
  let bad = 0;
  let ok = 0;
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const ledgerPath = path.join(missionsDir, ent.name, "mission.json");
    if (!fs.existsSync(ledgerPath)) continue;
    try {
      const parsed = JSON.parse(MissionStore._readTextStripBom(ledgerPath));
      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.units)) bad++;
      else ok++;
    } catch {
      bad++;
    }
  }
  if (bad > 0)
    failures.push({
      check: CHECKS.LEDGER_PARSEABLE,
      reason: `${bad} mission ledger(s) unreadable/invalid (BOM? torn write?)`,
    });
  notes.push(`ledgers ok=${ok} bad=${bad}`);
}

/**
 * Check 3 — Lock hygiene: sweep stale (dead-pid) locks so this tick starts
 * clean. Live-pid locks are never touched.
 */
function _checkLockHygiene({ missionsDir, failures, notes }) {
  if (!missionsDir) return;
  try {
    const { reclaimed, skipped } = MissionStore.sweepStaleLocks(missionsDir);
    if (reclaimed.length) notes.push(`stale locks reclaimed: ${reclaimed.length}`);
    notes.push(`locks live/skipped: ${skipped}`);
  } catch (e) {
    failures.push({ check: CHECKS.LOCK_HYGIENE, reason: `lock sweep threw: ${e.message}` });
  }
}

/**
 * Check 4 — Env paths: catch the `C:/Users/user` vs `C:/Users/mr173` class
 * BEFORE work.
 */
function _checkEnvPaths({ opts, failures }) {
  for (const [label, dir] of [
    ["homeDir", opts.homeDir],
    ["repoDir", opts.repoDir],
  ]) {
    if (dir && !fs.existsSync(dir)) {
      failures.push({ check: CHECKS.ENV_PATHS, reason: `${label} does not exist: ${dir}` });
    }
  }
}

/**
 * Check 5 — Watchdog alive: injected per platform (launchctl/schtasks). When
 * the probe says "dead", the tick still runs but MUST scream (failure, not
 * skip): "Boss must never be the only monitor" (2026-10-26 lesson).
 * [C-Eric B4 fix 2026-11-01] same maybe-Promise handling as STOP gate.
 */
function _checkWatchdog({ probes, failures, asyncBools }) {
  if (!probes.watchdogAlive) return;
  const wVal = safeCall(probes.watchdogAlive);
  if (_isThenable(wVal)) {
    asyncBools.push({
      check: CHECKS.WATCHDOG_ALIVE,
      reason: "watchdog not detected — re-arm before continuing; disable-must-log rule",
      v: wVal,
      invert: true,
    });
  } else if (wVal === PROBE_UNREADABLE) {
    // [W1110] Same rule as the STOP gate, inverted: "nothing but a confirmed
    // true is proof of life". A throwing watchdog probe is not proof → scream.
    failures.push({
      check: CHECKS.WATCHDOG_ALIVE,
      reason: "watchdog probe threw — not proof of life; treat as DERELICT (disable-must-log rule)",
    });
  } else if (wVal !== true) {
    failures.push({
      check: CHECKS.WATCHDOG_ALIVE,
      reason: "watchdog not detected — re-arm before continuing; disable-must-log rule",
    });
  }
}

/**
 * Check 6 — Budget: refuse to START a half-session that will die mid-unit
 * (Ivan P1③: "唔夠就即刻優雅退出，唔好開咗一半死").
 */
function _checkBudget({ opts, failures }) {
  if (typeof opts.budgetRemaining !== "number") return;
  const min = typeof opts.minBudget === "number" ? opts.minBudget : 3;
  if (opts.budgetRemaining < min) {
    failures.push({
      check: CHECKS.BUDGET,
      reason: `budget remaining ${opts.budgetRemaining} < floor ${min} — graceful exit, do not open a session`,
    });
  }
}

/** Verdict timestamp (`now` is injectable; tolerate a Date-like or ms number). */
function _isoStamp(now) {
  return now().toISOString ? now().toISOString() : new Date(now()).toISOString();
}

/**
 * [W1110] Merge bounded async probe results into the verdict. Fail-closed on
 * BOTH probe kinds: an unreadable answer is never a licence to run. STOP gate:
 * true = STOP present, or probe rejected/timed out → block. Watchdog: anything
 * but a confirmed true (incl. rejection/timeout) → flag dead.
 * "Boss must never be the only monitor."
 */
function _mergeAsyncVerdicts({ settled, asyncBools, failures, notes, probeTimeoutMs, stamp }) {
  for (let i = 0; i < settled.length; i++) {
    const a = asyncBools[i];
    const { v, rejected, timedOut } = settled[i];
    const failed = a.invert ? v !== true : v === true || rejected || timedOut;
    if (failed) failures.push({ check: a.check, reason: a.reason });
    if (timedOut) notes.push(`${a.check}: probe did not settle within ${probeTimeoutMs}ms → fail-closed`);
  }
  return { pass: failures.length === 0, failures, notes, at: stamp };
}

module.exports = { runStep0Preflight, CHECKS };
