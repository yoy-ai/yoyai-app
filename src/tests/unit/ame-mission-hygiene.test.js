/**
 * ame-mission-hygiene.test.js
 *
 * WHY: 30 of 40 missions in the 28-day window were `stub27`…`stub30` debris with five pending units each. They
 * counted as "active", so 150 of 181 "open units" were phantom and every number derived from the store was wrong.
 * These tests pin what the sweep will and will not abandon, using real mission-shaped fixtures on a temp dir.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const nodeRequire = createRequire(import.meta.url);
const { sweep, classify } = nodeRequire("../../runtime/ame/ame-mission-hygiene.js");

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ame-hyg-"));
});
afterEach(() => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
});

function writeMission(id, body) {
  const d = path.join(dir, id);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, "mission.json"), JSON.stringify({ id, ...body }, null, 1));
}

const pendingUnits = (n) => Array.from({ length: n }, (_, i) => ({ id: "u" + i, status: "pending" }));

describe("AME mission hygiene", () => {
  it("classifies stub debris with zero decided units as abandonable", () => {
    const v = classify({ objective: "stub27", status: "active", units: pendingUnits(5) });
    expect(v).not.toBeNull();
    expect(v.reason).toMatch(/stub/);
  });

  it("leaves a stub-named mission alone if real work was decided", () => {
    const v = classify({
      objective: "stub27",
      status: "active",
      units: [{ id: "u0", status: "done" }, ...pendingUnits(2)],
    });
    expect(v).toBeNull();
  });

  it("abandons an idle active mission with no decided units", () => {
    const v = classify({
      objective: "real sounding mission",
      status: "active",
      updatedAt: Date.now() - 30 * 86400000,
      units: pendingUnits(3),
    });
    expect(v).not.toBeNull();
    expect(v.reason).toMatch(/idle/);
  });

  it("never touches complete or already-abandoned missions", () => {
    expect(classify({ objective: "stub1", status: "complete", units: [] })).toBeNull();
    expect(classify({ objective: "stub1", status: "abandoned", units: [] })).toBeNull();
  });

  it("dry run reports without writing; --apply writes ABANDONED with a reason", () => {
    writeMission("m-stub", { objective: "stub30", status: "active", units: pendingUnits(5) });
    writeMission("m-real", { objective: "ship the onboarding wizard", status: "active", updatedAt: Date.now(), units: pendingUnits(3) });

    const dry = sweep(dir, {});
    expect(dry.abandoned.map((a) => a.id)).toEqual(["m-stub"]);
    const after = JSON.parse(fs.readFileSync(path.join(dir, "m-stub", "mission.json"), "utf8"));
    expect(after.status).toBe("active"); // dry run changed nothing

    const applied = sweep(dir, { apply: true });
    expect(applied.abandoned.map((a) => a.id)).toEqual(["m-stub"]);
    const written = JSON.parse(fs.readFileSync(path.join(dir, "m-stub", "mission.json"), "utf8"));
    expect(written.status).toBe("abandoned");
    expect(written.abandonReason).toMatch(/stub/);
    expect(written.abandonedAt).toBeTruthy();

    // second pass is idempotent: nothing left to abandon
    expect(sweep(dir, { apply: true }).abandoned).toEqual([]);
  });
});
