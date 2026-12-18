/**
 * laneb-failure-patterns-a11y-probe-silent-catch.test.js — Lane B §5 pin tests (2026-11-09)
 *
 * Pins the silent-catch fixes in failure-patterns.js + a11y-bridge(.js / -windows.js):
 *   • _load() corrupt JSON  → counter storeLoadFailed=1, ONE warn, empty store returned (fail-open)
 *   • _load() ENOENT        → NO counter, NO warn (cold-start is the expected path)
 *   • backfill() bad line   → counter backfillSkippedLines=1, warn-once, skipped in payload
 *   • a11y-bridge probe throw → _available===false (fail-open), counter probeFailed=1, warn-once
 *   • windows bridge probe throw → _available===false, counter probeFailed=1, warn-once
 *   • healthy paths → zero visibility tax (no counters, no warns)
 *
 * Plain CommonJS harness (same style as laneb-session-bridge-silent-catch.test.js).
 * Run: node src/tests/unit/laneb-failure-patterns-a11y-probe-silent-catch.test.js
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");

const TEST_TMP = fs.mkdtempSync(path.join(os.tmpdir(), "laneb-fpa-"));
let passed = 0,
  failed = 0;
const failures = [];

function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed++;
      console.log(`  ✓ ${name}`);
    })
    .catch((e) => {
      failed++;
      failures.push({ name, error: e });
      console.log(`  ✗ ${name}\n      ${e && e.message}`);
    });
}

// ── exit contract: ONE owner ───────────────────────────────────────────────
// Two bare process.exit() calls used to truncate piped stdout (losing the
// "n passed, m failed" verdict line) and strand a CI shard mid-run. Setting
// exitCode lets the event loop drain all output on its own.
function settle(hard) {
  process.exitCode = hard || failed > 0 ? 1 : 0;
}

// ── warn-capture helper ────────────────────────────────────────────────────
// Captures BOTH channels: console.warn (a11y bridges) and process.stderr.write
// (runtime/logger.js writes warnings straight to stderr, not console).
function captureWarns() {
  const orig = console.warn;
  const origWrite = process.stderr.write.bind(process.stderr);
  const lines = [];
  console.warn = (...a) => {
    lines.push(a.join(" "));
  };
  process.stderr.write = (chunk, ...rest) => {
    if (typeof chunk === "string") lines.push(chunk);
    return true;
  };
  return {
    lines,
    restore() {
      console.warn = orig;
      process.stderr.write = origWrite;
    },
  };
}

// ── temp store + warn capture: ONE owner for BOTH directions ─────────────
// Six tests hand-copied the same acquire/release pair: mkdtemp (+ system/),
// patch console.warn AND process.stderr.write, then in finally restore both
// writers, drop YOY_DATA_DIR and rmSync. A missed copy strands a temp dir in
// CI or leaves the stderr override installed, so later warns vanish into the
// dead write. `dir:false` = warn capture only (a11y bridges need no store).
function sandbox(name, { dir = true, system = false } = {}) {
  const root = dir ? fs.mkdtempSync(path.join(TEST_TMP, `${name}-`)) : null;
  if (root && system) fs.mkdirSync(path.join(root, "system"), { recursive: true });
  const cap = captureWarns();
  if (root) process.env.YOY_DATA_DIR = root;
  return {
    dir: root,
    cap,
    tag: (t) => cap.lines.filter((l) => l.includes(t)),
    dispose() {
      cap.restore();
      if (!root) return;
      delete process.env.YOY_DATA_DIR;
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

// ── fresh module loader (module state: _store, globalThis warn-flags) ─────
function freshRequire(relPath) {
  const abs = require.resolve(relPath);
  delete require.cache[abs];
  delete globalThis.__yoyFailurePatternsLaneBWarned;
  delete globalThis.__yoyA11yBridgeLaneBWarned;
  delete globalThis.__yoyWinA11yBridgeLaneBWarned;
  return require(relPath);
}

(async () => {
  console.log("laneb-failure-patterns-a11y-probe-silent-catch");

  // ═══ failure-patterns.js ══════════════════════════════════════════════
  await test("fp: corrupt patterns file → storeLoadFailed=1 + warn-once + empty store (fail-open)", async () => {
    const sb = sandbox("corrupt", { system: true });
    try {
      // _dataDir() reads YOY_DATA_DIR lazily per call, so the env set by
      // sandbox() before require() is what _load() will resolve.
      fs.writeFileSync(path.join(sb.dir, "system", "failure-patterns.json"), "{ NOT VALID JSON !!!", "utf8");
      const fp = freshRequire("../../tools/failure-patterns.js");
      fp.__laneBResetForTest();
      const stats1 = fp.getStats();
      const c1 = fp.__laneBCounters.storeLoadFailed;
      // getStats triggers _load; corrupt → counter≥1, stats still served (fail-open)
      assert.ok(c1 >= 1, `expected storeLoadFailed≥1, got ${c1}`);
      assert.strictEqual(sb.tag("[FailurePatterns]").length, 1, "expected exactly 1 warn");
      // fail-open: stats object still returned with zeroed totals
      assert.ok(stats1 && typeof stats1 === "object", "getStats must still return an object");
      // second load — warn-once: no new warn
      fp.search("anything");
      assert.strictEqual(sb.tag("[FailurePatterns]").length, 1, "warn must fire exactly once (warn-once)");
      assert.strictEqual(fp.__laneBCounters.storeLoadFailed, 1, `counter exact=1, got ${fp.__laneBCounters.storeLoadFailed}`);
    } finally {
      sb.dispose();
    }
  });

  await test("fp: ENOENT (first-run cold start) → zero counters, zero warns (silent by design)", async () => {
    const sb = sandbox("cold");
    try {
      const fp = freshRequire("../../tools/failure-patterns.js");
      fp.__laneBResetForTest();
      fp.getStats(); // file does not exist → ENOENT path
      assert.strictEqual(fp.__laneBCounters.storeLoadFailed, 0, "ENOENT must NOT count as storeLoadFailed");
      assert.strictEqual(sb.tag("[FailurePatterns]").length, 0, "ENOENT must be completely silent");
    } finally {
      sb.dispose();
    }
  });

  await test("fp: backfill bad JSONL line → backfillSkippedLines + warn-once + skipped in payload", async () => {
    const sb = sandbox("backfill");
    try {
      const fp = freshRequire("../../tools/failure-patterns.js");
      fp.__laneBResetForTest();
      const good = JSON.stringify({ toolName: "web_click", error: "timeout", args: { sel: "#a" }, ts: Date.now() });
      const jsonl = path.join(sb.dir, "backfill.jsonl");
      fs.writeFileSync(jsonl, [good, "{BROKEN LINE", good].join("\n") + "\n", "utf8");
      const res = fp.backfill(jsonl);
      assert.strictEqual(res.success, true, "backfill must stay fail-open (success:true)");
      assert.strictEqual(res.ingested, 2, `ingested=2, got ${res.ingested}`);
      assert.strictEqual(res.skipped, 1, `skipped=1, got ${res.skipped}`);
      assert.ok(fp.__laneBCounters.backfillSkippedLines >= 1, "backfillSkippedLines counter must be ≥1");
      assert.ok(sb.tag("[FailurePatterns]").length >= 1, "at least one warn expected for skipped line");
    } finally {
      sb.dispose();
    }
  });

  await test("fp: happy path (valid store) → zero visibility tax", async () => {
    const sb = sandbox("happy", { system: true });
    try {
      const store = path.join(sb.dir, "system", "failure-patterns.json");
      fs.writeFileSync(store, JSON.stringify({ patterns: [], stats: { totalIngested: 3, totalRecovered: 1 } }), "utf8");
      const fp = freshRequire("../../tools/failure-patterns.js");
      fp.__laneBResetForTest();
      fp.getStats();
      assert.strictEqual(fp.__laneBCounters.storeLoadFailed, 0, "no counter on happy path");
      assert.strictEqual(sb.cap.lines.length, 0, "no warns on happy path");
    } finally {
      sb.dispose();
    }
  });

  // ═══ a11y-bridge.js ═══════════════════════════════════════════════════
  await test("a11y: probe throw → _available=false (fail-open) + probeFailed=1 + warn-once", async () => {
    const { A11yBridge } = freshRequire("../../tools/a11y-bridge.js");
    const b = new A11yBridge({ helperPath: "/usr/bin/definitely-not-a11y" });
    b.__laneBResetForTest();
    const sb = sandbox("a11y", { dir: false });
    try {
      b._exec = async () => {
        throw new Error("spawn EACCES (pin)");
      };
      const avail = await b.isAvailable();
      assert.strictEqual(avail, false, "probe failure must still resolve false (fail-open)");
      assert.strictEqual(b.__getLaneBProbeCounters().probeFailed, 1, "probeFailed counter exact=1");
      const wl = sb.tag("[A11yBridge]");
      assert.strictEqual(wl.length, 1, "exactly one warn");
      assert.ok(wl[0].includes("spawn EACCES"), "warn carries the underlying error");
      // cached — second call must not warn again nor re-probe
      const avail2 = await b.isAvailable();
      assert.strictEqual(avail2, false, "cached false stays false");
      assert.strictEqual(sb.tag("[A11yBridge]").length, 1, "warn-once pinned");
      assert.strictEqual(b.__getLaneBProbeCounters().probeFailed, 1, "no double-count while cached");
    } finally {
      sb.dispose();
    }
  });

  // ═══ a11y-bridge-windows.js ═══════════════════════════════════════════
  await test("win-a11y: probe throw → _available=false + probeFailed=1 + warn-once (fail-open pinned)", async () => {
    const WindowsA11yBridge = freshRequire("../../tools/a11y-bridge-windows.js");
    const b = new WindowsA11yBridge({ useWorker: false });
    b._isWindows = true; // force probe path on this test machine
    b.__laneBResetForTest();
    const sb = sandbox("win-a11y", { dir: false });
    try {
      b._runPowerShell = async () => {
        throw new Error("PowerShell blocked (pin)");
      };
      const avail = await b.isAvailable();
      assert.strictEqual(avail, false, "probe failure must still resolve false (fail-open)");
      assert.strictEqual(b.__getLaneBProbeCounters().probeFailed, 1, "probeFailed counter exact=1");
      const wl = sb.tag("[WindowsA11yBridge]");
      assert.strictEqual(wl.length, 1, "exactly one warn");
      const avail2 = await b.isAvailable();
      assert.strictEqual(avail2, false);
      assert.strictEqual(sb.tag("[WindowsA11yBridge]").length, 1, "warn-once pinned");
    } finally {
      sb.dispose();
    }
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) {
    failures.forEach((f) => console.log(`FAILED: ${f.name} :: ${f.error && f.error.stack}`));
  }
  fs.rmSync(TEST_TMP, { recursive: true, force: true });
  settle();
})().catch((e) => {
  console.error("HARNESS ERROR", e);
  settle(true);
});
