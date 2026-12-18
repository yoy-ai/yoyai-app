/**
 * w1120-topic-detector-const-reassign.test.js
 *
 * REGRESSION for the fleet-wide turn failure of 2026-11-20:
 *   `Error: ⚠️ AI error: Assignment to constant variable.`
 *
 * Root cause (src/runtime/sdk/topic-detector.js): `const msg = newMessage.toLowerCase().trim()` was followed by
 * `msg = String(msg || "").slice(0, MAX_CLASSIFY_CHARS)` — an assignment to a const binding. Every call with a
 * non-empty message AND history.length >= 4 therefore threw TypeError before any detection ran. Because the
 * caller renders a friendly string and discards the stack, the user only ever saw the generic "AI error" bubble,
 * and agents with long conversations stopped answering entirely while a fresh instance (history < 4) looked fine.
 *
 * These tests pin the two properties that were violated:
 *   1. the function must never throw for any non-empty message once history is long enough to reach the cap
 *   2. the cap must still bound the work, i.e. very long input is truncated rather than scanned whole
 */
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const { detectTopicShift } = require(path.join(REPO, "src/runtime/sdk/topic-detector.js"));

const history = (n) =>
  Array.from({ length: n }, (_, i) => ({
    role: i % 2 ? "assistant" : "user",
    content: "message number " + i + " about the kitchen benchtop order",
  }));

test("G1: a non-empty message with 4+ history entries must not throw (the original crash)", () => {
  assert.doesNotThrow(() => detectTopicShift("let's plan the launch schedule", history(6)));
});

test("G2: the returned shape is intact after a long message (no partial execution)", () => {
  const out = detectTopicShift("We should plan the roadmap and the timeline for next week.", history(8));
  assert.equal(typeof out, "object");
  assert.equal(typeof out.shift, "boolean");
  assert.ok(["none", "soft", "hard", "return"].includes(out.type), "type must be a known value, got " + out.type);
  assert.equal(typeof out.confidence, "number");
  assert.equal(typeof out.label, "string");
});

test("G3: an oversized message is truncated, not scanned whole (the cap still works)", () => {
  const huge = "plan ".repeat(20000); // 100k chars
  const t0 = Date.now();
  const out = detectTopicShift(huge, history(6));
  const ms = Date.now() - t0;
  assert.equal(typeof out.shift, "boolean");
  assert.ok(ms < 500, `classification of a 100k-char message took ${ms}ms — the cap is not applied`);
});

test("G4: short history still short-circuits without throwing", () => {
  assert.doesNotThrow(() => detectTopicShift("hello", history(1)));
  assert.doesNotThrow(() => detectTopicShift("", history(10)));
});

test("G5: hard / return / soft signals still classify after the cap moved into the declaration", () => {
  const hard = detectTopicShift("Actually, let's switch to a completely different topic about pricing.", history(6));
  assert.equal(hard.shift, true, "an explicit shift must still be detected");
  const none = detectTopicShift("ok thanks", history(6));
  assert.equal(typeof none.shift, "boolean");
});
