/**
 * Remote workers must show real state, with the age of the evidence attached.
 *
 * Measured 2026-11-17: all seven workers run on other machines, so the panel's IPC (which cannot ssh) reported
 * every one of them as state="remote" with no counts. The fleet Boss actually runs was invisible in the UI. The
 * ops layer now publishes a snapshot; these assertions pin how it is merged and — more importantly — that a
 * stale snapshot is labelled stale instead of being painted as live state.
 */
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it } from "vitest";

const VIEW = path.join(__dirname, "../../runtime/sdk/support-agents-view.js");
const { buildTeamView } = require(VIEW);

const tmpFiles = [];
function writeJson(obj) {
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "team-view-")), "f.json");
  tmpFiles.push(p);
  fs.writeFileSync(p, JSON.stringify(obj));
  return p;
}

afterEach(() => {
  while (tmpFiles.length) {
    const p = tmpFiles.pop();
    try {
      fs.rmSync(path.dirname(p), { recursive: true, force: true });
    } catch (_) {
      /* best effort */
    }
  }
});

const registry = {
  agents: {
    fay1: { host: "macmini1@100.124.225.81", datadir: "/nonexistent/Fay1", port: 9300, tier: "support" },
    hugo1: { host: "macmini1@100.97.44.47", datadir: "/nonexistent/Hugo1", port: 9318, tier: "support" },
  },
};

describe("team view: remote workers come from the ops snapshot", () => {
  it("no snapshot -> remote with an honest reason (not fake idle)", () => {
    const view = buildTeamView({ registryPath: writeJson(registry) });
    for (const row of view.agents) {
      expect(row.state).toBe("remote");
      expect(String(row.reason)).toContain("no ops snapshot");
    }
  });

  it("fresh snapshot -> real counts, stateSource ops-snapshot", () => {
    const snap = writeJson({
      generatedAt: Date.now(),
      workers: {
        fay1: { alive: true, port: 9300, openTasks: 2, staleOpenTasks: 1, tasks: [{ key: "t1", ageMinutes: 90 }] },
        hugo1: { alive: true, port: 9318, openTasks: 0, staleOpenTasks: 0, tasks: [] },
      },
    });
    const view = buildTeamView({ registryPath: writeJson(registry), statusPath: snap });
    const fay1 = view.agents.find((r) => r.id === "fay1");
    const hugo1 = view.agents.find((r) => r.id === "hugo1");
    expect(fay1.state).toBe("stuck"); // queued work nobody claimed is not "working"
    expect(fay1.openTasks.length).toBe(1);
    expect(fay1.staleOpenTasks).toBe(1);
    expect(fay1.stateSource).toBe("ops-snapshot");
    expect(hugo1.state).toBe("idle");
    expect(hugo1.alive).toBe(true);
  });

  it("stale snapshot -> labelled ops-snapshot-stale with its age, never silent trust", () => {
    const snap = writeJson({
      generatedAt: Date.now() - 60 * 60 * 1000,
      workers: { fay1: { alive: true, port: 9300, openTasks: 3, staleOpenTasks: 3, tasks: [] }, hugo1: {} },
    });
    const view = buildTeamView({ registryPath: writeJson(registry), statusPath: snap });
    const fay1 = view.agents.find((r) => r.id === "fay1");
    expect(fay1.stateSource).toBe("ops-snapshot-stale");
    expect(fay1.snapshotAgeMinutes).toBeGreaterThanOrEqual(59);
    expect(String(fay1.reason)).toContain("treat as history");
  });
});
