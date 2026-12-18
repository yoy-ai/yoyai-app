"use strict";

/**
 * T2-BO - the product-side delegation primitive.
 *
 * Today the entire sub-agent capability lives in HQ python scripts. A YOY user has no delegate tool, no
 * registry the app reads, and no way for a main agent to hand a scoped task to a worker — so the feature
 * is invisible in the product. This pins the primitive: pick an honest worker, write a task, mint a lease
 * only when writes are requested, and surface failures as reasons.
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const svc = require(path.join(__dirname, "../../runtime/sdk/delegation-service.js"));

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "t2bo-deleg-"));
const W1 = path.join(ROOT, "Worker1");
const W2 = path.join(ROOT, "Worker2");

function registry(entries) {
  const f = path.join(ROOT, "registry.json");
  fs.writeFileSync(f, JSON.stringify({ agents: entries }, null, 2));
  return f;
}

function mkWorker(dir) {
  fs.mkdirSync(path.join(dir, "support", "tasks"), { recursive: true });
  fs.mkdirSync(path.join(dir, "support", "results"), { recursive: true });
}

describe("t2bo delegation service", () => {
  beforeEach(() => {
    fs.rmSync(W1, { recursive: true, force: true });
    fs.rmSync(W2, { recursive: true, force: true });
    mkWorker(W1);
    mkWorker(W2);
  });

  it("refuses a request with no objective or no done-criteria", () => {
    assert.strictEqual(svc.delegate({ doneCriteria: "x" }).reason, svc.REASON.BAD_REQUEST);
    assert.strictEqual(svc.delegate({ objective: "x" }).reason, svc.REASON.BAD_REQUEST);
  });

  it("refuses when the registry is missing (no workers is a reason, not a crash)", () => {
    const res = svc.delegate({
      objective: "audit a file",
      doneCriteria: "counts quoted",
      registryPath: path.join(ROOT, "does-not-exist.json"),
    });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.reason, svc.REASON.NO_REGISTRY);
  });

  it("writes a task file into the chosen worker and calls wake with its identity", () => {
    const f = registry({ w1: { datadir: W1, root: W1, port: 9300 } });
    let woken = null;
    const res = svc.delegate({
      objective: "audit speech-tools fs calls",
      doneCriteria: "before/after counts quoted",
      registryPath: f,
      wake: (w) => {
        woken = w;
      },
    });
    assert.strictEqual(res.ok, true, JSON.stringify(res));
    assert.strictEqual(res.worker, "w1");
    const task = JSON.parse(fs.readFileSync(res.taskFile, "utf8"));
    assert.strictEqual(task.objective, "audit speech-tools fs calls");
    assert.strictEqual(task.done_criteria, "before/after counts quoted");
    assert.strictEqual(task.readOnly, true, "no paths means read-only by construction");
    assert.strictEqual(res.leaseFile, null, "no lease for a read-only task");
    assert.strictEqual(woken.id, "w1");
  });

  it("skips a worker that already has an unfinished task", () => {
    const f = registry({
      busy: { datadir: W1, root: W1 },
      free: { datadir: W2, root: W2 },
    });
    fs.writeFileSync(
      path.join(W1, "support", "tasks", "old.task.json"),
      JSON.stringify({ task_key: "old", objective: "x", state: "queued" }),
    );
    const res = svc.delegate({ objective: "do a thing", doneCriteria: "proven", registryPath: f });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.worker, "free", "the busy worker must be skipped");
  });

  it("skips a worker that is not alive", () => {
    const f = registry({ dead: { datadir: W1, root: W1 }, alive: { datadir: W2, root: W2 } });
    const res = svc.delegate({
      objective: "do a thing",
      doneCriteria: "proven",
      registryPath: f,
      isAlive: (e) => e.datadir === W2,
    });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.worker, "alive");
  });

  it("honours a preferred worker when it is viable", () => {
    const f = registry({ a: { datadir: W1, root: W1 }, b: { datadir: W2, root: W2 } });
    const res = svc.delegate({ objective: "x y", doneCriteria: "z", registryPath: f, prefer: "b" });
    assert.strictEqual(res.worker, "b");
  });

  it("mints a scoped lease when paths are given, and the lease names only those paths", () => {
    const f = registry({ w1: { datadir: W1, root: W1 } });
    const res = svc.delegate({
      objective: "fix one file",
      doneCriteria: "node --check passes",
      paths: ["src/a.js"],
      registryPath: f,
      lease: { maxLines: 40 },
    });
    assert.strictEqual(res.ok, true, JSON.stringify(res));
    assert.ok(res.leaseFile, "a write task must carry a lease");
    const lease = JSON.parse(fs.readFileSync(res.leaseFile, "utf8"));
    assert.deepStrictEqual(lease.paths, ["src/a.js"]);
    assert.strictEqual(lease.taskKey, res.taskKey, "lease must be bound to the task");
  });

  it("refuses a paths value that is not an array of strings", () => {
    const f = registry({ w1: { datadir: W1, root: W1 } });
    const res = svc.delegate({ objective: "x", doneCriteria: "y", paths: [""], registryPath: f });
    assert.strictEqual(res.reason, svc.REASON.BAD_REQUEST);
  });

  it("a failed wake still leaves a queued task (recoverable, not lost)", () => {
    const f = registry({ w1: { datadir: W1, root: W1 } });
    const res = svc.delegate({
      objective: "do a thing",
      doneCriteria: "proven",
      registryPath: f,
      wake: () => {
        throw new Error("cdp down");
      },
    });
    assert.strictEqual(res.ok, true, "the files are on disk; the worker poller can still pick it up");
    assert.ok(fs.existsSync(res.taskFile));
  });

  it("task keys are filesystem-safe and unique enough", () => {
    const k1 = svc.taskKeyFor("Fix: the /weird\\ path!!");
    assert.ok(/^t-[a-z0-9]+-[a-z0-9-]+$/.test(k1), k1);
    assert.ok(!/[\\/:*?"<>|]/.test(k1), "must contain no path-hostile characters");
  });
});
