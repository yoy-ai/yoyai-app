"use strict";

/**
 * T2-BQ - the team must be visible, and the view must not lie.
 *
 * Measured today: worker results land in support/results/*.json and are surfaced nowhere. A user cannot
 * see that any worker exists. This pins the read-only view that the Team panel will render.
 *
 * Read-only by construction, and honest about what it does not know: `alive` is null without a probe,
 * never guessed; a corrupt task increments a counter instead of breaking the row; a missing registry is
 * an empty team, not an error.
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const view = require(path.join(__dirname, "../../runtime/sdk/support-agents-view.js"));

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "t2bq-team-"));
const W1 = path.join(ROOT, "W1");
const W2 = path.join(ROOT, "W2");

function mk(dir) {
  fs.mkdirSync(path.join(dir, "support", "tasks"), { recursive: true });
  fs.mkdirSync(path.join(dir, "support", "results"), { recursive: true });
}

function registry(entries) {
  const f = path.join(ROOT, "registry.json");
  fs.writeFileSync(f, JSON.stringify({ agents: entries }, null, 2));
  return f;
}

describe("t2bq support team view", () => {
  beforeEach(() => {
    fs.rmSync(W1, { recursive: true, force: true });
    fs.rmSync(W2, { recursive: true, force: true });
    mk(W1);
    mk(W2);
  });

  it("an absent registry is an empty team, not an error", () => {
    const res = view.buildTeamView({ registryPath: path.join(ROOT, "nope.json") });
    assert.deepStrictEqual(res.agents, []);
    assert.strictEqual(res.counts.total, 0);
  });

  it("classifies a worker with an open task as working", () => {
    const f = registry({ w1: { datadir: W1, port: 9300, tier: "persistent" } });
    fs.writeFileSync(
      path.join(W1, "support", "tasks", "t1.task.json"),
      JSON.stringify({ task_key: "t1", objective: "audit x", state: "claimed", claimedBy: "pid-1" }),
    );
    const res = view.buildTeamView({ registryPath: f });
    assert.strictEqual(res.agents[0].state, "working");
    assert.strictEqual(res.agents[0].openTasks.length, 1);
    assert.strictEqual(res.agents[0].openTasks[0].objective, "audit x");
    assert.strictEqual(res.counts.working, 1);
    assert.strictEqual(res.counts.openTasks, 1);
  });

  it("a task with a result stops counting as open", () => {
    const f = registry({ w1: { datadir: W1 } });
    fs.writeFileSync(
      path.join(W1, "support", "tasks", "t1.task.json"),
      JSON.stringify({ task_key: "t1", objective: "x" }),
    );
    fs.writeFileSync(path.join(W1, "support", "results", "t1.result.json"), JSON.stringify({ state: "done" }));
    const res = view.buildTeamView({ registryPath: f });
    assert.strictEqual(res.agents[0].state, "idle");
    assert.strictEqual(res.agents[0].openTasks.length, 0);
  });

  it("surfaces the newest result so the user can see what the team produced", () => {
    const f = registry({ w1: { datadir: W1 } });
    fs.writeFileSync(
      path.join(W1, "support", "results", "old.result.json"),
      JSON.stringify({ task_key: "old", state: "done", summary: "old work" }),
    );
    const newer = JSON.stringify({ task_key: "new", state: "done", summary: "before=7 after=7" });
    fs.writeFileSync(path.join(W1, "support", "results", "new.result.json"), newer);
    const t = new Date(Date.now() + 60000);
    fs.utimesSync(path.join(W1, "support", "results", "new.result.json"), t, t);

    const res = view.buildTeamView({ registryPath: f });
    assert.strictEqual(res.agents[0].lastResult.key, "new");
    assert.ok(res.agents[0].lastResult.summary.includes("before=7"));
  });

  it("counts a corrupt task instead of breaking the row", () => {
    const f = registry({ w1: { datadir: W1 } });
    fs.writeFileSync(path.join(W1, "support", "tasks", "broken.task.json"), "{nope");
    const res = view.buildTeamView({ registryPath: f });
    assert.strictEqual(res.agents[0].corruptTasks, 1);
    assert.strictEqual(res.agents[0].state, "idle", "a corrupt file is not work");
  });

  it("alive is null without a probe - never guessed", () => {
    const f = registry({ w1: { datadir: W1 } });
    const res = view.buildTeamView({ registryPath: f });
    assert.strictEqual(res.agents[0].alive, null);
  });

  it("alive is reported when a probe is supplied", () => {
    const f = registry({ w1: { datadir: W1 }, w2: { datadir: W2 } });
    const res = view.buildTeamView({ registryPath: f, isAlive: (e) => e.datadir === W2 });
    const byId = Object.fromEntries(res.agents.map((a) => [a.id, a]));
    assert.strictEqual(byId.w1.alive, false);
    assert.strictEqual(byId.w2.alive, true);
  });

  it("a worker with no datadir says why instead of pretending", () => {
    const f = registry({ broken: { port: 1 } });
    const res = view.buildTeamView({ registryPath: f });
    assert.strictEqual(res.agents[0].state, "unknown");
    assert.ok(/datadir/.test(res.agents[0].reason));
  });
});

describe("t2bq remote workers are not painted as idle", () => {
  it("a worker on another host reports state=remote, never idle", () => {
    const f = path.join(ROOT, "remote-registry.json");
    fs.writeFileSync(
      f,
      JSON.stringify(
        { agents: { far1: { datadir: "/Users/someone/YOY/W1", host: "mini@10.0.0.5", port: 9300 } } },
        null,
        2,
      ),
    );
    const res = view.buildTeamView({ registryPath: f });
    assert.strictEqual(res.agents[0].state, "remote");
    assert.strictEqual(res.counts.remote, 1);
    assert.strictEqual(res.counts.idle, 0, "a remote worker must not be counted as idle");
    // [row 8.1 (vi)] Re-pin 2026-11-17: describeRemoteWorker was extracted and the
    // reason no longer names the transport (the IPC handler cannot ssh at all — that
    // lives in the ops layer). The contract that matters is unchanged: the row must
    // carry a reason saying WHY it is not probed from here, never a bare tile.
    assert.ok(/another host/.test(res.agents[0].reason), res.agents[0].reason);
  });
});
