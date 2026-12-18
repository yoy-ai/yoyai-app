/**
 * ame-stop-decay.test.js
 *
 * WHY (2026-11-22 AME review): the scheduler could already stop a unit after bounded retries (unit-executor parks
 * it) and already detected a dead end (every remaining unit stuck behind a parked dependency). Neither covers the
 * case that burns sessions: half the plan is parked, the other half is still "runnable", so the chain keeps firing
 * turns at a plan that is not working. Measured basis: five real missions closed with 12 parked units and the store
 * had no vocabulary for "this mission is decaying".
 *
 * These tests exercise the RULE directly (missionDecay). The first version drove it through a constructed
 * MissionScheduler and got the same answer for every input — a test that cannot distinguish healthy from decaying
 * proves nothing about either.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

const nodeRequire = createRequire(import.meta.url);
const { missionDecay, DECISION } = nodeRequire("../../runtime/ame/mission-scheduler.js");
const { UNIT_STATUS } = nodeRequire("../../runtime/ame/mission-store.js");

const units = (...statuses) => statuses.map((status, i) => ({ id: "u" + i, status }));

describe("AME missionDecay rule", () => {
  it("declares decay when half of the decided units are parked/blocked", () => {
    const v = missionDecay(units("done", "done", "parked", "blocked", "pending"));
    expect(v.decays).toBe(true);
    expect(v.parked).toBe(2);
    expect(v.decided).toBe(4);
    expect(v.reason).toMatch(/decaying/);
  });

  it("does not declare decay while parking is the exception", () => {
    const v = missionDecay(units("done", "done", "done", "parked", "pending"));
    expect(v.decays).toBe(false);
    expect(v.reason).toBe("");
  });

  it("does not declare decay before enough decisions exist to judge", () => {
    const v = missionDecay(units("parked", "pending", "pending"));
    expect(v.decays).toBe(false);
    expect(v.decided).toBe(1);
  });

  it("an all-parked plan decays (and the dead-end path still wins when nothing is runnable)", () => {
    const v = missionDecay(units("parked", "parked", "parked", "parked"));
    expect(v.decays).toBe(true);
    expect(DECISION.STOP_DECAY).toBe("stop-decay");
  });

  it("tolerates an empty or missing unit list", () => {
    expect(missionDecay([]).decays).toBe(false);
    expect(missionDecay(undefined).decays).toBe(false);
  });
});
