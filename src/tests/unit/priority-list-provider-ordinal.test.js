/**
 * priority-list-provider-ordinal.test.js
 *
 * Pins the 2026-11-30 dispatch: "The routing list is read as numbers, and the provider name in it
 * is decoration."
 *
 * MEASURED BEFORE THE FIX (Brian's live config 14:55; apiKeys 0..5 zai-coding / 6 deepseek / 7 openai):
 *   priorityList = ["zai-coding:0","zai-coding:1","zai-coding:2","zai-coding:3","deepseek:4","openai:5"]
 *   resolve() -> zai,zai,zai,zai,zai,zai,deepseek,openai     <-- first SIX routes are zai-coding
 *   activeRouteKey -> zai-coding:<hash>                       <-- "deepseek:4" became a zai key
 *
 * Both parse sites did the same thing (index in, provider name ignored):
 *   src/chatroom/smart-router.js                    — _listedRoutes / _appendUnlistedRoutes
 *   src/renderer/js/channel-tools-integrations.js   — _primaryFromPriorityList / _resolvePreferredProvider
 *
 * CONTRACT: an entry "provider:N" means the Nth key BELONGING TO THAT PROVIDER. A stale number must
 * never hand the turn to another provider — that is how a declared DeepSeek fallback silently became a
 * sixth zai attempt, and how long turns ended with "plan exhausted, circuit breaker open".
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import vm from "vm";

const ROUTER = path.resolve(__dirname, "../../chatroom/smart-router.js");
const RESOLVER = path.resolve(__dirname, "../../shared/priority-list-resolver.js");
const RENDERER = path.resolve(__dirname, "../../renderer/js/channel-tools-integrations.js");
const INDEX_HTML = path.resolve(__dirname, "../../renderer/index.html");

const SmartRouterModule = require(ROUTER);
const SmartRouter = SmartRouterModule.SmartRouter || SmartRouterModule;
const PL = require(RESOLVER);

/** The exact apiKeys shape measured on Brian's config: six zai-coding keys, then deepseek, then openai. */
function brianKeys() {
  const keys = [];
  for (let i = 0; i <= 5; i++) keys.push({ provider: "zai-coding", key: `zai-${i}`, model: "glm-5.3" });
  keys.push({ provider: "deepseek", key: "ds-6", model: "deepseek-flash" });
  keys.push({ provider: "openai", key: "oa-7", model: "gpt-4o-mini" });
  return keys;
}

const BRIAN_LIST = ["zai-coding:0", "zai-coding:1", "zai-coding:2", "zai-coding:3", "deepseek:4", "openai:5"];

const router = () => new SmartRouter();

/**
 * Extract a top-level `function name(...) { ... }` from source text by brace matching.
 * String-, template- and comment-aware: the bodies below contain "{}" literals and em-dashes, and a
 * naive counter stops on the first brace inside a string (that is what produced "Unexpected
 * identifier 'window'" on the first RED run).
 */
function extractFn(src, name) {
  const marker = `function ${name}(`;
  let start = src.indexOf(marker);
  if (start === -1) throw new Error(`function ${name} not found`);
  // Include a leading `async `: an async body contains `await`, and extracting it without the modifier
  // makes `await window.YOY...` parse as identifier + identifier ("Unexpected identifier 'window'").
  if (src.slice(Math.max(0, start - 6), start) === "async ") start -= 6;
  let i = src.indexOf("{", start);
  let depth = 0;
  let mode = null; // "'" | '"' | "`" | "//" | "/*"
  for (; i < src.length; i++) {
    const c = src[i];
    const n = src[i + 1];
    if (mode === "//") {
      if (c === "\n") mode = null;
      continue;
    }
    if (mode === "/*") {
      if (c === "*" && n === "/") {
        mode = null;
        i++;
      }
      continue;
    }
    if (mode === "'" || mode === '"' || mode === "`") {
      if (c === "\\") {
        i++;
        continue;
      }
      if (c === mode) mode = null;
      continue;
    }
    if (c === "/" && n === "/") {
      mode = "//";
      i++;
      continue;
    }
    if (c === "/" && n === "*") {
      mode = "/*";
      i++;
      continue;
    }
    if (c === "'" || c === '"' || c === "`") {
      mode = c;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced braces for ${name}`);
}

/** Run the renderer's routing helpers in a sandbox with the globals the file:// page provides. */
function loadRendererFns(apiKeys, cfg) {
  const src = fs.readFileSync(RENDERER, "utf8");
  const ctx = {
    apiKeys: apiKeys,
    console: { warn() {}, log() {} },
    localStorage: { getItem: () => "{}" },
    window: { YOY: { loadConfig: async () => cfg || {} } },
    setTimeout,
    clearTimeout,
  };
  ctx.globalThis = ctx;
  ctx.YoyPriorityList = PL; // what the <script> tag puts on the page
  vm.createContext(ctx);
  const code = [
    extractFn(src, "_primaryFromPriorityListFor"),
    extractFn(src, "_primaryFromPriorityList"),
    extractFn(src, "_resolvePreferredProvider"),
  ].join("\n");
  vm.runInContext(code, ctx);
  return {
    primaryFromPriorityList: ctx._primaryFromPriorityList,
    resolvePreferredProvider: ctx._resolvePreferredProvider,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// The dispatch's before/after table, asserted as behaviour.
// ─────────────────────────────────────────────────────────────────────────────
describe("Brian's live priorityList — the declared provider wins", () => {
  it("resolves every entry to the provider it NAMES (deepseek:4 is not a zai key)", () => {
    const res = router().resolve(brianKeys(), { priorityList: BRIAN_LIST, autoFailover: false });
    const providers = res.orderedKeys.map((k) => k.provider);

    expect(providers.slice(0, 6)).toEqual([
      "zai-coding",
      "zai-coding",
      "zai-coding",
      "zai-coding",
      "deepseek",
      "openai",
    ]);
    expect(res.orderedKeys[4].key).toBe("ds-6"); // the real DeepSeek key (apiKeys[6]), not apiKeys[4]
    expect(res.orderedKeys[5].key).toBe("oa-7");
    expect(providers.slice(6)).toEqual(["zai-coding", "zai-coding"]); // unlisted keys still go to the tail
    // The DeepSeek fallback now exists INSIDE the ranked order, ahead of the spare zai keys.
    expect(providers.indexOf("deepseek")).toBeGreaterThan(3);
    expect(providers.indexOf("deepseek")).toBeLessThan(6);
  });

  it("T1: an entry naming P whose number lands on Q resolves to P's key, never Q's", () => {
    const keys = brianKeys();

    const ds = PL.resolveEntry("deepseek:4", keys);
    expect(ds.index).toBe(6);
    expect(ds.key.provider).toBe("deepseek");
    expect(ds.key.provider).not.toBe(keys[4].provider); // apiKeys[4] is zai-coding

    const oa = PL.resolveEntry("openai:5", keys);
    expect(oa.index).toBe(7);
    expect(oa.key.provider).toBe("openai");

    // and the router agrees with the resolver
    const res = router().resolve(keys, { priorityList: ["deepseek:4"], autoFailover: false });
    expect(res.orderedKeys[0].provider).toBe("deepseek");
  });

  it("T2: an entry naming a provider with no keys is skipped and the next entry is used", () => {
    const keys = brianKeys();
    expect(PL.resolveEntry("anthropic:0", keys).index).toBe(-1);

    const res = router().resolve(keys, { priorityList: ["anthropic:0", "deepseek:6"], autoFailover: false });
    expect(res.orderedKeys[0].provider).toBe("deepseek");
    expect(res.orderedKeys[0].key).toBe("ds-6");
    expect(res.orderedKeys.filter((k) => k.provider === "anthropic").length).toBe(0);
  });

  it("T2b: an entry whose number is out of range entirely is skipped (nothing was substituted)", () => {
    // "openai:99" against 8 keys substituted NOTHING — there is no cross-provider hijack to repair, so the
    // long-standing "missing key index" contract stands (chatroom-scheduler.test.js pins it): skip it.
    const keys = brianKeys();
    const hit = PL.resolveEntry("openai:99", keys);
    expect(hit.index).toBe(-1);
    expect(hit.reason).toBe("index-out-of-range");

    const res = router().resolve(keys, { priorityList: ["openai:99", "deepseek:6"], autoFailover: false });
    expect(res.orderedKeys[0].provider).toBe("deepseek");
  });

  it("T3: a list written against an older key array still routes to the SAME provider it names", () => {
    // apiKeys used to be [deepseek, openai, zai]; the list was written then and has since gone stale.
    const keys = brianKeys();
    const staleList = ["deepseek:0", "openai:1"];

    expect(PL.resolveList(staleList, keys).map((r) => r.key.provider)).toEqual(["deepseek", "openai"]);
    expect(PL.resolveList(staleList, keys).map((r) => r.key.key)).toEqual(["ds-6", "oa-7"]);

    const mig = PL.migrate(staleList, keys);
    expect(mig.changed).toBe(true);
    expect(mig.list).toEqual(["deepseek:0", "openai:0"]);
    expect(PL.resolveList(mig.list, keys).map((r) => r.key.key)).toEqual(["ds-6", "oa-7"]);
    // idempotent
    expect(PL.migrate(mig.list, keys)).toEqual({ list: mig.list, changed: false, changes: [], kept: [] });
  });

  it("T4: the renderer and the runtime resolve the same entry to the same key (no drift)", () => {
    const keys = brianKeys();
    const runtime = router().resolve(keys, { priorityList: BRIAN_LIST, autoFailover: false });

    const rendered = loadRendererFns(keys).primaryFromPriorityList(BRIAN_LIST);
    expect(rendered).toBeTruthy();
    expect(rendered.key).toBe(runtime.orderedKeys[0].key);

    for (const entry of BRIAN_LIST) {
      const rt = PL.resolveEntry(entry, keys);
      const rn = loadRendererFns(keys).primaryFromPriorityList([entry]);
      expect(rn ? rn.key : null).toBe(rt.index >= 0 ? rt.key.key : null);
    }
  });

  it("T4b: the renderer's preferred-provider readout names the DECLARED provider", async () => {
    const keys = brianKeys();

    // priorityList says deepseek:4 — the readout must say deepseek, not the zai key at index 4.
    const fns = loadRendererFns(keys, { apiKeys: keys, routing: { priorityList: ["deepseek:4"] } });
    const pref = await fns.resolvePreferredProvider();
    expect(pref.provider).toBe("deepseek");
    expect(pref.model).toBe("deepseek-flash");

    // No list at all -> first key, unchanged behaviour.
    const plain = await loadRendererFns(keys, {}).resolvePreferredProvider();
    expect(plain.provider).toBe("zai-coding");
  });

  it("T5: with autoFailover off a consistent list keeps its exact order (no behaviour change)", () => {
    const ordinalForm = ["zai-coding:0", "deepseek:0", "openai:0"];
    const a = router().resolve(brianKeys(), { priorityList: ordinalForm, autoFailover: false });
    expect(a.orderedKeys.slice(0, 3).map((k) => k.key)).toEqual(["zai-0", "ds-6", "oa-7"]);
    expect(a.orderedKeys.slice(3).map((k) => k.key)).toEqual(["zai-1", "zai-2", "zai-3", "zai-4", "zai-5"]);

    // Consistent in the old global-index form: identical order, entry for entry.
    const legacyForm = ["zai-coding:0", "deepseek:6", "openai:7"];
    const b = router().resolve(brianKeys(), { priorityList: legacyForm, autoFailover: false });
    expect(b.orderedKeys.map((k) => k.key)).toEqual(a.orderedKeys.map((k) => k.key));
  });

  it("preserves bench semantics: a benched listed route is NOT resurrected at the tail", () => {
    const keys = brianKeys();
    const r = router();
    const list = ["deepseek:0", "zai-coding:0"];

    const first = r.resolve(keys, { priorityList: list, autoFailover: true });
    expect(first.orderedKeys[0].key).toBe("ds-6");
    r._benched.set(first.activeRouteKey, { failCount: 1, benchUntil: Date.now() + 60_000 });

    const second = r.resolve(keys, { priorityList: list, autoFailover: true });
    expect(second.orderedKeys.map((k) => k.key)).not.toContain("ds-6"); // sits out, and does not sneak back
    const third = r.resolve(keys, { priorityList: list, autoFailover: false });
    expect(third.orderedKeys[0].key).toBe("ds-6"); // autoFailover off → still takes the turn
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Migration + single-owner wiring
// ─────────────────────────────────────────────────────────────────────────────
describe("priorityList migration", () => {
  it("rewrites the measured list into canonical provider:ordinal form and reports what changed", () => {
    const mig = PL.migrate(BRIAN_LIST, brianKeys());
    expect(mig.list).toEqual([
      "zai-coding:0",
      "zai-coding:1",
      "zai-coding:2",
      "zai-coding:3",
      "deepseek:0",
      "openai:0",
    ]);
    expect(mig.changes).toEqual([
      { from: "deepseek:4", to: "deepseek:0" },
      { from: "openai:5", to: "openai:0" },
    ]);
  });

  it("is a no-op on a list that is already consistent", () => {
    const consistent = ["zai-coding:0", "zai-coding:1", "deepseek:0", "openai:0"];
    const mig = PL.migrate(consistent, brianKeys());
    expect(mig.changed).toBe(false);
    expect(mig.list).toBe(consistent);
    expect(mig.changes).toEqual([]);
  });

  it("keeps entries whose provider has no keys byte-identical (the user's intent survives)", () => {
    const withGhost = ["anthropic:2", "deepseek:4"];
    const mig = PL.migrate(withGhost, brianKeys());
    expect(mig.kept).toEqual(["anthropic:2"]);
    expect(mig.list[0]).toBe("anthropic:2");
    expect(mig.list[1]).toBe("deepseek:0");
  });
});

describe("single owner — both sides consume src/shared/priority-list-resolver.js", () => {
  it("smart-router requires the shared resolver instead of parsing the index itself", () => {
    const src = fs.readFileSync(ROUTER, "utf8");
    expect(src).toContain("priority-list-resolver");
    expect(src).not.toContain('parseInt(entry.split(":")[1], 10)');
  });

  it("the renderer no longer parses priorityList digits on its own", () => {
    const src = fs.readFileSync(RENDERER, "utf8");
    const delegate = extractFn(src, "_primaryFromPriorityList");
    const worker = extractFn(src, "_primaryFromPriorityListFor");
    expect(worker).toContain("YoyPriorityList");
    expect(worker).not.toContain("parseInt");
    expect(delegate).not.toContain("parseInt");
    // the inline digit loop that used to live in _resolvePreferredProvider is gone
    expect(extractFn(src, "_resolvePreferredProvider")).not.toContain('e.split(":")');
  });

  it("index.html loads the shared resolver BEFORE channel-tools-integrations.js", () => {
    const html = fs.readFileSync(INDEX_HTML, "utf8");
    const shared = html.indexOf("../shared/priority-list-resolver.js");
    const consumer = html.indexOf('src="js/channel-tools-integrations.js"');
    expect(shared).toBeGreaterThan(-1);
    expect(consumer).toBeGreaterThan(-1);
    expect(shared).toBeLessThan(consumer);
  });

  it("config-store migrates priorityList on load (one-time, no-op when consistent)", () => {
    // [2026-12-13 #5111] re-anchored: config-store.js touched by the apikey self-duplicate fix — provider ordinal geometry re-verified green; assertions unchanged.
    const src = fs.readFileSync(path.resolve(__dirname, "../../config-store.js"), "utf8");
    expect(src).toContain("priority-list-resolver");
    expect(src).toMatch(/function _migratePriorityListOnLoad/);
    expect(src).toMatch(/_migratePriorityListOnLoad\(cfg\);/);
  });
});
