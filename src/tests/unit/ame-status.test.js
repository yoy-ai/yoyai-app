/**
 * ame-status.test.js
 *
 * WHY (AME review F6): "AME is broken" and "AME is not armed" were indistinguishable from outside, because nothing
 * surfaced the armed state. This pins the four answers the status must give, including the one that matters most:
 * absence of a state file means "never initialised", NOT an error and NOT armed.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const nodeRequire = createRequire(import.meta.url);
const { ameStatus, formatStatus } = nodeRequire("../../runtime/ame/ame-status.js");

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ame-status-"));
});
afterEach(() => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
});

function mission(id, status) {
  const d = path.join(dir, "workspace", "missions", id);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, "mission.json"), JSON.stringify({ id, status }));
}

describe("AME status", () => {
  it("reports 'never initialised' when there is no state file — not an error, not armed", () => {
    const s = ameStatus({ dataDir: dir });
    expect(s.installed).toBe(false);
    expect(s.armed).toBe(false);
    expect(s.reason).toMatch(/never initialised/);
    expect(formatStatus(s)).toMatch(/AME armed: no/);
  });

  it("reports armed when an active mission id exists", () => {
    fs.mkdirSync(path.join(dir, "workspace"), { recursive: true });
    fs.writeFileSync(path.join(dir, "workspace", "nightshift-state.json"), JSON.stringify({ activeMissionId: "m-1", armedAt: "2026-11-22T10:00" }));
    const s = ameStatus({ dataDir: dir });
    expect(s.installed).toBe(true);
    expect(s.armed).toBe(true);
    expect(s.reason).toBe("armed");
    expect(s.since).toBe("2026-11-22T10:00");
  });

  it("reports not-armed with the human-action reason when the state exists but no mission is confirmed", () => {
    fs.mkdirSync(path.join(dir, "workspace"), { recursive: true });
    fs.writeFileSync(path.join(dir, "workspace", "nightshift-state.json"), JSON.stringify({ activeMissionId: null }));
    const s = ameStatus({ dataDir: dir });
    expect(s.installed).toBe(true);
    expect(s.armed).toBe(false);
    expect(s.reason).toMatch(/human action/);
  });

  it("counts live vs abandoned vs complete missions so 'active 37' can never be mistaken for progress", () => {
    mission("m1", "active");
    mission("m2", "active");
    mission("m3", "abandoned");
    mission("m4", "complete");
    const s = ameStatus({ dataDir: dir });
    expect(s.missions.active).toBe(2);
    expect(s.missions.abandoned).toBe(1);
    expect(s.missions.complete).toBe(1);
    expect(formatStatus(s)).toMatch(/active 2 \/ abandoned 1 \/ complete 1/);
  });

  it("is safe with no dataDir at all", () => {
    const s = ameStatus({});
    expect(s.armed).toBe(false);
    expect(s.reason).toBe("no-data-dir");
    expect(formatStatus(null)).toBe("AME: unknown");
  });
});
