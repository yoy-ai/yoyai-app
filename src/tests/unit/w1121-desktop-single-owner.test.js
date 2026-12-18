"use strict";
/**
 * w1121 - desktop single-owner lease.
 *
 * YOY runs topics in parallel (P3 registry), but there is one mouse, one keyboard and one focused
 * window. Before this lease, two topics could drive the cursor at the same time and both fail.
 * These cases pin the contract the parallel design depends on.
 */
const test = require("node:test");
const assert = require("node:assert");
const lease = require("../../tools/desktop-lease");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test.beforeEach(() => lease._resetForTests());
test.afterEach(() => lease._resetForTests());

test("one owner at a time: a second call waits, then runs after release", async () => {
  const order = [];
  const a = lease.withDesktopLease({ owner: "topic-A", tool: "mouse_click" }, async () => {
    order.push("A-start");
    await sleep(60);
    order.push("A-end");
    return "A";
  });
  await sleep(5);
  const b = lease.withDesktopLease({ owner: "topic-B", tool: "mouse_drag" }, async () => {
    order.push("B-start");
    order.push("B-end");
    return "B";
  });
  const [ra, rb] = await Promise.all([a, b]);
  assert.strictEqual(ra, "A");
  assert.strictEqual(rb, "B");
  assert.deepStrictEqual(order, ["A-start", "A-end", "B-start", "B-end"], "runs must not interleave");
});

test("a queued call that times out gets a clean desktop_busy answer, not a crash", async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  const held = lease.withDesktopLease({ owner: "topic-A", tool: "mouse_drag" }, () => gate);

  const busy = await lease.withDesktopLease({ owner: "topic-B", tool: "mouse_click", waitMs: 30 }, () => "ran");
  assert.strictEqual(busy.ok, false);
  assert.strictEqual(busy.error, "desktop_busy");
  assert.match(busy.message, /one mouse and one screen/);

  release();
  await held;
  // after the failure the queue must be empty and the desktop free
  await sleep(10);
  assert.strictEqual(lease.state().busy, false);
  assert.strictEqual(lease.state().queued.length, 0);
});

test("FIFO: queued callers run in arrival order", async () => {
  const seen = [];
  let release;
  const gate = new Promise((r) => (release = r));
  const first = lease.withDesktopLease({ owner: "A", tool: "t" }, () => gate);
  await sleep(5);
  const rest = ["B", "C", "D"].map((owner) =>
    lease.withDesktopLease({ owner, tool: "t" }, async () => {
      seen.push(owner);
    }),
  );
  await sleep(10);
  assert.deepStrictEqual(
    lease.state().queued.map((q) => q.owner),
    ["B", "C", "D"],
  );
  release();
  await Promise.all([first, ...rest]);
  assert.deepStrictEqual(seen, ["B", "C", "D"]);
});

test("a thrown tool still releases the desktop (no wedge on error)", async () => {
  await assert.rejects(
    lease.withDesktopLease({ owner: "A", tool: "t" }, async () => {
      throw new Error("driver exploded");
    }),
    /driver exploded/,
  );
  assert.strictEqual(lease.state().busy, false, "lease must be released in finally");
  const token = await lease.acquire({ owner: "B", tool: "t", waitMs: 50 });
  assert.ok(token, "next owner can take it immediately");
  lease.release(token);
});

test("a stuck holder expires on its own instead of wedging the fleet", async () => {
  const token = await lease.acquire({ owner: "crashed-run", tool: "mouse_drag", holdMs: 40 });
  assert.ok(token);
  assert.strictEqual(lease.state().busy, true);
  await sleep(70);
  assert.strictEqual(lease.state().busy, false, "expired lease must free the desktop");
});

test("double release is harmless and cannot free someone else's turn", async () => {
  const t1 = await lease.acquire({ owner: "A", tool: "t" });
  assert.strictEqual(lease.release(t1), true);
  assert.strictEqual(lease.release(t1), false);
  const t2 = await lease.acquire({ owner: "B", tool: "t" });
  assert.strictEqual(lease.release(t1), false, "stale token must not release B");
  assert.strictEqual(lease.state().holder.owner, "B");
  lease.release(t2);
});
