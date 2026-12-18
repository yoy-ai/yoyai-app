// [LaneB b33 §5] pin test — web-browser-agent-tools silent-catch signals
// Fail-open pinned: reuse failure -> close stale handle -> clean relaunch attempt
// -> structured error (never throws). Counters climb every failure; warn fires
// exactly once (single-flight). Healthy reuse pays zero visibility tax.
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const warns = [];
const origWarn = console.warn;
console.warn = (...a) => warns.push(a.join(" "));

// try/catch harness owned by helpers/try-tally (sole owner; was a byte-identical copy)
const tally = require("./helpers/try-tally")();
const t = tally.t; // call sites stay byte-identical

// Single owner of the harness exit contract. An abrupt hard exit truncates
// piped stdout and strands the CI shard mid-run; setting exitCode restores warn
// and lets the event loop drain on its own.
function settle(err) {
  console.warn = origWarn;
  if (err) console.error("HARNESS ERROR:", err);
  console.log(`\n${tally.pass} passed, ${tally.fail} failed (laneb-wba-tools)`);
  process.exitCode = err || tally.fail > 0 ? 1 : 0;
}

(async () => {
  // Hermetic: data dir -> tmp (audit-log writes land in tmp)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "laneb-wba-tools-"));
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

  // Hermetic: playwright -> fake (a test must never launch a real browser)
  let launchCalls = 0;
  const fakeBrowser = () => ({
    isConnected: () => true,
    close: async () => {},
    pages: () => [],
  });
  const fakePw = {
    chromium: {
      launch: async () => {
        launchCalls += 1;
        throw new Error("launch unavailable in test");
      },
      connectOverCDP: async () => fakeBrowser(),
    },
  };
  const pwPath = require.resolve("playwright");
  require.cache[pwPath] = { id: pwPath, filename: pwPath, loaded: true, exports: fakePw };

  const modPath = require.resolve("../../tools/web-browser-agent-tools.js");
  delete require.cache[modPath];
  const mod = require("../../tools/web-browser-agent-tools.js");
  const AGENT_TOOLS = mod.AGENT_TOOLS;
  const ctr = mod.__laneBCounters;
  const S = require("../../tools/web-browser-agent-session.js").S;

  // ── T1: reuse failure -> counter + warn-once + clean-relaunch fall-through (fail-open)
  S._agentBrowser = fakeBrowser();
  S._agentPage = {
    isClosed: () => false,
    url: () => {
      throw new Error("page url boom");
    },
    goto: async () => {},
  };
  S._agentTier = "isolated";
  const r1 = await AGENT_TOOLS.web_agent_start({ tier: "isolated" });
  t("reuse failure -> structured error (fail-open, never throws)", () => {
    assert.strictEqual(r1.ok, false);
    assert.ok(String(r1.error).includes("Failed to start browser agent"));
  });
  t("reuse failure fell through to clean relaunch (stale handle dropped)", () => {
    assert.strictEqual(launchCalls, 1);
    assert.strictEqual(S._agentBrowser, null);
  });
  t("reuse failure counted + warned once", () => {
    assert.strictEqual(ctr().reuseFailErrors, 1);
    assert.strictEqual(warns.filter((w) => w.includes("web_agent_start session reuse failed")).length, 1);
  });

  // ── T2: second failure — counter climbs, warn stays single-flight
  S._agentBrowser = fakeBrowser();
  S._agentPage = {
    isClosed: () => false,
    url: () => {
      throw new Error("page url boom 2");
    },
    goto: async () => {},
  };
  S._agentTier = "isolated";
  await AGENT_TOOLS.web_agent_start({ tier: "isolated" });
  t("second failure: counter=2, warn still fires exactly once", () => {
    assert.strictEqual(ctr().reuseFailErrors, 2);
    assert.strictEqual(warns.filter((w) => w.includes("web_agent_start session reuse failed")).length, 1);
  });

  // ── T3: healthy reuse — zero visibility tax
  warns.length = 0;
  S._agentBrowser = fakeBrowser();
  S._agentPage = { isClosed: () => false, url: () => "https://reuse-ok.test/", goto: async () => {} };
  S._agentTier = "isolated";
  const r3 = await AGENT_TOOLS.web_agent_start({ tier: "isolated" });
  t("healthy reuse: ok/reused, zero warns, zero counter delta", () => {
    assert.strictEqual(r3.ok, true);
    assert.strictEqual(r3.reused, true);
    assert.strictEqual(ctr().reuseFailErrors, 2);
    assert.strictEqual(warns.length, 0);
  });

  // ── T4: identity-audit fallback catch — source-shape pin
  // (dynamic drive needs a live CDP attach; not hermetic-feasible in this timebox —
  //  the counter + single-flight guard + audit-log fallback are pinned statically.)
  const src = fs.readFileSync(modPath, "utf8");
  t("identity-audit fallback: counter increment inside catch (_) pinned", () => {
    assert.ok(/catch \(_\) \{\s*_identityAuditFailures \+= 1;/.test(src), "counter increment missing");
    assert.ok(/_identityAuditFailures === 1/.test(src), "single-flight guard missing");
    assert.ok(src.includes("identity-check auditLog fallback failed"), "warn tag missing");
  });
  t("identity-audit counter seam starts at zero (untouched by T1-T3)", () => {
    assert.strictEqual(ctr().identityAuditFailures, 0);
  });

  settle();
})().catch(settle);
