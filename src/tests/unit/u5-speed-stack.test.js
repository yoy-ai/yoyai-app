/**
 * u5-b2-speed-stack.test.js — [m-64380a85 u5] Speed stack locks (node:test)
 *
 * 1. createStreamSmoother — IPC coalescing contract:
 *    first frame immediate (TTFT unchanged), later frames coalesced,
 *    flush() drains, maxBufferChars force-flush, order never lost.
 * 2. compactHistoryForEngine — volume guard for the 21-entry history slice:
 *    oversized messages compacted head+tail with marker, short/array untouched.
 * 3. TOKEN BUDGET STATUS cache integrity — the per-turn-changing budget line
 *    must sit in the DYNAMIC tail, never in the byte-stable cached prefix.
 * 4. Wire locks — smoother wired into relay-pm-pipeline with flush on both
 *    exit paths; budget line wrapped with heading in relay-prompt-methods.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const fs = require("fs");

const SRC = path.join(__dirname, "..", "..");
const { createStreamSmoother, compactHistoryForEngine } = require(path.join(SRC, "ai", "engine-helpers.js"));
const { computePromptCacheSplit } = require(path.join(SRC, "ai", "prompt-cache-split.js"));

// ─── 1. Stream smoother ─────────────────────────────────────────────────────

test("u5-t1: first frame emits immediately — TTFT unchanged (no timer wait)", () => {
  const frames = [];
  const sm = createStreamSmoother((text, isFirst) => frames.push({ text, isFirst }), { frameMs: 50 });
  sm.push("hello");
  assert.equal(frames.length, 1, "first token must be synchronous");
  assert.equal(frames[0].isFirst, true);
  assert.equal(frames[0].text, "hello");
});

test("u5-t2: rapid deltas coalesce into one frame within the window", async () => {
  const frames = [];
  const sm = createStreamSmoother((text, isFirst) => frames.push({ text, isFirst }), { frameMs: 15 });
  sm.push("a"); // first — immediate
  // 200 deltas pushed back-to-back within one 15ms window
  for (let i = 0; i < 200; i++) sm.push("x");
  await new Promise((r) => setTimeout(r, 40));
  // first frame + at most a couple coalesced frames — NOT 201
  assert.ok(frames.length <= 3, `expected <=3 frames after coalescing, got ${frames.length}`);
  assert.equal(frames[0].isFirst, true);
  assert.ok(frames.slice(1).every((f) => f.isFirst === false));
  // nothing lost
  const total = frames.map((f) => f.text).join("");
  assert.equal(total.length, 201);
  assert.equal(total.startsWith("hello") || total.startsWith("a"), true);
});

test("u5-t3: flush() drains pending buffer synchronously and is idempotent", () => {
  const frames = [];
  const sm = createStreamSmoother((text, isFirst) => frames.push({ text, isFirst }), { frameMs: 5000 });
  sm.push("first");
  sm.push("buf1");
  sm.push("buf2");
  assert.equal(frames.length, 1, "nothing flushes before frameMs");
  assert.equal(sm.flush(), true);
  assert.equal(frames.length, 2);
  assert.equal(frames[1].text, "buf1buf2", "buffered text arrives in order");
  assert.equal(sm.flush(), false, "second flush is a no-op");
  assert.equal(frames.length, 2);
});

test("u5-t4: maxBufferChars force-flushes without waiting for the timer", () => {
  const frames = [];
  const sm = createStreamSmoother((text) => frames.push(text), { frameMs: 60000, maxBufferChars: 100 });
  sm.push("x"); // first
  sm.push("y".repeat(150)); // exceeds cap — must flush NOW, not in 60s
  assert.equal(frames.length, 2, "cap breach flushes synchronously");
  assert.equal(frames[1].length, 150);
});

test("u5-t5: rejects non-function emit", () => {
  assert.throws(() => createStreamSmoother("nope"), TypeError);
});

// ─── 2. History compaction ──────────────────────────────────────────────────

test("u5-t6: oversized message compacted head+tail with marker; short messages untouched", () => {
  const big = "A".repeat(20000);
  const hist = [
    { role: "user", content: "small" },
    { role: "assistant", content: big },
    { role: "user", content: "also small" },
  ];
  const out = compactHistoryForEngine(hist);
  assert.equal(out[0].content, "small", "short message untouched");
  assert.equal(out[2].content, "also small");
  assert.ok(out[1].content.length < 20000, "oversized message shrunk");
  assert.ok(out[1].content.includes("chars compacted by YOY history guard"), "cut marker present");
  assert.ok(out[1].content.startsWith("A".repeat(50)), "head preserved");
  assert.ok(out[1].content.endsWith("A".repeat(50)), "tail preserved");
  assert.equal(out.length, 3);
});

test("u5-t7: non-string (array) content and non-objects pass through untouched", () => {
  const arrayMsg = { role: "user", content: [{ type: "text", text: "x" }] };
  const hist = [arrayMsg, null, "junk", { role: "user" }];
  const out = compactHistoryForEngine(hist);
  assert.deepStrictEqual(out[0], arrayMsg);
  assert.equal(out[1], null);
  assert.equal(out[2], "junk");
  assert.deepStrictEqual(out[3], { role: "user" });
  assert.deepEqual(compactHistoryForEngine(null), [], "null-safe");
});

test("u5-t8: boundary — message exactly at maxMsgChars untouched, one over is compacted", () => {
  const at = { role: "user", content: "b".repeat(6000) };
  const over = { role: "user", content: "b".repeat(6001) };
  const out = compactHistoryForEngine([at, over]);
  assert.equal(out[0].content.length, 6000);
  assert.ok(out[1].content.length < 6001);
});

// ─── 3. Budget-line cache integrity ─────────────────────────────────────────

test("u5-t9: TOKEN BUDGET STATUS heading is a recognised dynamic heading — budget line never sits in cached prefix", () => {
  const sys =
    "You are YOY.\nPersonality core.\n\n" +
    "## TOKEN BUDGET STATUS\nToken budget: 1.2M / 2M used (61%) — 12 days remaining in cycle";
  const r = computePromptCacheSplit(sys);
  assert.ok(r.splitAt > 0, "split must happen before the budget heading");
  assert.ok(r.prefix.includes("Personality core"), "static part kept in prefix");
  assert.ok(!r.prefix.includes("Token budget:"), "changing usage number must NOT be in cached prefix");
  assert.ok(r.tail.includes("Token budget:"), "budget line moved to per-turn tail");
});

test("u5-t10: cached prefix byte-stable across two turns while budget numbers change", () => {
  const mk = (used) =>
    "You are YOY.\nStatic identity block.\n\n## TOKEN BUDGET STATUS\nToken budget: " + used + " / 2M used";
  const a = computePromptCacheSplit(mk("1.2M"));
  const b = computePromptCacheSplit(mk("1.25M"));
  assert.equal(a.prefix, b.prefix, "prefix identical across turns — cache survives");
  assert.notEqual(a.tail, b.tail, "only the tail changed");
});

// ─── 4. Wire locks (source-level) ───────────────────────────────────────────

test("u5-t11: relay-pm-pipeline wires smoother + flush on BOTH exit paths + compacted history", () => {
  const s = fs.readFileSync(path.join(SRC, "chatroom", "relay-pm-pipeline.js"), "utf8");
  assert.ok(s.includes("createStreamSmoother("), "smoother constructed");
  assert.ok(s.includes("_smoother.push(safeText)"), "onStream pushes through smoother");
  assert.ok(!s.includes("isFirstChunk"), "old per-chunk isFirst tracking removed");
  const mainFlush = s.indexOf("_smoother.flush(); // [u5 B2 — m-64380a85] drain buffered tail before stream-done");
  const failFlush = s.indexOf("_smoother.flush(); // [u5 B2 — m-64380a85] drain buffered tail before legacy fallback");
  assert.ok(mainFlush > 0 && failFlush > mainFlush, "flush present on success AND failure paths");
  assert.ok(
    s.includes("const conversationHistory = compactHistoryForEngine(_requestHistoryRef.slice(-21, -1))"),
    "engine history path goes through the volume guard",
  );
});

test("u5-t12: relay-prompt-methods wraps budget line with the dynamic heading", () => {
  const s = fs.readFileSync(path.join(SRC, "chatroom", "relay-prompt-methods.js"), "utf8");
  assert.ok(s.includes('"## TOKEN BUDGET STATUS\\n" + budgetStatus'), "budget status prefixed with heading");
});

test("u5-t13: no other provider path touched — smoother/helpers exported only, engine.js unmodified by u5", () => {
  const h = fs.readFileSync(path.join(SRC, "ai", "engine-helpers.js"), "utf8");
  assert.ok(h.includes("createStreamSmoother,"));
  assert.ok(h.includes("compactHistoryForEngine,"));
  // engine.js must NOT reference the smoother — IPC coalescing is a
  // chatroom-transport concern, engine stays provider-agnostic.
  const e = fs.readFileSync(path.join(SRC, "ai", "engine.js"), "utf8");
  assert.ok(!e.includes("StreamSmoother"), "engine.js untouched by u5");
});
