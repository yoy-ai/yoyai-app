/**
 * [cache-audit 2026-12-05] routeKey / splitAt / sysLen must be LOG-ONLY.
 *
 * Why: these three fields are computed from the system prompt at the token-stats
 * call site, to answer "why did a warm cache go cold mid-conversation". The most
 * dangerous regression would be the helper (or its require chain) reaching the
 * WIRE BODY — every provider byte-identity pin (u4 / W3 / w5a) depends on the
 * body being untouched.
 *
 * Contract pinned:
 *   1. pure — never mutates messages, never throws on garbage input
 *   2. exactly three keys, nothing else
 *   3. routeKey = md5 of the STATIC PREFIX head (post-split), so a per-turn
 *      dynamic tail must NOT change it
 *   4. splitAt moves when a dynamic heading appears — the signal that tells
 *      "prefix changed" apart from "the split point jumped"
 *   5. unsplit prompt → splitAt -1 and routeKey = raw 4KB head md5 (same as
 *      _promptCacheKey's unsplit behaviour)
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
// describe / it / expect are vitest globals (same as the existing w1110-a110 pin).

const clamps = require("../../ai/engine-provider-clamps");
const { computePromptCacheSplit } = require("../../ai/prompt-cache-split");
const { cacheRouteKey } = require("../../runtime/sdk/cache-route-key");

const CLAMPS = path.join(__dirname, "..", "..", "ai", "engine-provider-clamps.js");
const _tokenStatsCacheMeta = clamps._tokenStatsCacheMeta;

// Long static head so MIN_CACHEABLE_PREFIX is comfortably cleared.
const STATIC_HEAD = "You are Fay. Rules follow.\n" + "S".repeat(6000);
const TAIL_A = "\n## QUERY-AWARE CONTEXT\nCurrent time: 21:47pm\n";
const TAIL_B = "\n## QUERY-AWARE CONTEXT\nCurrent time: 21:48pm\n";
const md5 = (s) => crypto.createHash("md5").update(s, "utf8").digest("hex");
const sys = (content) => [{ role: "system", content }];

describe("cache-audit — _tokenStatsCacheMeta", () => {
  it("is exported from engine-provider-clamps", () => {
    expect(typeof _tokenStatsCacheMeta).toBe("function");
  });

  it("pure: never mutates messages", () => {
    const messages = [...sys(STATIC_HEAD + TAIL_A), { role: "user", content: "hi" }];
    const before = JSON.stringify(messages);
    _tokenStatsCacheMeta(messages);
    expect(JSON.stringify(messages)).toBe(before);
  });

  it("safe: never throws on garbage input", () => {
    const bad = [undefined, null, [], {}, "string", 42, [{ role: "user" }], [{ role: "system", content: 123 }]];
    for (const input of bad) {
      expect(() => _tokenStatsCacheMeta(input)).not.toThrow();
    }
  });

  it("shape: exactly routeKey / splitAt / sysLen", () => {
    const out = _tokenStatsCacheMeta(sys(STATIC_HEAD + TAIL_A));
    expect(Object.keys(out).sort()).toEqual(["routeKey", "splitAt", "sysLen"]);
    expect(out.routeKey).toMatch(/^[0-9a-f]{32}$/);
    expect(typeof out.splitAt).toBe("number");
    expect(typeof out.sysLen).toBe("number");
  });

  it("routeKey is the STATIC PREFIX head — a per-turn dynamic tail does not change it", () => {
    const a = _tokenStatsCacheMeta(sys(STATIC_HEAD + TAIL_A));
    const b = _tokenStatsCacheMeta(sys(STATIC_HEAD + TAIL_B));
    expect(a.routeKey).toBe(b.routeKey);

    // equals md5 of the head of the REAL post-split prefix (what goes on the wire)
    const split = computePromptCacheSplit(STATIC_HEAD + TAIL_A);
    expect(split.splitAt).toBeGreaterThan(0);
    expect(a.splitAt).toBe(split.splitAt);
    expect(a.routeKey).toBe(cacheRouteKey(split.prefix));
    expect(a.sysLen).toBe((STATIC_HEAD + TAIL_A).length);
  });

  it("one byte in the static head flips routeKey", () => {
    const a = _tokenStatsCacheMeta(sys(STATIC_HEAD + TAIL_A));
    const b = _tokenStatsCacheMeta(sys("X" + STATIC_HEAD.slice(1) + TAIL_A));
    expect(a.routeKey).not.toBe(b.routeKey);
  });

  it("unsplit prompt: splitAt -1, routeKey = raw 4KB head md5", () => {
    const out = _tokenStatsCacheMeta(sys(STATIC_HEAD));
    expect(out.splitAt).toBe(-1);
    expect(out.routeKey).toBe(md5(STATIC_HEAD.slice(0, 4096)));
  });

  it("no system message → routeKey undefined, splitAt -1, sysLen 0", () => {
    expect(_tokenStatsCacheMeta([{ role: "user", content: "hi" }])).toEqual({
      routeKey: undefined,
      splitAt: -1,
      sysLen: 0,
    });
    expect(_tokenStatsCacheMeta([])).toEqual({ routeKey: undefined, splitAt: -1, sysLen: 0 });
  });
});

describe("cache-audit — both token-stats call sites carry the meta (source pin)", () => {
  const src = fs.readFileSync(CLAMPS, "utf8");

  it("Anthropic lane spreads the meta into its _logTokenStats row", () => {
    const start = src.indexOf("// Token efficiency logging — Anthropic");
    expect(start).toBeGreaterThan(-1);
    const block = src.slice(start, start + 2600);
    expect(block).toMatch(/\.\.\._tokenStatsCacheMeta\(\s*ctx\.msgs\s*\)/);
  });

  it("OpenAI-compatible lane spreads the meta into its _logTokenStats row", () => {
    const start = src.indexOf("// Token efficiency logging — OpenAI / compatible providers");
    expect(start).toBeGreaterThan(-1);
    const block = src.slice(start, start + 1600);
    expect(block).toMatch(/\.\.\._tokenStatsCacheMeta\(\s*ctx\.msgs\s*\)/);
  });

  it("the helper is defined AFTER the cacheRouteKey/computePromptCacheSplit requires", () => {
    const defAt = src.indexOf("function _tokenStatsCacheMeta(");
    expect(defAt).toBeGreaterThan(-1);
    expect(src.indexOf('require("../runtime/sdk/cache-route-key")')).toBeLessThan(defAt);
    expect(src.indexOf('require("./prompt-cache-split")')).toBeLessThan(defAt);
  });
});
