"use strict";
/**
 * R78 — C76 P1 getSystemOverview fusion guards (PC Automation Fusion, AME Cycle 76)
 * Spec: /Users/macmini1/YOY/HugoDay/AME/specs/pc-automation-fusion.md (P1)
 * Contract: ONE call fuses desktop windows + CDP browser tabs + a11y digest.
 *   G1 fusion module exists + exports the API
 *   G2 runtime BEHAVIOUR — all sources ok (probe-gated: closed port ⇒ unavailable, never launched)
 *   G3 runtime BEHAVIOUR — fail-soft: one dead source never kills the call
 *   G4 runtime BEHAVIOUR — a11y omitted ⇒ unavailable (not a crash)
 *   G5 browser source NEVER launches (probe-gated — port closed ⇒ no ensureChromeWithDebug)
 *   G6 mixin wiring — _getSystemOverview exists on the prototype, dispatch case present
 *   G7 LLM wiring — def in perception pack + all 4 tools.js maps + security lists
 * Fixture-free (56c7bf65 standard): pure injected probes, zero gitignored deps.
 */
const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const MOD = path.join(ROOT, "src", "tools", "system-overview.js");
const { getSystemOverview } = require(MOD);

// ── helpers: fake sources (deterministic, zero system calls) ────────────────
const okGetWindows = async () => ({
  success: true,
  windows: [{ title: "Finder" }, { title: "Xcode" }, { title: "Terminal" }],
});
const deadGetWindows = async () => ({ success: false, error: "boom" });
const okA11y = async () => ({ success: true, elements: 7, tree: "@e1 window" });
const hungGetWindows = () => new Promise(() => {}); // never resolves
const hungA11y = () => new Promise(() => {});

// Deterministic browser-port probe: control CDP availability without touching
// the real machine. isCDPPortOpen lives in cdp-state (cdp-browser re-exports).
function withCdpPort(open, fn) {
  const cdpStatePath = require.resolve(path.join(ROOT, "src", "tools", "cdp-state.js"));
  const cached = require.cache[cdpStatePath];
  delete require.cache[cdpStatePath];
  const real = require(cdpStatePath);
  const origOpen = real.isCDPPortOpen;
  real.isCDPPortOpen = async () => open;
  // cdp-browser captured its own reference at require time — patch through the
  // module cache it actually uses (it re-exports the same object).
  const cdpBrowserPath = require.resolve(path.join(ROOT, "src", "tools", "cdp-browser.js"));
  const cb = require.cache[cdpBrowserPath]?.exports;
  const origCbOpen = cb ? cb.isCDPPortOpen : undefined;
  if (cb) cb.isCDPPortOpen = real.isCDPPortOpen;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      real.isCDPPortOpen = origOpen;
      if (cb && origCbOpen) cb.isCDPPortOpen = origCbOpen;
      if (cached) require.cache[cdpStatePath] = cached;
      else delete require.cache[cdpStatePath];
    });
}

describe("R78 C76 getSystemOverview fusion", () => {
  test("G1: fusion module exports getSystemOverview and requires cleanly", () => {
    expect(fs.existsSync(MOD)).toBe(true);
    expect(typeof getSystemOverview).toBe("function");
  });

  test("G2: runtime — port closed ⇒ browser unavailable, desktop+a11y ok, fused summary", async () => {
    const r = await withCdpPort(false, () =>
      getSystemOverview({ getWindows: okGetWindows, a11ySnapshot: okA11y, timeoutMs: 300 }),
    );
    expect(r.success).toBe(true);
    expect(r.tool).toBe("get_system_overview");
    expect(r.sources.desktop).toEqual({
      status: "ok",
      count: 3,
      windows: ["Finder", "Xcode", "Terminal"],
    });
    expect(r.sources.browser.status).toBe("unavailable");
    expect(r.sources.browser.reason).toBe("no-debug-browser");
    expect(r.sources.a11y.status).toBe("ok");
    expect(r.summary).toEqual({
      desktopWindows: 3,
      browserWindows: 0,
      browserTabs: 0,
      a11y: "ok",
    });
  });

  test("G3: runtime — fail-soft: dead desktop source + hung a11y never kill the call", async () => {
    const r = await withCdpPort(false, () =>
      getSystemOverview({ getWindows: deadGetWindows, a11ySnapshot: hungA11y, timeoutMs: 200 }),
    );
    expect(r.success).toBe(true);
    expect(r.sources.desktop.status).toBe("unavailable");
    expect(r.sources.desktop.error).toBe("boom");
    expect(r.sources.a11y.status).toBe("timeout");
    expect(r.summary.a11y).toBe("timeout");
  });

  test("G4: runtime — a11y omitted ⇒ unavailable (no crash), desktop still fused", async () => {
    const r = await withCdpPort(false, () => getSystemOverview({ getWindows: okGetWindows, timeoutMs: 200 }));
    expect(r.success).toBe(true);
    expect(r.sources.a11y).toEqual({ status: "unavailable", reason: "no-a11y-bridge" });
    expect(r.sources.desktop.status).toBe("ok");
  });

  test("G5: browser source is PROBE-GATED — port closed ⇒ listWindows never called, nothing launched", async () => {
    let launched = false;
    const cdpBrowserPath = require.resolve(path.join(ROOT, "src", "tools", "cdp-browser.js"));
    const cb = require.cache[cdpBrowserPath]?.exports;
    const origList = cb.listWindows;
    cb.listWindows = async () => {
      launched = true;
      return { ok: true, windows: [] };
    };
    const r = await withCdpPort(false, () => getSystemOverview({ getWindows: okGetWindows, timeoutMs: 200 })).finally(
      () => {
        cb.listWindows = origList;
      },
    );
    expect(launched).toBe(false); // the whole point: NEVER launch to look
    expect(r.sources.browser.status).toBe("unavailable");
  });

  test("G6: mixin wiring — prototype method + dispatch case + category + enable list", () => {
    const mix = fs.readFileSync(path.join(ROOT, "src", "tool-handlers", "a11y-tools.js"), "utf8");
    expect(mix).toContain("ToolExecutor.prototype._getSystemOverview = async function");
    expect(mix).toContain('require("../tools/system-overview")');
    const ex = fs.readFileSync(path.join(ROOT, "src", "tool-executor.js"), "utf8");
    const preludeMod = fs.readFileSync(path.join(ROOT, "src", "tool-handlers", "executor-prelude-family.js"), "utf8"); // [AME C554] permission/category map moved with the prelude band
    const enabledSetMod = fs.readFileSync(path.join(ROOT, "src", "tool-handlers", "tool-enabled-set.js"), "utf8"); // [AME C484] enable list extracted here
    expect(ex).toContain('case "get_system_overview":');
    expect(preludeMod).toContain('get_system_overview: "desktopAutomation"');
    const enableHits =
      (ex.match(/"get_system_overview",/g)?.length || 0) +
      (enabledSetMod.match(/"get_system_overview",/g)?.length || 0);
    expect(enableHits).toBe(1); // enable list entry — exactly one, now in tool-enabled-set.js [AME C484 re-pin]
  });

  test("G7: LLM wiring — def in perception pack, 4 tools.js maps, security delete list", async () => {
    const pack = fs.readFileSync(path.join(ROOT, "src", "runtime", "sdk", "tool-defs-perception.js"), "utf8");
    expect(pack).toContain("const getSystemOverview = {");
    expect(pack).toContain('execTool("get_system_overview", {})');
    expect(pack).toContain("  getSystemOverview,\n");
    // [AME u211 split] tools.js is a 54-line facade now: the tier/agent tables
    // and the group builder live in ./tools/*.js, and the security delete list +
    // the doc string moved with the agent table. Read the owners, not the facade —
    // the intent (one entry per map, one delete-list hit, one description) is
    // unchanged, and the facade must still re-export the tables.
    const owners = ["tool-tables-tier.js", "tool-tables-agents.js", "tool-groups.js"].map((f) =>
      fs.readFileSync(path.join(ROOT, "src", "runtime", "sdk", "tools", f), "utf8"),
    );
    const ownerSrc = owners.join("\n");
    const compositionSrc = fs.readFileSync(
      path.join(ROOT, "src", "runtime", "sdk", "tools", "tool-composition.js"),
      "utf8",
    );
    const facade = fs.readFileSync(path.join(ROOT, "src", "runtime", "sdk", "tools.js"), "utf8");
    expect(facade).toContain('require("./tools/tool-tables-tier")');
    const maps = ownerSrc.match(/get_system_overview: getSystemOverview/g) || [];
    expect(maps.length).toBe(4); // TOOLS_CORE desktop, DESKTOP_AGENT, yoy-health, specialists
    expect(compositionSrc).toContain('"get_system_overview",'); // security filter delete list
    expect(ownerSrc).toContain("get_system_overview — ONE call");
    // def resolves through the real aggregator and is shaped like every other tool
    const defs = require(path.join(ROOT, "src", "runtime", "sdk", "tool-defs.js"));
    const d = defs.getSystemOverview;
    expect(typeof d.description).toBe("string");
    expect(d.inputSchema).toBeTruthy();
    expect(typeof d.execute).toBe("function");
    // END-TO-END dispatch proof (W37 ghost-tool lesson): def.execute() must reach
    // the executor seam with the exact tool name — stub the seam, run the real def.
    const { execTool, setExecutor } = require(path.join(ROOT, "src", "runtime", "sdk", "tool-state.js"));
    let dispatched = null;
    setExecutor({
      executeTool: async (name, args) => {
        dispatched = { name, args };
        return { success: true };
      },
    });
    const execResult = await d.execute({});
    expect(execResult.success).toBe(true);
    expect(dispatched).toEqual({ name: "get_system_overview", args: {} });
  });

  test("G8: getWindows is the one hard contract — missing source is a loud failure", async () => {
    const r = await getSystemOverview({});
    expect(r.success).toBe(false);
    expect(r.error).toContain("getWindows");
  });

  test("G9: hung desktop source is timeout-raced, not awaited forever", async () => {
    const r = await withCdpPort(false, () =>
      getSystemOverview({ getWindows: hungGetWindows, a11ySnapshot: okA11y, timeoutMs: 150 }),
    );
    expect(r.success).toBe(true);
    expect(r.sources.desktop.status).toBe("timeout");
  });
});
