/**
 * AME Unit Execution Loop — Wave G6 tests
 *
 * Verifies the OODA+record contract:
 *   - success → unit DONE, cursor advances, journal records it
 *   - failure → bounded internal retry, then PARK (mission never stalls)
 *   - explicit review / blocked / parked outcomes are honoured
 *   - runner throwing is caught (fail-loud, never propagates)
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { rmTmpDir } from "../helpers/tmp-dir.js";

const require = createRequire(import.meta.url);
const { MissionStore, UNIT_STATUS } = require("../../runtime/ame/mission-store.js");
const { UnitExecutor, OUTCOME } = require("../../runtime/ame/unit-executor.js");

let root;

function mkStore(plan) {
  const dir = path.join(root, "m1");
  const ms = new MissionStore({ dir, id: "m1" });
  ms.create({ objective: "test mission", plan });
  return ms;
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ame-g6-"));
});
afterEach(() => {
  rmTmpDir(root);
});

describe("UnitExecutor — success path", () => {
  it("runs a unit, marks DONE, records journal, advances cursor", async () => {
    const store = mkStore([
      { id: "u1", title: "first" },
      { id: "u2", title: "second" },
    ]);
    const ex = new UnitExecutor({ store, run: async () => ({ status: "done", result: "ok" }) });
    const out = await ex.execute("u1");
    expect(out.status).toBe(OUTCOME.DONE);
    expect(out.recorded).toBe(true);
    const d = store.load();
    expect(d.units[0].status).toBe(UNIT_STATUS.DONE);
    expect(d.units[0].result).toBe("ok");
    expect(d.cursor.unitId).toBe("u2");
    expect(store.readJournal().some((e) => e.type === "unit-done" && e.unitId === "u1")).toBe(true);
  });

  it("treats a bare truthy value as success", async () => {
    const store = mkStore([{ id: "u1" }]);
    const ex = new UnitExecutor({ store, run: async () => true });
    const out = await ex.execute("u1");
    expect(out.status).toBe(OUTCOME.DONE);
  });
});

describe("UnitExecutor — failure → retry → park", () => {
  it("retries up to maxAttempts then PARKS (mission never stalls)", async () => {
    const store = mkStore([{ id: "u1" }, { id: "u2" }]);
    let calls = 0;
    const ex = new UnitExecutor({
      store,
      maxAttempts: 3,
      run: async () => {
        calls += 1;
        throw new Error("boom");
      },
    });
    const out = await ex.execute("u1");
    expect(calls).toBe(3);
    expect(out.status).toBe(OUTCOME.PARKED);
    expect(out.attempts).toBe(3);
    const d = store.load();
    expect(d.units[0].status).toBe(UNIT_STATUS.PARKED);
    // mission continues: cursor moved to the other runnable unit
    expect(store.nextRunnable().id).toBe("u2");
  });

  it("succeeds on a later attempt without parking", async () => {
    const store = mkStore([{ id: "u1" }]);
    let calls = 0;
    const ex = new UnitExecutor({
      store,
      maxAttempts: 3,
      run: async () => {
        calls += 1;
        return calls >= 2 ? { status: "done" } : { status: "failed", reason: "flaky" };
      },
    });
    const out = await ex.execute("u1");
    expect(calls).toBe(2);
    expect(out.status).toBe(OUTCOME.DONE);
  });
});

describe("UnitExecutor — explicit outcomes", () => {
  it("honours review outcome", async () => {
    const store = mkStore([{ id: "u1" }]);
    const ex = new UnitExecutor({ store, run: async () => ({ status: "review", result: "needs eyes" }) });
    const out = await ex.execute("u1");
    expect(out.status).toBe(OUTCOME.REVIEW);
    expect(store.load().units[0].status).toBe(UNIT_STATUS.REVIEW);
  });

  it("honours blocked outcome", async () => {
    const store = mkStore([{ id: "u1" }]);
    const ex = new UnitExecutor({ store, run: async () => ({ status: "blocked", reason: "needs key" }) });
    const out = await ex.execute("u1");
    expect(out.status).toBe(OUTCOME.BLOCKED);
    expect(store.load().units[0].status).toBe(UNIT_STATUS.BLOCKED);
  });

  it("honours parked outcome directly", async () => {
    const store = mkStore([{ id: "u1" }]);
    const ex = new UnitExecutor({ store, run: async () => ({ status: "parked", reason: "dep later" }) });
    const out = await ex.execute("u1");
    expect(out.status).toBe(OUTCOME.PARKED);
  });
});

describe("UnitExecutor — normalisation + guards", () => {
  it("normaliseOutcome maps aliases", () => {
    expect(
      UnitExecutor && require("../../runtime/ame/unit-executor.js").normaliseOutcome({ status: "success" }).status,
    ).toBe("done");
    expect(require("../../runtime/ame/unit-executor.js").normaliseOutcome({ status: "ok" }).status).toBe("done");
  });

  it("throws on unknown unit (genuine programming error)", async () => {
    const store = mkStore([{ id: "u1" }]);
    const ex = new UnitExecutor({ store, run: async () => true });
    await expect(ex.execute("nope")).rejects.toThrow();
  });

  it("requires store and run", () => {
    expect(() => new UnitExecutor({})).toThrow();
    expect(() => new UnitExecutor({ store: { startUnit() {} } })).toThrow();
  });
});
