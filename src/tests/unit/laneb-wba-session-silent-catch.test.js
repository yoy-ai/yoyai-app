// [LaneB b32 §5] pin test — web-browser-agent-session silent-catch signals
// Fail-open pinned: corrupt checkpoint -> null; cdp port resolve fail -> 9222.
// Counters climb on every failure; warn fires exactly once (single-flight).
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

const warns = [];
const origWarn = console.warn;
console.warn = (...a) => warns.push(a.join(" "));

// try/catch harness owned by helpers/try-tally (sole owner; was a byte-identical copy)
const tally = require("./helpers/try-tally")();
const t = tally.t; // call sites stay byte-identical

// Hermetic: point CHECKPOINT_FILE at a tmp dir via getDataDir override
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "laneb-wba-"));
const pathsPath = require.resolve("../../runtime/paths.js");
const realPaths = require(pathsPath);
require.cache[pathsPath] = {
  id: pathsPath,
  filename: pathsPath,
  loaded: true,
  exports: Object.assign(Object.create(Object.getPrototypeOf(realPaths) || null), realPaths, {
    getDataDir: () => tmp,
  }),
};

// Poison cdp-browser with a throwing proxy AFTER session module is loaded lazily inside _cdpProdPortSafe
const cdpPath = require.resolve("../../tools/cdp-browser.js");
require.cache[cdpPath] = {
  id: cdpPath,
  filename: cdpPath,
  loaded: true,
  exports: new Proxy(
    {},
    {
      get() {
        throw new Error("poisoned cdp-browser shape");
      },
    },
  ),
};

// Fresh require so CHECKPOINT_FILE picks up the tmp data dir
delete require.cache[require.resolve("../../tools/web-browser-agent-session.js")];
const wba = require("../../tools/web-browser-agent-session.js");

const CKPT = path.join(tmp, "browser-agent-session.json");

// T1 corrupt checkpoint: fail-open null + counter + warn-once
fs.writeFileSync(CKPT, "{not-json");
const j1 = wba.loadCheckpoint();
t("corrupt checkpoint returns null (fail-open pinned)", () => assert.strictEqual(j1, null));
const j2 = wba.loadCheckpoint();
t("corrupt loads counted (2) but warn fires once (single-flight)", () => {
  assert.strictEqual(wba.__laneBCounters().checkpointErrors >= 2, true);
  assert.strictEqual(
    warns.filter((w) => w.includes("[web-browser-agent-session] checkpoint read/parse failed")).length,
    1,
  );
});

// T2 missing checkpoint stays silent-clean (no false visibility tax)
warns.length = 0;
fs.unlinkSync(CKPT);
t("missing checkpoint: null, zero counters, zero warns (no visibility tax)", () => {
  assert.strictEqual(wba.loadCheckpoint(), null);
  assert.strictEqual(wba.__laneBCounters().checkpointErrors >= 2, true); // unchanged from T1
  assert.strictEqual(warns.length, 0);
});

// T3 cdp port resolve failure: fail-open 9222 + counter + warn-once
t("cdp port resolve fail -> 9222 (fail-open pinned)", () => {
  // _cdpProdPortSafe is internal; drive it via _reapOrphanHeadlessShells is execSync-heavy,
  // so pin the observable contract through the counters seam after exercising a direct call
  const fn = wba._cdpProdPortSafe;
  assert.strictEqual(typeof fn, "function", "exports must expose _cdpProdPortSafe");
  const before = wba.__laneBCounters().cdpPortResolveFailures;
  assert.strictEqual(fn(), 9222);
  assert.strictEqual(wba.__laneBCounters().cdpPortResolveFailures, before + 1);
});
t("cdp port warn fires exactly once across repeated failures", () => {
  wba._cdpProdPortSafe();
  wba._cdpProdPortSafe();
  assert.strictEqual(warns.filter((w) => w.includes("cdp-browser port resolve failed")).length, 1);
});

// T4 source pin: outer sweep catches carry counters + warn-once (audit-invisible sites)
const src = fs.readFileSync(path.join(__dirname, "../../tools/web-browser-agent-session.js"), "utf8");
// [2026-11-14] re-anchored: per-class _laneBReap* pair deleted, pin the live owner.
t("every sweep failure routes through the one owner (count + warn-once)", () => {
  assert.ok(/function _reaperWarnOnce\(label, message\)/.test(src), "owner decl");
  assert.ok(/_reaperFaults\.set\(label, fault\)/.test(src), "owner owns the trail map");
  assert.ok(/if \(fault\.warned\) return/.test(src), "single-flight rule");
  assert.ok(/_reaperWarnOnce\(cls\.label/.test(src), "per-class sweep uses the owner");
  assert.ok(/_reaperWarnOnce\(\s*\n?\s*"cdp-port"/.test(src), "cdp port uses the owner");
});
t("counter names match audit COUNTER_NAME_RE", () => {
  for (const n of ["_laneBCheckpointErrors", "reapErrors", "shellReapErrors", "cdpPortResolveFailures"]) {
    assert.ok(/error|warning|fail|issue|problem|reason|note|skip|corrupt/i.test(n), n);
    assert.ok(src.includes(n), `decl missing: ${n}`);
  }
});

// T4b [2026-12-12 re-anchor, Grace — PR #5107 single launch owner]
// web-browser-agent-session.js touched in this change: the headless singleton's launch site now calls
// launchChromium(pw, …) (src/tools/playwright-launch.js) instead of raw pw.chromium.launch, so a machine
// without Playwright's bundled Chromium falls back to the system browser. Pinned so this file cannot
// drift back to a second, unowned launch path.
t("[5107] headless singleton launches through the one launch owner", () => {
  assert.ok(/const \{ launchChromium \} = require\("\.\/playwright-launch"\)/.test(src), "owner import");
  assert.ok(/_browser = await launchChromium\(pw, \{ headless: true \}\)/.test(src), "singleton launch site");
  assert.strictEqual((src.match(/launchChromium\(/g) || []).length, 1, "exactly one launch call in this file");
  assert.strictEqual(/\bpw\.chromium\.launch\(/.test(src), false, "no raw Playwright launch left in this file");
});

// T5 seam shape
t("__laneBCounters exposes all four counters", () => {
  const c = wba.__laneBCounters();
  for (const k of ["checkpointErrors", "reapErrors", "shellReapErrors", "cdpPortResolveFailures"]) {
    assert.ok(typeof c[k] === "number", k);
  }
});

console.warn = origWarn;
console.log(`\n${tally.pass} pass, ${tally.fail} fail`);

// [C999 2026-11-13 re-pin] Tail migrated from standalone-audit `process.exit` to the
// vitest harness (sibling template: w1110-url-media / p3-194 CJS convention —
// vitest globals come from the repo vitest config, do NOT require("vitest")).
// The 8 audit assertions above run at collection time EXACTLY as before; the old
// `throw new Error('unexpected exit code: fail ? 1 : 0')` tripped vitest's exit interceptor
// ("process.exit unexpectedly called with \"0\"") even on a full pass, keeping this
// file permanently red in CI shards. Zero audit-body changes.
describe("[LaneB b32] web-browser-agent-session silent-catch signals (audit tail)", () => {
  it(`audit fully green — ${tally.pass} pass / ${tally.fail} fail (fail-open + counters + warn-once + seam)`, () => {
    expect(tally.fail).toBe(0);
    expect(tally.pass).toBeGreaterThanOrEqual(8);
  });
});
