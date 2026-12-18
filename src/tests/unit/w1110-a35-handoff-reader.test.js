/**
 * AME W1110-A35 — handoff.json must have a READER (write-only contract bug).
 *
 * Before this pin: checkpoint() wrote handoff.json and NOTHING in src/ ever
 * read it (grep -rn "handoff.json" src/ => writeHandoff only). A successor
 * session therefore always started blind to why its predecessor was cut, and
 * the file stayed on disk as a fossil forever.
 *
 * Anti-regression: these asserts fail against the pre-fix tree
 *   - SB.readHandoff / SB.consumeHandoff did not exist
 *   - checkpoint() result had no inherited-cut surface
 *   - stale handoff survived the next session
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { rmTmpDir } from "../helpers/tmp-dir.js";

const require = createRequire(import.meta.url);
const { MissionStore } = require("../../runtime/ame/mission-store.js");
const SB = require("../../runtime/ame/session-boundary.js");
const { runMission } = require("../../runtime/ame/continuation-host.js");

let root;
const PLAN = [{ id: "u1", title: "one", status: "pending" }];

function mkMission(id, now) {
  const dir = path.join(root, id);
  const ms = new MissionStore({ dir, id, ...(now ? { now } : {}) });
  ms.create({ objective: "ship the thing", plan: PLAN });
  return { ms, dir };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ame-a35-"));
});
afterEach(() => {
  rmTmpDir(root);
});

describe("A35-1 reader exists (the write-only bug)", () => {
  it("exposes readHandoff + consumeHandoff", () => {
    expect(typeof SB.readHandoff).toBe("function");
    expect(typeof SB.consumeHandoff).toBe("function");
  });

  it("returns null when no handoff was ever written", () => {
    const { ms } = mkMission("m1");
    expect(SB.readHandoff(ms)).toBeNull();
  });
});

describe("A35-2 round-trip: write then read", () => {
  it("reads back a hard-cut note with its reason/level/usage intact", () => {
    const { ms } = mkMission("m1");
    const cp = SB.checkpoint(ms, { usedTokens: 900, windowTokens: 1000 });
    expect(cp.handoffPath).toBeTruthy();

    const r = SB.readHandoff(ms);
    expect(r).not.toBeNull();
    expect(r.usable).toBe(true);
    expect(r.note.reason).toBe("context \u2265 85%");
    expect(r.note.level).toBe("hard");
    expect(r.note.usage).toBeCloseTo(0.9, 5);
    expect(r.note.missionId).toBe("m1");
  });

  it("treats an unparseable file as absent instead of throwing", () => {
    const { ms, dir } = mkMission("m1");
    fs.writeFileSync(path.join(dir, "handoff.json"), "{ not json");
    expect(() => SB.readHandoff(ms)).not.toThrow();
    expect(SB.readHandoff(ms)).toBeNull();
  });
});

describe("A35-3 staleness + mission isolation", () => {
  it("flags a note older than maxAgeMs as stale and unusable", () => {
    const past = Date.now() - 7 * 60 * 60 * 1000; // 7h > 6h default
    const { ms } = mkMission("m1", () => past);
    SB.checkpoint(ms, { usedTokens: 900, windowTokens: 1000 });

    const r = SB.readHandoff(new MissionStore({ dir: ms.dir, id: "m1" }));
    expect(r).not.toBeNull();
    expect(r.stale).toBe(true);
    expect(r.usable).toBe(false);
    expect(r.reason).toMatch(/stale/);
  });

  it("ignores a note belonging to a different mission", () => {
    const { ms, dir } = mkMission("m1");
    SB.checkpoint(ms, { usedTokens: 900, windowTokens: 1000 });
    // same dir, different mission id => foreign note
    const other = new MissionStore({ dir, id: "m9" });
    const r = SB.readHandoff(other);
    expect(r.missionMismatch).toBe(true);
    expect(r.usable).toBe(false);
  });
});

describe("A35-4 consumption archives instead of replaying", () => {
  it("moves handoff.json to handoff.consumed.json", () => {
    const { ms, dir } = mkMission("m1");
    SB.checkpoint(ms, { usedTokens: 900, windowTokens: 1000 });
    const archived = SB.consumeHandoff(ms);
    expect(archived).toBeTruthy();
    expect(fs.existsSync(path.join(dir, "handoff.json"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "handoff.consumed.json"))).toBe(true);
    expect(SB.readHandoff(ms)).toBeNull(); // no replay
  });

  it("is fail-silent when there is nothing to consume", () => {
    const { ms } = mkMission("m1");
    expect(SB.consumeHandoff(ms)).toBeNull();
  });
});

describe("A35-5 continuation-host actually inherits the cut", () => {
  it("reports resumedFrom on the session AFTER a hard cut", async () => {
    const { ms, dir } = mkMission("m1");
    // session 1 cuts hard on context
    SB.checkpoint(ms, { usedTokens: 900, windowTokens: 1000 });

    // session 2 runs the same mission with plenty of budget
    const r = await runMission({ dir, run: async () => ({ status: "done" }) });
    expect(r.ran).toBe(true);
    expect(r.resumedFrom).not.toBeNull();
    expect(r.resumedFrom.level).toBe("hard");
    expect(r.resumedFrom.reason).toBe("context \u2265 85%");
    expect(r.inheritedState).toBe("consumed");
    expect(r.consumedHandoffPath).toBeTruthy();
  });

  it("reports none + null when there is no prior handoff", async () => {
    const { dir } = mkMission("m1");
    const r = await runMission({ dir, run: async () => ({ status: "done" }) });
    expect(r.resumedFrom).toBeNull();
    expect(r.inheritedState).toBe("none");
  });

  it("logs (does not silently swallow) an ignored stale handoff", async () => {
    const past = Date.now() - 7 * 60 * 60 * 1000;
    const dir = path.join(root, "m1");
    const ms = new MissionStore({ dir, id: "m1", now: () => past });
    ms.create({ objective: "ship", plan: PLAN });
    SB.checkpoint(ms, { usedTokens: 900, windowTokens: 1000 });

    const r = await runMission({ dir, run: async () => ({ status: "done" }) });
    expect(r.resumedFrom).toBeNull();
    expect(r.inheritedState).toMatch(/^ignored: .*stale/);
    // stale note is left on disk for post-mortem, never replayed
    expect(fs.existsSync(path.join(dir, "handoff.json"))).toBe(true);
  });
});
