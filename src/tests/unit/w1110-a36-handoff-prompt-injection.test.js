/**
 * W1110-A36 — INHERITED SESSION CUT must reach the PROMPT, not just the return value.
 *
 * W1110-A35 made continuation-host.runMission() read handoff.json, but the
 * system-prompt bridge (reentry-inject → getReentryInjection) still emitted only
 * "## ACTIVE MISSION — resume from cursor". A fresh session therefore had no way
 * to know its predecessor was hard-cut at 85% context, and re-did work whose
 * results were already journalled.
 *
 * These pins lock: (a) the cut context IS injected, (b) zero prompt cost when
 * unusable (stale / foreign / corrupt / no active mission), (c) the prompt path
 * NEVER consumes the note (runMission owns that).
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
const { getReentryInjection, missionsDirFor } = require("../../runtime/ame/reentry-inject.js");
const { ReentryProtocol } = require("../../runtime/ame/reentry-protocol.js");

const MID = "m-critical";
let dataDir;
let mdir;

function mkMission() {
  mdir = path.join(missionsDirFor(dataDir), MID);
  fs.mkdirSync(mdir, { recursive: true });
  const ms = new MissionStore({ dir: mdir, id: MID });
  ms.create({
    objective: "ship the thing",
    plan: [
      { id: "u1", title: "one" },
      { id: "u2", title: "two" },
    ],
  });
  return ms;
}

function writeNote(ms, opts = {}) {
  const cp = SB.checkpoint(ms, opts);
  return { cp, file: path.join(mdir, "handoff.json") };
}

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ame-a36-"));
});
afterEach(() => {
  rmTmpDir(dataDir);
});

describe("A36 — inherited cut reaches the prompt", () => {
  it("P1 zero prompt cost when no handoff exists (baseline unchanged)", () => {
    mkMission();
    const base = new ReentryProtocol({ missionsDir: missionsDirFor(dataDir) }).buildActiveInjection();
    const got = getReentryInjection(dataDir);
    expect(got.injection).toBe(base.injection);
    expect(got.inherited).toBe(null);
    expect(got.injection).not.toMatch(/INHERITED SESSION CUT/);
  });

  it("P2 fresh hard cut at 85% is injected with reason + level + usage", () => {
    const ms = mkMission();
    writeNote(ms, { usedTokens: 900, windowTokens: 1000 });
    const got = getReentryInjection(dataDir);
    expect(got.injection).toMatch(/## INHERITED SESSION CUT/);
    expect(got.injection).toMatch(/context ≥ 85%/);
    expect(got.injection).toMatch(/\(hard\)/);
    expect(got.injection).toMatch(/context 90%/);
    expect(got.inherited.level).toBe("hard");
    expect(got.inherited.reason).toBe("context ≥ 85%");
  });

  it("P3 stale handoff (>6h) is NOT injected", () => {
    const ms = mkMission();
    const { file } = writeNote(ms, { usedTokens: 900, windowTokens: 1000 });
    const note = JSON.parse(fs.readFileSync(file, "utf8"));
    note.at = Date.now() - SB.HANDOFF_MAX_AGE_MS - 60_000;
    fs.writeFileSync(file, JSON.stringify(note));
    const got = getReentryInjection(dataDir);
    expect(got.inherited).toBe(null);
    expect(got.injection).not.toMatch(/INHERITED SESSION CUT/);
  });

  it("P4 handoff for a foreign mission is NOT injected", () => {
    const ms = mkMission();
    const { file } = writeNote(ms, { usedTokens: 900, windowTokens: 1000 });
    const note = JSON.parse(fs.readFileSync(file, "utf8"));
    note.missionId = "some-other-mission";
    fs.writeFileSync(file, JSON.stringify(note));
    const got = getReentryInjection(dataDir);
    expect(got.inherited).toBe(null);
    expect(got.injection).not.toMatch(/INHERITED SESSION CUT/);
  });

  it("P5 prompt path NEVER consumes the note (runMission owns consumption)", () => {
    const ms = mkMission();
    const { file } = writeNote(ms, { usedTokens: 900, windowTokens: 1000 });
    getReentryInjection(dataDir);
    expect(fs.existsSync(file)).toBe(true);
    expect(fs.existsSync(path.join(mdir, "handoff.consumed.json"))).toBe(false);
  });

  it("P6 corrupt handoff JSON costs zero, never throws", () => {
    mkMission();
    fs.writeFileSync(path.join(mdir, "handoff.json"), "{not json");
    const got = getReentryInjection(dataDir);
    expect(got.inherited).toBe(null);
    expect(got.injection).not.toMatch(/INHERITED SESSION CUT/);
  });

  it("P7 partial / older-schema note still renders (no TypeError)", () => {
    mkMission();
    fs.writeFileSync(
      path.join(mdir, "handoff.json"),
      JSON.stringify({ missionId: MID, at: Date.now(), reason: "wall-clock budget exhausted", level: "hard" }),
    );
    const got = getReentryInjection(dataDir);
    expect(got.injection).toMatch(/INHERITED SESSION CUT/);
    expect(got.injection).toMatch(/wall-clock budget exhausted/);
    expect(got.inherited.usage).toBe(null);
  });

  it("P8 formatInheritedHandoff is zero-cost for unusable descriptors", () => {
    expect(SB.formatInheritedHandoff(null)).toBe("");
    expect(SB.formatInheritedHandoff({})).toBe("");
    expect(SB.formatInheritedHandoff({ usable: false, note: { reason: "x" } })).toBe("");
    expect(SB.formatInheritedHandoff({ usable: true, note: null })).toBe("");
  });

  it("P9 prompt cost stays bounded (≤600 chars for the block)", () => {
    const ms = mkMission();
    writeNote(ms, { usedTokens: 900, windowTokens: 1000 });
    const withCut = getReentryInjection(dataDir).injection;
    fs.rmSync(path.join(mdir, "handoff.json"));
    const without = getReentryInjection(dataDir).injection;
    expect(withCut.length).toBeGreaterThan(without.length);
    expect(withCut.length - without.length).toBeLessThanOrEqual(600);
  });

  it("P10 no active mission → no orphan handoff block", () => {
    const got = getReentryInjection(dataDir);
    expect(got.injection).toBe("");
    expect(got.inherited).toBe(null);
  });
});
