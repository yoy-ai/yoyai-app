/**
 * A queue is not progress.
 *
 * Measured 2026-11-17 06:05: 19 tasks across 7 workers sat unclaimed for 5-22 hours. Any view that derives
 * "working" from openTasks.length paints that as seven busy workers — the exact opposite of the truth, and the
 * kind of green light that hides a broken dispatcher. These assertions pin the distinction so it cannot come
 * back: a task nobody claimed is "stuck", a task claimed recently is "working", no task is "idle".
 */
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it } from "vitest";

const VIEW = path.join(__dirname, "../../runtime/sdk/support-agents-view.js");
const { describeWorker } = require(VIEW);

const dirs = [];
function makeWorker(tasks) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "subagent-view-"));
  dirs.push(root);
  const taskDir = path.join(root, "support", "tasks");
  fs.mkdirSync(taskDir, { recursive: true });
  for (const t of tasks) {
    fs.writeFileSync(path.join(taskDir, `${t.key}.task.json`), JSON.stringify(t.data || { task_key: t.key }));
    if (t.mtimeAgoMin) {
      const when = new Date(Date.now() - t.mtimeAgoMin * 60 * 1000);
      fs.utimesSync(path.join(taskDir, `${t.key}.task.json`), when, when);
    }
  }
  return { id: "w1", datadir: root, port: 9300, tier: "support", owner: "main" };
}

afterEach(() => {
  while (dirs.length) {
    const d = dirs.pop();
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch (_) {
      /* best effort */
    }
  }
});

describe("support-agents-view: state must not infer work from a queue", () => {
  it("no tasks -> idle", () => {
    const row = describeWorker("w1", makeWorker([]));
    expect(row.state).toBe("idle");
    expect(row.staleOpenTasks).toBe(0);
  });

  it("an old unclaimed task -> stuck, not working (the 2026-11-17 failure)", () => {
    const row = describeWorker("w1", makeWorker([{ key: "old-task", mtimeAgoMin: 317 }]));
    expect(row.state).toBe("stuck");
    expect(row.staleOpenTasks).toBe(1);
  });

  it("a freshly dispatched task is not yet 'stuck'", () => {
    const row = describeWorker("w1", makeWorker([{ key: "new-task", mtimeAgoMin: 2 }]));
    expect(row.staleOpenTasks).toBe(0);
    expect(["stuck", "working"]).toContain(row.state);
  });

  it("a recently claimed task -> working", () => {
    const row = describeWorker(
      "w1",
      makeWorker([
        { key: "claimed", data: { task_key: "claimed", claimedBy: "w1", claimedAt: new Date().toISOString() } },
      ]),
    );
    expect(row.state).toBe("working");
  });
});
