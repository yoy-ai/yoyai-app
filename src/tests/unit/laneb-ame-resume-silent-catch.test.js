/**
 * [LaneB 2026-11-09] §5 pin tests — AME resume/preflight silent-catch surfacing.
 *
 * Pins the contract added in fix/lane-b-ame-resume-silent-catch:
 *   1. resumeActiveMissions: a torn ledger must NOT silently vanish — the
 *      bridge counts the skip and warns once (fail-open: healthy missions
 *      still resume). The store ALSO warns internally on unreadable JSON;
 *      these tests assert on the BRIDGE's summary, not the store's.
 *   2. step0-preflight: an unreadable missions dir is a PREFLIGHT FAILURE,
 *      never a silent "zero missions" scan.
 *   3. mission-scheduler: a null/thrown ledger reload mid-chain emits
 *      `ledger-reload-failed` (observed via onEvent), never silent reasoning.
 */
import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const { resumeActiveMissions } = await import("../../runtime/ame/runtime-bridge");
const { runStep0Preflight } = await import("../../runtime/ame/step0-preflight");
const { MissionScheduler } = await import("../../runtime/ame/mission-scheduler");
const { MissionStore } = await import("../../runtime/ame/mission-store");

function tmpMissionsDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "laneb-ame2-"));
}

function makeActiveMission(dir, id) {
  const store = new MissionStore({ dir: path.join(dir, id), id });
  store.create({ objective: `objective ${id}`, plan: [{ id: "p1", title: "p1" }] });
  return path.join(dir, id);
}

const bridgeWarns = (spy) => spy.mock.calls.filter((c) => String(c[0]).includes("resumeActiveMissions"));

describe("[LaneB §5] resumeActiveMissions observability", () => {
  it("warns once (bridge summary) when a ledger is torn, and still kicks healthy missions", () => {
    const dir = tmpMissionsDir();
    makeActiveMission(dir, "healthy-1");
    fs.mkdirSync(path.join(dir, "broken-1"), { recursive: true });
    fs.writeFileSync(path.join(dir, "broken-1", "mission.json"), "{ torn");

    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const kicked = [];
    const host = {
      missionsDir: dir,
      getRun: () => () => {},
      run: (desc) => {
        kicked.push(desc.missionId);
        return Promise.resolve("ok");
      },
    };

    try {
      const out = resumeActiveMissions(host);
      // fail-open: the healthy mission still resumes
      expect(out.map((k) => k.missionId)).toEqual(["healthy-1"]);
      expect(kicked).toEqual(["healthy-1"]);
      // the BRIDGE's own warn-once summary fired (store may also warn — separate layer)
      const bw = bridgeWarns(warned);
      expect(bw.length).toBeGreaterThanOrEqual(1);
      expect(bw.length).toBeLessThanOrEqual(2); // once per resume call, not per file
      expect(String(bw[0][0])).toContain("broken-1");
    } finally {
      warned.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("bridge stays silent when every ledger loads cleanly", () => {
    const dir = tmpMissionsDir();
    makeActiveMission(dir, "ok-1");

    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const host = {
      missionsDir: dir,
      getRun: () => () => {},
      run: () => Promise.resolve("ok"),
    };
    try {
      resumeActiveMissions(host);
      expect(bridgeWarns(warned)).toHaveLength(0);
    } finally {
      warned.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("[LaneB §5] step0-preflight unreadable missions dir", () => {
  it("fails preflight when the missions dir cannot be read (not silent empty)", async () => {
    const fileAsDir = path.join(os.tmpdir(), `laneb-notdir-${Date.now()}`);
    fs.writeFileSync(fileAsDir, "i am a file");
    try {
      const res = await runStep0Preflight({ missionsDir: fileAsDir });
      expect(res.pass).toBe(false);
      const reasons = (res.failures || []).map((f) => f.reason || "").join(" | ");
      expect(reasons).toContain("unreadable");
    } finally {
      fs.rmSync(fileAsDir, { force: true });
    }
  });
});

describe("[LaneB §5] mission-scheduler ledger-reload-failed event", () => {
  it("emits ledger-reload-failed when the post-session reload finds a torn ledger", async () => {
    const dir = tmpMissionsDir();
    const missionDir = makeActiveMission(dir, "m-reload");
    const events = [];
    const onEvent = (ev) => events.push(ev);

    const sched = new MissionScheduler({
      dir: missionDir,
      run: () => ({ status: "done", result: null }),
      onEvent,
      sleep: async () => {},
      maxSessions: 1,
    });
    // Corrupt the ledger DURING the session so the authoritative post-session
    // reload hits the null path (store warns; scheduler must surface the event).
    sched._runSession = async () => {
      fs.writeFileSync(path.join(missionDir, "mission.json"), "{ torn mid-session");
      return { result: "completed", unitsRun: 1, summary: "" };
    };

    try {
      await sched.run().catch(() => {});
      const reloadEvents = events.filter((e) => e.type === "ledger-reload-failed");
      expect(reloadEvents.length).toBeGreaterThanOrEqual(1);
      expect(String(reloadEvents[0].error || "").length).toBeGreaterThan(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
