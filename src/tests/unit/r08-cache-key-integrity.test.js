// [re-anchor 2026-12-21] CTX-V3 W2-1: graduated-summarizer.js touched (zone ledger build + assert per compression pass) — pin re-verified, assertions unchanged.
/**
 * R08-F004 regression: the compression cache key must be injective over content.
 *
 * WHY: the key was `${tier}:${length}:${head80}::${tail80}`. Two DIFFERENT
 * messages sharing a length, a first-80-chars and a last-80-chars produced the
 * SAME key, so the second message silently received the FIRST one's compression
 * (proven: one generative call for two distinct messages). That injects wrong
 * facts at exactly the point the cache exists to serve.
 *
 * Boilerplate-headed transcripts make this realistic: shared opening
 * ("Boss, regarding the quarterly budget review…"), shared closing
 * ("…let me know if you approve."), differing middle.
 *
 * Contract:
 *   - distinct content => distinct key => a real compression per message
 *   - identical content => cache reuse (the cache must still work)
 *   - tier and content both participate in the key
 */
const { describe, test, expect } = globalThis;
const { GraduatedSummarizer, TIERS } = require("../../runtime/sdk/graduated-summarizer.js");

function mkCounter() {
  const gs = new GraduatedSummarizer();
  let calls = 0;
  gs._generativeService = {
    isReady: true,
    generateText: async () => {
      calls++;
      return "COMPRESSED-FOR-" + calls;
    },
  };
  gs._aiAvailable = () => true;
  return { gs, calls: () => calls };
}

// same length, same first 80, same last 80 — only the middle differs
function collidingPair() {
  const head = "H".repeat(100);
  const tail = "FINAL DECISION: approve plan Z for $99,999 and let me know if you approve today.".padEnd(120, "T");
  const midA = "PLAN-A-ORDER-500-STEEL-FROM-SUPPLIER-X".repeat(3).padEnd(120, "A");
  const midB = "PLAN-B-ORDER-200-TIMBER-FROM-SUPPLIER-Y".repeat(3).padEnd(120, "B");
  return [head + midA + tail, head + midB + tail];
}

describe("R08-F004 compression cache key integrity", () => {
  test("distinct content with identical length/head/tail is NOT served from cache", async () => {
    const { gs, calls } = mkCounter();
    const [a, b] = collidingPair();
    // preconditions: this pair IS the collision shape
    expect(a.length).toBe(b.length);
    expect(a.slice(0, 80)).toBe(b.slice(0, 80));
    expect(a.slice(-80)).toBe(b.slice(-80));
    expect(a).not.toBe(b);

    const ra = await gs._compressMessage(a, TIERS.SUMMARY, {});
    const rb = await gs._compressMessage(b, TIERS.SUMMARY, {});
    expect(calls()).toBe(2); // one real compression per distinct message
    expect(ra).not.toBe(rb);
  });

  test("identical content still reuses the cached compression", async () => {
    const { gs, calls } = mkCounter();
    const [a] = collidingPair();
    const r1 = await gs._compressMessage(a, TIERS.SUMMARY, {});
    const r2 = await gs._compressMessage(a, TIERS.SUMMARY, {});
    expect(r1).toBe(r2);
    expect(calls()).toBe(1);
  });

  test("same content, different tier => separate entries", async () => {
    const { gs, calls } = mkCounter();
    const [a] = collidingPair();
    const r1 = await gs._compressMessage(a, TIERS.SUMMARY, {});
    const r2 = await gs._compressMessage(a, TIERS.TOPIC, {});
    expect(calls()).toBe(2);
    expect(r1).not.toBe(r2);
  });

  // [FIX 2026-10-18] This slot used to hold a "source contract" test that did
  // fs.readFileSync("src/runtime/sdk/graduated-summarizer.js") - a CWD-relative
  // path that throws ENOENT whenever vitest is not launched from the repo root -
  // and then asserted the exact cacheKey template string. That passed on dead
  // code, broke on any reformat, and duplicated what the tests above already
  // prove behaviourally. Replaced with behavioural injectivity at scale.
  test("key stays injective across many messages differing only in the middle", async () => {
    const { gs, calls } = mkCounter();
    const head = "H".repeat(100);
    const tail = "FINAL DECISION: approve plan Z for $99,999 and let me know if you approve today.".padEnd(120, "T");
    const msgs = Array.from(
      { length: 10 },
      (_, i) =>
        head +
        `PLAN-${i}-ORDER-${500 + i}-STEEL-FROM-SUPPLIER-${String.fromCharCode(88 + i)}`
          .repeat(3)
          .padEnd(120, String.fromCharCode(65 + i)) +
        tail,
    );

    // Preconditions: this is the collision shape - identical length, head80, tail80.
    expect(new Set(msgs.map((m) => m.length)).size).toBe(1);
    expect(new Set(msgs.map((m) => m.slice(0, 80))).size).toBe(1);
    expect(new Set(msgs.map((m) => m.slice(-80))).size).toBe(1);
    expect(new Set(msgs).size).toBe(10);

    const results = [];
    for (const m of msgs) results.push(await gs._compressMessage(m, TIERS.SUMMARY, {}));

    expect(calls()).toBe(10); // one real compression per distinct message
    expect(new Set(results).size).toBe(10); // and no two share a compressed result
  });

  test("CJK content differing by one character past head80 is not cached", async () => {
    const { gs, calls } = mkCounter();
    const head = "\u95DC\u65BC\u5B63\u5EA6\u9810\u7B97\u6AA2\u8A0E\u7684\u8A73\u7D30\u8AAA\u660E\u3002".repeat(10); // 130 chars, > 80
    const tail = "\u4EE5\u4E0A\uFF0C\u8ACB\u6279\u51C6\u4E26\u56DE\u8986\u3002".repeat(8); // exactly 80 chars
    const a = head + "\u4E8B\u5BE6\u7532" + tail; // ...事實甲...
    const b = head + "\u4E8B\u5BE6\u4E59" + tail; // ...事實乙...

    // The differing character sits at index 130: beyond head80, outside tail80.
    expect(a.length).toBe(b.length);
    expect(a.slice(0, 80)).toBe(b.slice(0, 80));
    expect(a.slice(-80)).toBe(b.slice(-80));
    expect(a).not.toBe(b);

    const ra = await gs._compressMessage(a, TIERS.SUMMARY, {});
    const rb = await gs._compressMessage(b, TIERS.SUMMARY, {});

    expect(calls()).toBe(2);
    expect(ra).not.toBe(rb);
  });
});
