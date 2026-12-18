/**
 * p3-priority-list-format.test.js
 *
 * DEFECT (Grace's live config, found 2026-12-07): routing.priorityList named one key TWICE and never
 * named another — one fallback silently missing from the ranked order.
 *
 * HOW: every builder writes "provider:GLOBAL_INDEX" (`${k.provider}:${i}` over apiKeys), but the
 * resolver (#4815, frozen semantics) reads N as "the Nth key OF THAT PROVIDER". While a provider's keys
 * start at global 0 the two readings coincide, so nobody noticed. Grace's zai keys sit at globals 1..7:
 *
 *   apiKeys:      0 openai | 1..7 zai-coding | 8 deepseek
 *   priorityList: ["zai-coding:1", …, "zai-coding:7", "openai:0", "deepseek:8"]   (what the builders write)
 *
 *   read as ordinals:  ":1" -> key 2, ":2" -> key 3, … ":6" -> key 7,
 *                      ":7" is out of ordinal range -> falls through to the legacy GLOBAL ladder -> key 7 AGAIN
 *   => key 7 named twice, key 1 never routed.
 *
 * A per-entry patch cannot see this (the first misread lands on a key nobody has claimed yet). The
 * format is a property of the LIST, so it is decided once per provider from the whole list
 * (classifyListFormats), and a key an earlier entry named is never handed out twice.
 *
 * CONTRACT PINNED HERE
 *   1. a legacy global-index list routes EVERY key exactly once, in the order the user chose
 *   2. a canonical provider:ordinal list behaves exactly as before (#4815 ladder untouched)
 *   3. mixed lists (one provider canonical, another legacy) resolve per provider
 *   4. an explicit duplicate entry is skipped with a visible reason — never a second attempt
 *   5. buildPriorityList writes the canonical form, preferred key first, keyless entries dropped
 *   6. resolveFirst (the "current key" readers) reads entry 0 with the list's format
 *   7. SmartRouter's ranked order contains no duplicate index (the user-facing symptom)
 */
import { describe, it, expect } from "vitest";
import path from "path";

const RESOLVER = path.resolve(__dirname, "../../shared/priority-list-resolver.js");
const ROUTER = path.resolve(__dirname, "../../chatroom/smart-router.js");
const PL = require(RESOLVER);
const SmartRouterModule = require(ROUTER);
const SmartRouter = SmartRouterModule.SmartRouter || SmartRouterModule;

/** Grace's shape: the zai keys do NOT start at global 0. */
function graceKeys() {
  const keys = [{ provider: "openai", key: "oa-0", model: "gpt-4o-mini" }];
  for (let i = 1; i <= 7; i++) keys.push({ provider: "zai-coding", key: `zai-${i}`, model: "glm-5.4" });
  keys.push({ provider: "deepseek", key: "ds-8", model: "deepseek-flash" });
  return keys;
}
/** What every builder wrote before this fix: global indices, zai block first, then the rest. */
const GRACE_LEGACY = ["zai-coding:1", "zai-coding:2", "zai-coding:3", "zai-coding:4", "zai-coding:5", "zai-coding:6", "zai-coding:7", "openai:0", "deepseek:8"];

describe("priority list — the format of a list is decided from the list, not guessed per entry", () => {
  it("1. a legacy global-index list routes every key exactly once, in the chosen order (Grace)", () => {
    const keys = graceKeys();
    const idx = PL.resolveList(GRACE_LEGACY, keys).map((h) => h.index);
    expect(idx).toEqual([1, 2, 3, 4, 5, 6, 7, 0, 8]);
    expect(new Set(idx).size).toBe(keys.length); // no key twice, none pushed out
  });

  it("2. a canonical provider:ordinal list is unchanged (#4815 ladder untouched)", () => {
    const keys = graceKeys();
    const canonical = ["zai-coding:0", "zai-coding:1", "zai-coding:2", "zai-coding:3", "zai-coding:4", "zai-coding:5", "zai-coding:6", "openai:0", "deepseek:0"];
    const rows = PL.resolveListDetailed(canonical, keys);
    expect(rows.map((r) => r.hit.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 0, 8]);
    expect(rows[0].hit.reason).toBe("provider-ordinal");
    // and without list context the frozen per-entry ladder still answers the way it always did
    expect(PL.resolveEntry("zai-coding:1", keys).reason).toBe("provider-ordinal");
  });

  it("classifies per provider: zai block written as globals, openai/deepseek happen to coincide", () => {
    const f = PL.classifyListFormats(GRACE_LEGACY, graceKeys());
    expect(f.get("zai-coding")).toBe("global");
    expect(f.get("openai")).toBe("ordinal"); // {0} == globals == ordinals — both readings agree
    expect(f.get("deepseek")).toBe("global"); // {8} == its global index, and 8 is not an ordinal of a 1-key provider
  });

  it("3. mixed lists resolve per provider (one builder migrated, another not yet)", () => {
    const keys = graceKeys();
    const mixed = ["zai-coding:0", "zai-coding:1", "zai-coding:2", "zai-coding:3", "zai-coding:4", "zai-coding:5", "zai-coding:6", "openai:0", "deepseek:8"];
    const idx = PL.resolveList(mixed, keys).map((h) => h.index);
    expect(idx).toEqual([1, 2, 3, 4, 5, 6, 7, 0, 8]);
  });

  it("4. an explicit duplicate entry is skipped with a visible reason, never retried", () => {
    const keys = graceKeys();
    const rows = PL.resolveListDetailed(["zai-coding:0", "zai-coding:0", "deepseek:0"], keys);
    expect(rows.map((r) => r.hit.index)).toEqual([1, -1, 8]);
    expect(rows[1].hit.reason).toBe("duplicate-of-earlier-entry");
    expect(rows[1].hit.debug).toContain("already named");
  });

  it("5. buildPriorityList writes the canonical form — preferred key first, keyless entries dropped", () => {
    const keys = graceKeys();
    keys.push({ provider: "openai", key: "", model: "" }); // no key material → not a route
    expect(PL.buildPriorityList(keys)).toEqual(["openai:0", "zai-coding:0", "zai-coding:1", "zai-coding:2", "zai-coding:3", "zai-coding:4", "zai-coding:5", "zai-coding:6", "deepseek:0"]);
    expect(PL.buildPriorityList(keys, 4)).toEqual(["zai-coding:3", "openai:0", "zai-coding:0", "zai-coding:1", "zai-coding:2", "zai-coding:4", "zai-coding:5", "zai-coding:6", "deepseek:0"]);
    // and the builder's output is read back as exactly the order it encodes
    const back = PL.resolveList(PL.buildPriorityList(keys, 4), keys).map((h) => h.index);
    expect(back).toEqual([4, 0, 1, 2, 3, 5, 6, 7, 8]);
  });

  it("6. resolveFirst reads entry 0 with the list's format (the 'current key' readers)", () => {
    const keys = graceKeys();
    // "zai-coding:1" in a global-index list means apiKeys[1] — NOT the second zai key
    expect(PL.resolveFirst(GRACE_LEGACY, keys).index).toBe(1);
    expect(PL.resolveFirst(GRACE_LEGACY, keys).key.key).toBe("zai-1");
    expect(PL.resolveFirst([], keys).index).toBe(-1);
  });

  it("7. SmartRouter's ranked order contains no duplicate index and names every key", () => {
    const keys = graceKeys();
    const r = new SmartRouter();
    const now = Date.now();
    const routable = r._collectRoutable(keys, GRACE_LEGACY, now, true);
    const idx = routable.map((x) => x.idx);
    expect(idx.slice(0, 9)).toEqual([1, 2, 3, 4, 5, 6, 7, 0, 8]);
    expect(new Set(idx).size).toBe(idx.length);
  });
});

describe("every builder writes the canonical form; every 'current key' reader goes through the resolver", () => {
  const fs = require("fs");
  const vm = require("vm");
  const read = (rel) => fs.readFileSync(path.resolve(__dirname, "../..", rel), "utf8");
  const BUILDERS = [
    "renderer/js/settings-loaders.js",
    "renderer/js/api-keys-mgmt.js",
    "chatroom/yoy-link-remote-control-methods.js",
    "chatroom/relay-slash-command-table.js",
    "chatroom/relay-slash-stats.js",
  ];

  it("8. no builder still inlines the global-index form; each calls buildPriorityList", () => {
    for (const rel of BUILDERS) {
      const src = read(rel);
      expect(src, rel + " must use the single owner").toContain("buildPriorityList");
      expect(src, rel + " must not write `${k.provider}:${i}` (global index)").not.toContain("${k.provider}:${i}");
    }
    // the renderer keeps its old inline ONLY as the fallback for a not-yet-loaded resolver
    expect(read("renderer/js/settings-loaders.js")).toContain("resolver not loaded yet");
    expect(read("renderer/js/api-keys-mgmt.js")).toContain("resolver not loaded yet");
  });

  it("9. yoy-link _currentIdx: 'zai-coding:1' in a global-index list is apiKeys[1], not the 2nd zai key", () => {
    const src = read("chatroom/yoy-link-remote-control-methods.js");
    const start = src.indexOf("function _currentIdx(");
    const end = src.indexOf("\n  }\n", start) + 4;
    const fnSrc = src.slice(start, end);
    const ctx = { PriorityList: PL, keys: graceKeys(), cfg: { routing: { priorityList: GRACE_LEGACY } } };
    vm.createContext(ctx);
    const idx = vm.runInContext("(" + fnSrc + ")(keys, cfg)", ctx);
    expect(idx).toBe(1);
    // and the old misread would have been 2 (the second zai key)
    expect(ctx.keys[2].key).toBe("zai-2");
  });

  it("10. _resolveCurrentKey reports the key the list means, with the list's format", () => {
    const { applySlashFormatHelpers } = require(path.resolve(__dirname, "../../chatroom/relay-slash-format-helpers.js"));
    const proto = {};
    applySlashFormatHelpers(proto);
    const cfg = { apiKeys: graceKeys(), routing: { priorityList: GRACE_LEGACY } };
    const self = { _lastServedRoute: null };
    const cur = proto._resolveCurrentKey.call(self, cfg);
    expect(cur.source).toBe("priority");
    expect(cur.idx).toBe(1);
    expect(cur.key.key).toBe("zai-1");
  });
});
