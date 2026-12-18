// components-repair-ipc.test.js — pin for row components-repair-ipc-reachability
//
// RED on pristine base e1fcff17a (3/3 failed):
//   P1: preload lacks components.repair key
//   P2/P3/P4: no "components.repair" ipcMain.handle registered (undefined)
//
// GREEN contract: the REAL ipc surface — a fake ipcMain.handle map + the real
// registerComponentHandlers() + a manager stub injected through the module's
// own _setManagerForTest seam (repo convention for CJS: vi.mock/Module._load
// cannot reach the dynamic require inside _getManager under the vitest ESM
// runner — see boot-require-smoke.test.js:101 and the laneb precedent).

import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const HANDLERS = path.join(ROOT, "src", "ipc", "component-handlers.js");
const PART = path.join(ROOT, "src", "preload-parts", "ipc-events.js");

function fakeIpcMain() {
  const handles = new Map();
  return {
    handle: (ch, fn) => handles.set(ch, fn),
    _handles: handles,
  };
}

/** Manager stub that records calls, so delegation is asserted, not trusted. */
function stubManager() {
  const calls = { verify: [], repair: [] };
  const mgr = {
    calls,
    list: () => [{ id: "gh", name: "GitHub CLI (gh)", status: "installed" }],
    verify: (id) => {
      calls.verify.push(id);
      return { ok: true, componentId: id, checkedAt: "2026-11-30T00:00:00.000Z" };
    },
    repair: async (id) => {
      calls.repair.push(id);
      if (id === "no-such-component") {
        // Real-manager contract (verified live): get() throws a plain Error.
        throw new Error("Unknown component: no-such-component");
      }
      return { ok: true, repaired: true, componentId: id, version: "2.106.0" };
    },
  };
  return mgr;
}

function makeHarness() {
  const { registerComponentHandlers, _resetForTest, _setManagerForTest } = require(HANDLERS);
  _resetForTest();
  const stub = stubManager();
  _setManagerForTest(stub);
  const ipcMain = fakeIpcMain();
  registerComponentHandlers(ipcMain, { getDataDir: () => "/tmp/yoy-ipc-isolated-test" });
  // NOTE: do NOT reset here — handlers resolve _getManager at INVOCATION time,
  // so the stub must stay cached until the test's awaits complete. The next
  // makeHarness() resets first; afterAll does the final cleanup.
  return { ipcMain, stub };
}

afterAll(() => {
  const { _resetForTest } = require(HANDLERS);
  _resetForTest();
});

describe("components.repair IPC reachability (row components-repair-ipc-reachability)", () => {
  it("P1: preload exposes components.repair next to verify", () => {
    const bridge = require(PART);
    const calls = [];
    const mock = {
      invoke: (...a) => {
        calls.push(a);
        return Promise.resolve("ok");
      },
      send: () => {},
      on: () => {},
      removeAllListeners: () => {},
    };
    const ns = bridge(mock);
    const comp = ns.components;
    expect(comp, "components family must exist in preload bridge").toBeTruthy();
    expect(typeof comp.repair, "components.repair must be a function in preload").toBe("function");
    comp.repair("gh");
    expect(
      calls.some((a) => a[0] === "components.repair" && a[1] && a[1].id === "gh"),
      "components.repair must invoke channel with {id}",
    ).toBe(true);
  });

  it("P2: ipcMain has a components.repair handler delegating to manager repair()", async () => {
    const { ipcMain, stub } = makeHarness();
    const handler = ipcMain._handles.get("components.repair");
    expect(handler, "components.repair handler must be registered").toBeTruthy();
    const res = await handler({}, { id: "gh" });
    // result shape passes through UNCHANGED from the manager
    expect(res).toEqual({ ok: true, repaired: true, componentId: "gh", version: "2.106.0" });
    expect(stub.calls.repair, "handler must delegate to manager.repair(id)").toEqual(["gh"]);
  });

  it("P3: unknown id → clean error object, not a throw", async () => {
    const { ipcMain } = makeHarness();
    const handler = ipcMain._handles.get("components.repair");
    expect(handler).toBeTruthy();
    let threw = false;
    let res;
    try {
      res = await handler({}, { id: "no-such-component" });
    } catch {
      threw = true; // IPC must never leak a raw throw to the renderer
    }
    expect(threw, "handler must return an envelope, never throw").toBe(false);
    expect(res && res.ok).toBe(false);
    // real contract (verified live): plain Error → _fail envelope, serialisable
    expect(res.code).toBe("COMPONENT_ERROR");
    expect(res.error).toBe("Unknown component: no-such-component");
    expect(typeof res.userMessage).toBe("string");
  });

  it("P5: verify on a healthy component performs ZERO repair/install (no network path)", async () => {
    const { ipcMain, stub } = makeHarness();
    const handler = ipcMain._handles.get("components.verify");
    const res = await handler({}, { id: "gh" });
    expect(res && res.ok).toBe(true);
    expect(stub.calls.verify).toEqual(["gh"]);
    expect(stub.calls.repair, "verify must never call repair()").toEqual([]);
  });

  it("P4: malformed id → BAD_REQUEST without touching the manager", async () => {
    const { ipcMain, stub } = makeHarness();
    const handler = ipcMain._handles.get("components.repair");
    const res = await handler({}, { id: "bad/id with spaces" });
    expect(res && res.ok).toBe(false);
    expect(res.code).toBe("BAD_REQUEST");
    expect(stub.calls.repair).toEqual([]);
  });
});
