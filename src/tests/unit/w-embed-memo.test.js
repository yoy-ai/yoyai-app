/**
 * w-embed-memo — contract tests for the query-side embedding memo.
 *
 * The memo is a pure optimisation: if ANY of these assertions fail, the memo is
 * no longer a transparent read-through and must be switched off (the runtime
 * kill switch is YOY_DISABLE_EMBED_MEMO=1).
 */
"use strict";

const path = require("path");

const REPO = path.join(__dirname, "..", "..", "..");
const MEMO_PATH = path.join(REPO, "src", "memory", "embed-memo.js");
const EMBEDDER_PATH = path.join(REPO, "src", "memory", "local-embedder.js");

function freshMemo() {
  delete require.cache[require.resolve(MEMO_PATH)];
  return require(MEMO_PATH);
}

const VEC = new Array(1024).fill(0).map((_, i) => (i % 7) * 0.001);

describe("embed-memo: pure read-through contract", () => {
  let memo;

  beforeEach(() => {
    delete process.env.YOY_DISABLE_EMBED_MEMO;
    delete process.env.YOY_EMBED_MEMO_CAP;
    memo = freshMemo();
  });

  afterEach(() => {
    delete process.env.YOY_DISABLE_EMBED_MEMO;
    delete process.env.YOY_EMBED_MEMO_CAP;
  });

  test("M1 cold miss returns null and counts a miss", () => {
    expect(memo.get("never seen this text")).toBeNull();
    expect(memo.getStats().misses).toBe(1);
    expect(memo.getStats().hits).toBe(0);
  });

  test("M2 set then get returns the vector", () => {
    expect(memo.set("hello", VEC)).toBe(true);
    const out = memo.get("hello");
    expect(Array.isArray(out)).toBe(true);
    expect(out.length).toBe(1024);
    expect(out[10]).toBe(VEC[10]);
  });

  test("M3 a hit is a COPY — caller mutation cannot corrupt the cache", () => {
    memo.set("copy-me", VEC);
    const first = memo.get("copy-me");
    first[0] = 999999;
    const second = memo.get("copy-me");
    expect(second[0]).toBe(VEC[0]);
    expect(second[0]).not.toBe(999999);
    expect(second).not.toBe(first); // distinct instance
  });

  test("M4 key is the text itself — different text never collides", () => {
    memo.set("alpha", VEC);
    expect(memo.get("beta")).toBeNull();
    expect(memo.get("alpha")).not.toBeNull();
  });

  test("M5 null / empty embeddings are never stored (failure cannot poison)", () => {
    expect(memo.set("bad", null)).toBe(false);
    expect(memo.set("bad", [])).toBe(false);
    expect(memo.set("", VEC)).toBe(false);
    expect(memo.get("bad")).toBeNull();
    expect(memo.getStats().size).toBe(0);
  });

  test("M6 LRU evicts the oldest entry at capacity", () => {
    process.env.YOY_EMBED_MEMO_CAP = "3";
    const m = freshMemo();
    m.set("a", VEC);
    m.set("b", VEC);
    m.set("c", VEC);
    expect(m.getStats().size).toBe(3);
    m.set("d", VEC); // evicts 'a'
    expect(m.getStats().evictions).toBe(1);
    expect(m.getStats().size).toBe(3);
    expect(m.get("a")).toBeNull();
    expect(m.get("d")).not.toBeNull();
  });

  test("M7 reading a hit refreshes its LRU position (hot entries survive)", () => {
    process.env.YOY_EMBED_MEMO_CAP = "2";
    const m = freshMemo();
    m.set("hot", VEC);
    m.set("cold", VEC);
    expect(m.get("hot")).not.toBeNull(); // touch 'hot' -> 'cold' is now oldest
    m.set("new", VEC); // must evict 'cold'
    expect(m.get("hot")).not.toBeNull();
    expect(m.get("cold")).toBeNull();
  });

  test("M8 kill switch makes every get miss and every set a no-op", () => {
    process.env.YOY_DISABLE_EMBED_MEMO = "1";
    const m = freshMemo();
    expect(m.set("x", VEC)).toBe(false);
    expect(m.get("x")).toBeNull();
    expect(m.getStats().disabled).toBe(true);
    expect(m.getStats().size).toBe(0);
  });

  test("M9 stats expose a hit rate for latency measurement", () => {
    memo.set("s", VEC);
    memo.get("s");
    memo.get("s");
    memo.get("absent");
    const st = memo.getStats();
    expect(st.hits).toBe(2);
    expect(st.misses).toBe(1);
    expect(st.hitRate).toBeCloseTo(0.6667, 3);
  });

  test("M10 never throws on hostile input", () => {
    expect(() => memo.get(undefined)).not.toThrow();
    expect(() => memo.get(12345)).not.toThrow();
    expect(() => memo.set(null, VEC)).not.toThrow();
    expect(() => memo.set("x", "not-a-vector")).not.toThrow();
    expect(memo.get(undefined)).toBeNull();
  });
});

describe("embed-memo: embedder wiring", () => {
  test("W1 local-embedder exposes memo stats (additive API)", () => {
    const src = require("fs").readFileSync(EMBEDDER_PATH, "utf8");
    expect(src).toContain("getMemoStats");
    expect(src).toContain("embedMemo.get(text)");
    expect(src).toContain("embedMemo.set(text, vector)");
  });

  test("W2 memo lookup happens BEFORE the spawn/health gate (a hit costs no IPC)", () => {
    const src = require("fs").readFileSync(EMBEDDER_PATH, "utf8");
    const iMemo = src.indexOf("const _memoHit = embedMemo.get(text);");
    // [T2-T 2026-11-15] re-anchored: embed()'s gate is now _ensureRunningBounded()
    // (interactive cold-wait cap) — same position/intent, new spelling. The legacy
    // spelling still applies inside embedBatch() where the gate remains _ensureRunning().
    const iGate =
      src.indexOf("const ok = await _ensureRunningBounded();", src.indexOf("async function embed(text)")) ||
      src.indexOf("const ok = await _ensureRunning();", src.indexOf("async function embed(text)"));
    expect(iMemo).toBeGreaterThan(-1);
    expect(iGate).toBeGreaterThan(-1);
    expect(iMemo).toBeLessThan(iGate);
  });

  test("W3 memo never stores unverified vectors (only the 1024-D success branch)", () => {
    const src = require("fs").readFileSync(EMBEDDER_PATH, "utf8");
    const okBlock = src.indexOf("vector.length === 1024");
    const store = src.indexOf("embedMemo.set(text, vector)");
    expect(okBlock).toBeGreaterThan(-1);
    expect(store).toBeGreaterThan(okBlock);
  });
});
