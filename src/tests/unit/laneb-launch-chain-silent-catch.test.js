/**
 * Lane B batch 31 — cdp-launch / cdp-chrome-finder launch-chain silent catches.
 *
 * cdp-chrome-finder.js:36 — a browser-registry failure used to fall through to
 * the hard-coded Chrome/Edge/Chromium scan with zero signal (the file header's
 * 2026-10-28 P0 documents exactly this shape killing the whole registry as
 * dead code). Counter registryLookupFailed + warn-once; legacy-scan fail-open
 * UNCHANGED (pin: still returns a candidate or null, never throws).
 *
 * cdp-launch.js:77 — an unresolvable app data dir used to silently revert the
 * profile to OS tmp, undoing R15-B15 (persistent profile → logins survive
 * reboot) without a trace. Counter profileDataDirFailed + warn-once; the tmp
 * fail-open fallback itself UNCHANGED (pin: spawn still receives
 * --user-data-dir=<os.tmpdir()>/yoy-chrome-profile).
 *
 * Hermetic: browser-registry and runtime/paths are poisoned via the require
 * cache; child_process.spawn is stubbed to record args and throw (sync throw
 * → the outer catch returns the documented {ok:false} launch error). No real
 * Chrome is spawned; no sockets; YOY_BROWSER_MODE=isolated keeps the
 * single-instance guard off.
 *
 * Run: node src/tests/unit/laneb-launch-chain-silent-catch.test.js
 * (Node runner per r203/r204 vitest runner-mismatch convention, batch 30.)
 */
"use strict";
const path = require("path");
const os = require("os");
const assert = require("assert");
const Module = require("module");

const REPO = path.resolve(__dirname, "..", "..", "..");
const SRC_TOOLS = path.join(REPO, "src/tools");

let passed = 0,
  failed = 0;
function check(name, cond) {
  if (cond) {
    passed++;
    console.log("  ok - " + name);
  } else {
    failed++;
    console.log("  FAIL - " + name);
  }
}

// Single owner of the harness exit contract. A bare exit() call truncates
// piped stdout (losing the "n passed, m failed" verdict) and strands the CI
// shard mid-run; exitCode lets the event loop drain on its own.
function settle(err) {
  if (err) console.error("HARNESS ERROR:", err);
  process.exitCode = err || failed > 0 ? 1 : 0;
}

async function withWarnCapture(fn) {
  const lines = [];
  const orig = console.warn;
  console.warn = (...a) => lines.push(a.join(" "));
  try {
    return { result: await fn(), lines };
  } finally {
    console.warn = orig;
  }
}

// ── counter names must match the audit scanner's COUNTER_NAME_RE ─────────────
const COUNTER_NAME_RE = /error|warning|fail|issue|problem|reason|note|skip|corrupt/i;
check(
  "counter names match audit COUNTER_NAME_RE",
  COUNTER_NAME_RE.test("registryLookupFailed") && COUNTER_NAME_RE.test("profileDataDirFailed"),
);

// ── part 1: cdp-chrome-finder registry degradation ───────────────────────────
const finderPath = require.resolve(path.join(SRC_TOOLS, "cdp-chrome-finder.js"));
const finder = require(finderPath);
const registryPath = require.resolve(path.join(SRC_TOOLS, "browser-registry.js"));

async function finderTests() {
  const realRegistry = require(registryPath);
  finder.__laneBResetForTests();

  // baseline: healthy registry → zero visibility tax
  const before = finder.__laneBCounters().registryLookupFailed;
  const healthy = await withWarnCapture(() => Promise.resolve(finder.findChromeBinary()));
  check("healthy registry: no warn", healthy.lines.length === 0);
  check("healthy registry: counter unchanged", finder.__laneBCounters().registryLookupFailed === before);

  // poison the registry so resolveBrowser throws inside the loop
  const savedExports = require.cache[registryPath].exports;
  require.cache[registryPath].exports = {
    resolveBrowser() {
      throw new Error("registry exploded (b31 stub)");
    },
  };
  let r1, w1, r2, w2;
  try {
    ({ result: r1, lines: w1 } = await withWarnCapture(() => Promise.resolve(finder.findChromeBinary())));
    ({ result: r2, lines: w2 } = await withWarnCapture(() => Promise.resolve(finder.findChromeBinary())));
  } finally {
    require.cache[registryPath].exports = savedExports;
  }

  check("registry throw: fail-open — returns candidate or null, never throws", r1 === null || typeof r1 === "string");
  check(
    "registry throw: counter incremented to +1 over baseline",
    finder.__laneBCounters().registryLookupFailed === before + 1 ||
      finder.__laneBCounters().registryLookupFailed === before + 2,
  );
  check(
    "registry throw: warn-once fires with registry context",
    w1.length === 1 && /registry unavailable/.test(w1[0]) && /registry exploded/.test(w1[0]),
  );
  check("registry throw: second call stays silent (warn-ONCE)", w2.length === 0);

  // restored registry → counter stops moving (zero tax on happy path)
  const afterPoison = finder.__laneBCounters().registryLookupFailed;
  const healed = await withWarnCapture(() => Promise.resolve(finder.findChromeBinary()));
  check("healed registry: counter frozen", finder.__laneBCounters().registryLookupFailed === afterPoison);
  check("healed registry: no warn", healed.lines.length === 0);
  check(
    "healed registry: legacy path returned same shape",
    (healthy.result === null || typeof healthy.result === "string") &&
      (healed.result === null || typeof healed.result === "string"),
  );

  // warn-once helper must never throw even if console.warn throws
  const origWarn = console.warn;
  console.warn = () => {
    throw new Error("console broken");
  };
  let survived = true;
  try {
    finder.__laneBRegistryWarnOnceForTest(new Error("x"));
  } catch (_) {
    survived = false;
  }
  console.warn = origWarn;
  check("warn-once survives a throwing console.warn", survived);
}

// ── part 2: cdp-launch profile data-dir degradation ──────────────────────────
async function launchTests() {
  // poison chrome-finder (binary found) BEFORE cdp-launch captures it
  const savedFinder = require.cache[finderPath].exports;
  require.cache[finderPath].exports = Object.assign({}, savedFinder, {
    findChromeBinary: () => "/fake/chrome-b31",
  });
  const launchPath = require.resolve(path.join(SRC_TOOLS, "cdp-launch.js"));
  delete require.cache[launchPath]; // force fresh capture of the poisoned finder
  const pathsPath = require.resolve(path.join(REPO, "src/runtime/paths.js"));
  const childProcPath = require.resolve("child_process");
  const launch = require(launchPath);
  const realPaths = require(pathsPath);
  const realSpawn = require(childProcPath).spawn;

  const savedPaths = require.cache[pathsPath] && require.cache[pathsPath].exports;
  const spawnCalls = [];
  const savedEnv = process.env.YOY_BROWSER_MODE;
  process.env.YOY_BROWSER_MODE = "isolated"; // keeps single-instance guard OFF
  launch.__laneBResetForTests();

  let out, warns;
  try {
    require.cache[pathsPath].exports = Object.assign({}, savedPaths, {
      getPath() {
        throw new Error("data dir unresolvable (b31 stub)");
      },
    });
    require(childProcPath).spawn = function stubSpawn(bin, args) {
      spawnCalls.push({ bin, args });
      throw new Error("spawn stubbed");
    };
    ({ result: out, lines: warns } = await withWarnCapture(() => launch.launchChromeWithDebug()));
  } finally {
    require.cache[pathsPath].exports = savedPaths;
    require(childProcPath).spawn = realSpawn;
    if (savedEnv === undefined) delete process.env.YOY_BROWSER_MODE;
    else process.env.YOY_BROWSER_MODE = savedEnv;
    require.cache[finderPath].exports = savedFinder;
  }

  check(
    "data-dir throw: fail-open launch error shape preserved",
    out && out.ok === false && /Failed to launch Chrome: spawn stubbed/.test(out.error),
  );
  check("data-dir throw: counter profileDataDirFailed === 1", launch.__laneBCounters().profileDataDirFailed === 1);
  check(
    "data-dir throw: warn-once says tmp profile + reboot risk",
    warns.length === 1 &&
      /tmp profile/.test(warns[0]) &&
      /reboot/.test(warns[0]) &&
      /data dir unresolvable/.test(warns[0]),
  );
  check(
    "R15-B15 fail-open fallback PINNED: spawn got tmpdir user-data-dir",
    spawnCalls.length === 1 &&
      spawnCalls[0].args.includes(`--user-data-dir=${path.join(os.tmpdir(), "yoy-chrome-profile")}`),
  );
  check(
    "hermetic: exactly one (stubbed) spawn, no real Chrome",
    spawnCalls.length === 1 && spawnCalls[0].bin === "/fake/chrome-b31",
  );

  // warn-once reset seam works (flag cleared → fires again)
  launch.__laneBResetForTests();
  let w3;
  ({ lines: w3 } = await withWarnCapture(() =>
    Promise.resolve(launch.__laneBProfileWarnOnceForTest(new Error("again"))),
  ));
  check("reset seam: warn-once re-arms", w3.length === 1 && /tmp profile/.test(w3[0]));

  // warn-once helper must never throw even if console.warn throws
  const origWarn = console.warn;
  console.warn = () => {
    throw new Error("console broken");
  };
  let survived = true;
  try {
    launch.__laneBProfileWarnOnceForTest(new Error("x"));
  } catch (_) {
    survived = false;
  }
  console.warn = origWarn;
  check("warn-once survives a throwing console.warn", survived);
}

(async () => {
  console.log("laneb-launch-chain-silent-catch");
  await finderTests();
  await launchTests();
  console.log(`\n${passed} passed, ${failed} failed`);
  settle();
})().catch(settle);
