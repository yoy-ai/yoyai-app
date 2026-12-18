/**
 * W1110-A29 — MissionPlanner must not blank per-unit AME metadata.
 *
 * Bug (pre-fix, proven red): validatePlan() normalised units through a
 * 5-key whitelist (id/title/semanticKey/dependsOn/meta). Every other field a
 * decomposer attached was silently discarded, so `estMinutes`, `recheck`,
 * `maxAttempts` and `deterministicFailure` arrived at MissionStore.create() as
 * undefined and _normUnit() wrote them back as null. Consequences, all silent:
 *   - mission-store nextRunnable({windowMs}) never deferred a 30-min unit into
 *     a 10-min tick (the claim→die→stale→reset waste loop Wave 1.3 fixed),
 *   - the Wave 2.4 deterministic-failure fence never armed,
 *   - recheck probes (Wave 1.6 blocker self-clear) never existed on the unit.
 *
 * Contract under pin: validatePlan normalises IDENTITY + TOPOLOGY only, and
 * carries caller metadata through unchanged. Execution progress
 * (status/attempts/result/blockers) is deliberately NOT inherited.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { rmTmpDir } from "../helpers/tmp-dir.js";

const require = createRequire(import.meta.url);
const { MissionStore } = require("../../runtime/ame/mission-store.js");
const { validatePlan, materialise, MissionPlanner } = require("../../runtime/ame/mission-planner.js");

let root;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ame-w1110-a29-"));
});
afterEach(() => {
  rmTmpDir(root);
});

// Fence-free unit: only estMinutes, so the store's window fit-gate (not the
// deterministic-failure fence) is the gate under test in A29-5.
const FIT_UNIT = { id: "u1", title: "Long task", estMinutes: 30 };

const HARDENED_UNIT = {
  id: "u1",
  title: "Long task",
  estMinutes: 30,
  maxAttempts: 2,
  recheck: { type: "file-exists", value: "/tmp/a29-probe" },
  deterministicFailure: { signature: "same-params", at: "2026-11-10T00:00:00.000Z" },
};

describe("W1110-A29 validatePlan metadata passthrough", () => {
  it("A29-1 keeps the AME hardening fields on normalised units", () => {
    const v = validatePlan([HARDENED_UNIT, { id: "u2", dependsOn: ["u1"] }]);
    expect(v.ok).toBe(true);
    const u1 = v.units[0];
    expect(u1.estMinutes).toBe(30);
    expect(u1.maxAttempts).toBe(2);
    expect(u1.recheck).toEqual({ type: "file-exists", value: "/tmp/a29-probe" });
    expect(u1.deterministicFailure).toEqual(HARDENED_UNIT.deterministicFailure);
  });

  it("A29-2 survives plan() → materialise() → reload (the real path)", async () => {
    const planner = new MissionPlanner({ decompose: async () => [HARDENED_UNIT] });
    const plan = await planner.plan("overnight refactor");
    materialise(new MissionStore({ dir: root }), plan, true);

    const [u] = new MissionStore({ dir: root }).load().units;
    expect(u.id).toBe("u1");
    expect(u.estMinutes).toBe(30);
    expect(u.maxAttempts).toBe(2);
    expect(u.recheck).toEqual({ type: "file-exists", value: "/tmp/a29-probe" });
    expect(u.deterministicFailure).not.toBeNull();
  });

  it("A29-3 still normalises identity/topology and does NOT inherit execution state", () => {
    const v = validatePlan([
      {
        estMinutes: 5,
        status: "done",
        attempts: 9,
        result: { leaked: true },
        blockers: ["stale"],
      },
      { id: "b", title: "", semanticKey: "", dependsOn: "not-an-array" },
    ]);
    expect(v.ok).toBe(true);
    const [a, b] = v.units;

    // identity defaults still applied by the planner
    expect(a.id).toBe("u001");
    expect(a.title).toBe("unit 1");
    expect(b.title).toBe("b");
    expect(b.dependsOn).toEqual([]); // non-array deps are not trusted

    // progress must never come from a plan
    expect(a.status).toBeUndefined();
    expect(a.attempts).toBeUndefined();
    expect(a.result).toBeUndefined();
    expect(a.blockers).toBeUndefined();

    // ...while unknown metadata is preserved (no future silent-drop regression)
    expect(a.estMinutes).toBe(5);
  });

  it("A29-4 carries unrecognised future fields (anti-whitelist guard)", () => {
    const v = validatePlan([{ id: "x", futureField: { keep: true }, costBudget: 42 }]);
    expect(v.units[0].futureField).toEqual({ keep: true });
    expect(v.units[0].costBudget).toBe(42);
  });

  it("A29-5 the fit-gate actually arms — 30-min unit is window-deferred, not claimed", () => {
    const planner = new MissionPlanner({ decompose: async () => [FIT_UNIT] });
    return planner.plan("long job").then((plan) => {
      const store = new MissionStore({ dir: root });
      materialise(store, plan, true);

      // 10-minute tick window vs a 30-minute unit → must defer, never claim.
      const tight = store.hasRunnableWork({ windowMs: 10 * 60 * 1000 });
      expect(tight.runnable).toBe(false);
      expect(tight.reason).toMatch(/window-deferred/);
      expect(store.nextRunnable({ windowMs: 10 * 60 * 1000 })).toBeNull();

      // A window wide enough must still claim it (the gate defers, not blocks).
      const wide = store.hasRunnableWork({ windowMs: 60 * 60 * 1000 });
      expect(wide.runnable).toBe(true);
      expect(wide.next.id).toBe("u1");
    });
  });

  it("A29-6 source keeps a passthrough spread in validatePlan (static anti-regression)", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/runtime/ame/mission-planner.js"), "utf8");
    const fn = src.slice(src.indexOf("function validatePlan"), src.indexOf("function heuristicDecompose"));
    expect(fn).toContain("...passthrough");
    expect(fn).not.toMatch(/dependsOn: Array\.isArray\(u\.dependsOn\)/);
  });
});
