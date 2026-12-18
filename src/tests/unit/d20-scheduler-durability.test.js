// D20 — Scheduler (TaskStore / TaskQueue) durability & guard regression
// Fail-first: executed BEFORE the fix -> must fail (no atomic updateInQueue, no caps).
const path = require("path");
const fs = require("fs");

const REPO = path.resolve(__dirname, "../../.."); // .../source
const STORE_SRC = path.join(REPO, "src/runtime/scheduler/task-store.js");
const QUEUE_SRC = path.join(REPO, "src/runtime/scheduler/task-queue.js");

const storeSrc = fs.readFileSync(STORE_SRC, "utf8");
const queueSrc = fs.readFileSync(QUEUE_SRC, "utf8");

describe("D20 — TaskStore guards (source)", () => {
  test("addMonitor enforces a cap (mirrors addTask MAX_TASKS)", () => {
    expect(/MAX_MONITORS/.test(storeSrc)).toBe(true);
    expect(/addMonitor[\s\S]{0,260}MAX_MONITORS/.test(storeSrc)).toBe(true);
  });

  test("addToQueue enforces a cap (mirrors addTask MAX_TASKS)", () => {
    expect(/MAX_QUEUE/.test(storeSrc)).toBe(true);
    expect(/addToQueue[\s\S]{0,260}MAX_QUEUE/.test(storeSrc)).toBe(true);
  });

  test("TaskStore exposes an atomic updateInQueue (no remove+add gap)", () => {
    expect(/updateInQueue\s*\(/.test(storeSrc)).toBe(true);
  });
});

describe("D20 — TaskQueue uses atomic update, not remove+add (fake store)", () => {
  const { TaskQueue } = require(path.join(REPO, "src/runtime/scheduler/task-queue.js"));

  function makeFake(initialTask) {
    const calls = [];
    const fake = {
      _q: [initialTask],
      addToQueue(t) {
        calls.push("add");
        this._q.push(t);
        return t;
      },
      getQueue() {
        return this._q;
      },
      removeFromQueue(id) {
        calls.push("remove");
        this._q = this._q.filter((q) => q.id !== id);
      },
      updateInQueue(id, patch) {
        calls.push("update");
        const i = this._q.findIndex((q) => q.id === id);
        if (i < 0) return null;
        this._q[i] = { ...this._q[i], ...patch };
        return this._q[i];
      },
    };
    return { fake, calls };
  }

  test("advanceStep persists via updateInQueue (atomic), never remove+add", () => {
    const { fake, calls } = makeFake({
      id: "t1",
      name: "x",
      steps: [{ stepNum: 1 }, { stepNum: 2 }],
      currentStep: 0,
      status: "PENDING",
      updatedAt: 0,
    });
    const q = new TaskQueue(fake);
    q.advanceStep("t1", "ok");
    expect(calls).toContain("update");
    expect(calls).not.toContain("remove");
    expect(calls).not.toContain("add");
  });

  test("pause persists via updateInQueue (atomic)", () => {
    const { fake, calls } = makeFake({
      id: "t2",
      name: "y",
      steps: [],
      currentStep: 0,
      status: "RUNNING",
      updatedAt: 0,
    });
    const q = new TaskQueue(fake);
    q.pause("t2", "hold");
    expect(calls).toContain("update");
    expect(calls).not.toContain("remove");
  });

  test("fail persists via updateInQueue (atomic)", () => {
    const { fake, calls } = makeFake({
      id: "t3",
      name: "z",
      steps: [],
      currentStep: 0,
      status: "RUNNING",
      updatedAt: 0,
    });
    const q = new TaskQueue(fake);
    q.fail("t3", "boom");
    expect(calls).toContain("update");
    expect(calls).not.toContain("remove");
  });
});
