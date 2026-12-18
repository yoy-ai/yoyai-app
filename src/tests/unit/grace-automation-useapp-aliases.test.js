"use strict";
/**
 * use_app — action aliases + unique-candidate app-name resolve.
 * ─────────────────────────────────────────────────────────────────────
 * ROOT CAUSE (2026-12-12 audit, agent-traces): 111 "unknown action" use_app calls
 * = 43.2% of ALL failed use_app calls. And "chrome" failed 41 times with the
 * answer already printed ("Did you mean: Google Chrome?") — the model had to
 * spend a second call.
 *
 * Both behaviours are exercised through the REAL use_app executor that
 * AppControlEngine._registerUseAppTool hands to the registry. No disk, no app
 * scan: the harness map is seeded and `ran` records what reached a harness.
 */
const fs = require("fs");
const path = require("path");

const MODULE = path.join(__dirname, "..", "..", "app-control", "index.js");
const MAP = path.join(__dirname, "..", "..", "app-control", "app-capability-map.js");
const CDP = path.join(__dirname, "..", "..", "app-control", "harness-cdp-actions.js");

/** Same surface DynamicToolRegistry exposes to the engine. */
function fakeRegistry() {
  const tools = new Map();
  return {
    tools,
    register(name, schema, executor, meta) {
      tools.set(name, { schema, executor, meta });
    },
    update(name, schemaPatch, executorFn) {
      const t = tools.get(name);
      if (!t) return;
      tools.set(name, { ...t, schema: { ...t.schema, ...schemaPatch }, executor: executorFn || t.executor });
    },
    has: (n) => tools.has(n),
    get: (n) => tools.get(n),
    size: () => tools.size,
    getNames: () => Array.from(tools.keys()),
  };
}

/** Seed an engine, then register the PRODUCTION use_app executor. */
async function buildEngine(appNames, ran = []) {
  delete require.cache[require.resolve(MODULE)];
  const { AppControlEngine } = require(MODULE);
  const engine = new AppControlEngine({ config: { security: { desktopAutomation: true, appControl: true } } });
  engine._harnesses = new Map();
  for (const n of appNames) {
    engine._harnesses.set(n, async (args) => {
      ran.push(n + "|" + args.action);
      return "ran:" + args.action;
    });
    engine._discovered.set(n, { appPath: "/x/" + n, method: "test" });
  }
  // Keep the test off the disk: no on-demand harness build, no app scan.
  engine._generateOnDemand = async () => null;
  engine._getOrGenerateContextDoc = async () => "";
  engine._scanInstalledApps = async () => {};
  engine._buildHarnesses = async () => {};
  engine._saveDiscovery = async () => {};
  const reg = fakeRegistry();
  await engine._registerUseAppTool(reg);
  return { engine, run: reg.tools.get("use_app").executor };
}

/** { key → target } read out of the ACTION_ALIASES source table. */
function aliasTable() {
  const src = fs.readFileSync(MODULE, "utf8");
  const m = src.match(/const ACTION_ALIASES = \{([\s\S]*?)\n\};/);
  expect(m).toBeTruthy();
  const body = m[1]
    .split("\n")
    .filter((l) => !l.trim().startsWith("//"))
    .join("\n");
  const table = {};
  for (const k of Array.from(body.matchAll(/([a-z_]+):\s*"([a-z_]+)"/g))) table[k[1]] = k[2];
  return table;
}

/** Every real action name a harness can route to (capability map + CDP arms). */
function realActionNames() {
  const { APP_CAPABILITY_MAP, EXPANDED_MAC_APPS } = require(MAP);
  const real = new Set();
  const walk = (v) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (v && typeof v === "object") {
      for (const k of Object.keys(v)) {
        if (k === "actions" && v[k] && typeof v[k] === "object")
          Object.keys(v[k]).forEach((a) => real.add(a.toLowerCase()));
        walk(v[k]);
      }
    }
  };
  walk(APP_CAPABILITY_MAP);
  walk(EXPANDED_MAC_APPS);
  // CDP arms: two-space key with a function body. (`js: null` is itself an alias.)
  for (const k of Array.from(fs.readFileSync(CDP, "utf8").matchAll(/^ {2}([a-z_]+):\s*async\b/gm))) real.add(k[1]);
  return real;
}

describe("use_app — action aliases (model-emitted name → ONE real action)", () => {
  it("maps every measured top offender to a real action", () => {
    const t = aliasTable();
    const expected = {
      js: "execute_js",
      list_tabs: "tab_list",
      get_tabs: "tab_list",
      tabs: "tab_list",
      get_active_tab: "get_url",
      get_current_tab: "get_url",
    };
    expect(t).toMatchObject(expected);
  });

  it("no alias whose target would act without a target the model never gave", () => {
    // "Google Chrome" tab_switch defaults to index 1 and navigate defaults to
    // google.com: either alias would move the user's browser on a bare word.
    const t = aliasTable();
    for (const k of ["activate", "activate_tab", "tab_activate", "tab_navigate", "take_screenshot"]) {
      expect(t[k], k + " must not be an alias").toBeUndefined();
    }
    expect(t["list tabs"]).toBeUndefined();
    expect(t["list-tabs"]).toBeUndefined();
  });

  it("every alias TARGET is an action a harness can really route to", () => {
    // An alias that points at a nonexistent action is worse than no alias.
    const real = realActionNames();
    expect(real.size).toBeGreaterThan(50);
    const dangling = Object.entries(aliasTable())
      .filter(([, target]) => !real.has(target))
      .map(([k, v]) => k + "→" + v);
    expect(dangling).toEqual([]);
  });

  it("an alias KEY never shadows a real action name (a correct call is never rewritten)", () => {
    const real = realActionNames();
    const keys = Object.keys(aliasTable());
    // 9 shipped before this change + 5 measured tab names. Exact on purpose:
    // adding a key is a behaviour change and must be a deliberate line here.
    expect(keys.length).toBe(14);
    const clashes = keys.filter((k) => real.has(k));
    expect(clashes).toEqual([]);
  });

  it("the module loads without throwing", () => {
    delete require.cache[require.resolve(MODULE)];
    expect(() => require(MODULE)).not.toThrow();
  });

  it("lower-cases the action name before lookup", async () => {
    const ran = [];
    const { run } = await buildEngine(["Google Chrome"], ran);
    const r = await run({ app: "Google Chrome", action: "LIST_TABS" });
    expect(String(r)).toBe("ran:tab_list");
    expect(ran).toEqual(["Google Chrome|tab_list"]);
  });

  it("on an app that does not offer the target, the alias is NOT applied (honest error, not a different failing call)", async () => {
    // The real map: "Microsoft Edge" has no tab_list.
    const ran = [];
    const { run } = await buildEngine(["Microsoft Edge"], ran);
    await run({ app: "Microsoft Edge", action: "list_tabs" });
    await run({ app: "Microsoft Edge", action: "js", js: "1+1" });
    expect(ran).toEqual(["Microsoft Edge|list_tabs", "Microsoft Edge|execute_js"]);
  });

  it("a correct, unaliased action name reaches the harness unchanged", async () => {
    const ran = [];
    const { run } = await buildEngine(["Google Chrome"], ran);
    await run({ app: "Google Chrome", action: "tab_list" });
    await run({ app: "Google Chrome", action: "navigate", url: "https://example.com" });
    expect(ran).toEqual(["Google Chrome|tab_list", "Google Chrome|navigate"]);
  });
});

describe("use_app — app name: exactly ONE match is used, 2+ stay a question", () => {
  it('"chrome" runs the "Google Chrome" harness when it is the only match (was 41 failures)', async () => {
    const ran = [];
    const { run } = await buildEngine(["Google Chrome", "Notes", "Mail"], ran);
    const r = await run({ app: "chrome", action: "get_url" });
    expect(String(r)).toBe("ran:get_url");
    expect(ran).toEqual(["Google Chrome|get_url"]);
  });

  it("resolves on the FIRST call — no second 'Did you mean' round trip", async () => {
    const ran = [];
    const { run } = await buildEngine(["Google Chrome", "Notes"], ran);
    const r = await run({ app: "chrome", action: "get_url" });
    expect(String(r)).not.toMatch(/not found|Did you mean/);
    expect(ran).toHaveLength(1);
  });

  it("a 2-way match still asks (never silently picks one)", async () => {
    const ran = [];
    const { run } = await buildEngine(["Google Chrome", "Chrome Canary", "Notes"], ran);
    const r = String(await run({ app: "chrome", action: "get_url" }));
    expect(r).toMatch(/Did you mean/);
    expect(r).toContain("Google Chrome");
    expect(r).toContain("Chrome Canary");
    expect(ran).toEqual([]);
  });

  it("ONE suggestion that does not contain the whole query is still a question (no 4-char-prefix grabs)", async () => {
    const ran = [];
    // _suggestApps offers "Notes" for "notex" via its 4-char prefix rule.
    const { run } = await buildEngine(["Notes"], ran);
    const r = String(await run({ app: "notex", action: "get_text" }));
    expect(r).toMatch(/Did you mean: Notes/);
    expect(ran).toEqual([]);
  });

  it("creates no phantom harness under the short name", async () => {
    const ran = [];
    const { engine, run } = await buildEngine(["Google Chrome", "Notes"], ran);
    await run({ app: "chrome", action: "get_url" });
    expect(engine._harnesses.has("chrome")).toBe(false);
    expect(Array.from(engine._harnesses.keys())).toEqual(["Google Chrome", "Notes"]);
  });

  it("an unknown app still returns the not-found message with the list hint", async () => {
    const ran = [];
    const { run } = await buildEngine(["Notes"], ran);
    const r = String(await run({ app: "zzzz", action: "get_text" }));
    expect(r).toMatch(/not found/);
    expect(r).toMatch(/"app": "list"/);
    expect(ran).toEqual([]);
  });
});
