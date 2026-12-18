"use strict";

/**
 * T2-BP - a worker must pick up its own task.
 *
 * The delegation write today only becomes work through an external CDP "wake" that types into the
 * worker's chat. Measured: writing to scheduled.json does not fire on a running instance (14 Fay tasks
 * unclaimed for 4-6 hours; the Windows beats never fired). A dispatcher poke is a hack with a human
 * shape - the instance has to look at its own queue.
 *
 * Pins: oldest-first, claim-before-work, TTL respected, never steal a fresh claim, one turn at a time,
 * corrupt task files reported rather than dropped, and a stop() that is idempotent.
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const p = require(path.join(__dirname, "../../runtime/sdk/support-queue-poller.js"));

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "t2bp-poller-"));

function fresh() {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(path.join(ROOT, "support", "tasks"), { recursive: true });
  fs.mkdirSync(path.join(ROOT, "support", "results"), { recursive: true });
}

function writeTask(key, extra = {}, ageMs = 0) {
  const f = path.join(ROOT, "support", "tasks", `${key}.task.json`);
  fs.writeFileSync(
    f,
    JSON.stringify({
      task_key: key,
      objective: `do ${key}`,
      done_criteria: "proven",
      created: new Date(Date.now() - ageMs).toISOString(),
      budget: { ttl_minutes: 30 },
      state: "queued",
      ...extra,
    }),
  );
  if (ageMs) {
    const t = (Date.now() - ageMs) / 1000;
    fs.utimesSync(f, t, t);
  }
  return f;
}

describe("t2bp support queue poller", () => {
  beforeEach(fresh);

  it("claims the OLDEST task first, not whichever the filesystem lists first", () => {
    writeTask("newer", {}, 1000);
    writeTask("oldest", {}, 60000);
    const res = p.nextTask(ROOT);
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.key, "oldest");
  });

  it("claiming writes state=claimed before any work happens (two pollers cannot both run it)", () => {
    const f = writeTask("t1");
    const first = p.nextTask(ROOT, { owner: "a" });
    assert.strictEqual(first.ok, true);
    const onDisk = JSON.parse(fs.readFileSync(f, "utf8"));
    assert.strictEqual(onDisk.state, "claimed");
    assert.strictEqual(onDisk.claimedBy, "a");

    const second = p.nextTask(ROOT, { owner: "b" });
    assert.strictEqual(second.ok, false, "a fresh claim must not be stolen");
    assert.strictEqual(second.reason, "none-claimable");
  });

  it("a stale claim is reclaimable (a crashed worker must not wedge the queue)", () => {
    writeTask("t1", {
      state: "claimed",
      claimedBy: "dead",
      claimedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    });
    const res = p.nextTask(ROOT, { owner: "alive" });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.task.claimedBy, "alive");
  });

  it("an expired task is not executed late", () => {
    writeTask("old", { created: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(), budget: { ttl_minutes: 10 } });
    const res = p.nextTask(ROOT);
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.reason, "none-claimable");
  });

  it("a task that already has a result is skipped", () => {
    writeTask("done-one");
    fs.writeFileSync(path.join(ROOT, "support", "results", "done-one.result.json"), JSON.stringify({ state: "done" }));
    const res = p.nextTask(ROOT);
    assert.strictEqual(res.ok, false);
  });

  it("does not start a second turn while one is in flight", () => {
    writeTask("t1");
    writeTask("t2");
    const res = p.nextTask(ROOT, { busy: true });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.reason, "busy");
  });

  it("reports a corrupt task file instead of letting it block the queue silently", () => {
    fs.writeFileSync(path.join(ROOT, "support", "tasks", "broken.task.json"), "{not json");
    writeTask("good");
    const seen = [];
    const res = p.nextTask(ROOT, { onCorrupt: (f) => seen.push(f) });
    assert.strictEqual(res.ok, true, "a corrupt file must not stop real work");
    assert.strictEqual(seen.length, 1);
    assert.ok(seen[0].endsWith("broken.task.json"));
  });

  it("an empty queue is 'empty', not an error", () => {
    const res = p.nextTask(ROOT);
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.reason, "empty");
  });

  it("startPoller hands a claimed task to onTask, and stop() is idempotent", async () => {
    writeTask("t1");
    let got = null;
    const stop = p.startPoller({
      dataDir: ROOT,
      intervalMs: 20,
      onTask: (res) => {
        got = res;
      },
    });
    await new Promise((r) => setTimeout(r, 90));
    assert.strictEqual(stop(), true);
    assert.strictEqual(stop(), false, "second stop is a no-op");
    assert.ok(got && got.ok, "the poller must deliver a task");
    assert.strictEqual(got.key, "t1");
  });

  it("startPoller refuses to start without a dataDir or handler", () => {
    assert.throws(() => p.startPoller({ onTask: () => {} }));
    assert.throws(() => p.startPoller({ dataDir: ROOT }));
  });

  it("a finished (state=done) task is never re-run", () => {
    writeTask("t1", { state: "done" });
    const res = p.nextTask(ROOT);
    assert.strictEqual(res.ok, false);
  });
});
