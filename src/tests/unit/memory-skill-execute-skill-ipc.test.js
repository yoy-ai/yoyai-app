// memory-skill-execute-skill-ipc.test.js — [row 840, 2026-11-27] execute-skill IPC wiring
// dead since ff02b1235c (2026-08-06).
//
// WHY THIS EXISTS:
// main.js wires memory-skill-handlers with the LAZY-GETTER convention (deps
// are constructed post-boot, so handlers must resolve them at CALL time):
//     require("./ipc/memory-skill-handlers").register(ipcMain, {
//       getDATA_DIR: () => DATA_DIR,
//       toolExecutor: () => toolExecutor,          // <- getter
//     });
// but the execute-skill handler read `deps.toolExecutor.execTool` off the
// FUNCTION object itself — a function has no .execTool property, so every
// execute-skill call since ff02b1235c fell straight through to
// { success: false, error: "Tool executor not available" }.
// The same convention is invoked correctly elsewhere (integration-mcp-handlers
// resolves `const toolExecutor = getToolExecutor()` before use).
//
// WHAT THIS GUARDS (contract: the delegation seam + the fallback seam):
// 1. Getter-shaped deps { toolExecutor: () => executor } delegate to execTool
//    (RED on the pre-fix code — the 3-month-old dead wire).
// 2. Getter returning null (executor not constructed yet) keeps the fallback.
// 3. No toolExecutor dep at all keeps the fallback.
// 4. Direct-object deps (non-getter) still delegate — defensive dual shape.
// 5. name falls back to toolName when name is absent (existing behaviour pin).
const { register } = require("../../ipc/memory-skill-handlers");
const { makeIpc, call } = require("../helpers/ipc-fixture.js");

const STUB_EXECUTOR = () => ({
  execTool: async (n) => ({ success: true, probe: n }),
});

const D = () => "/tmp/row840-irrelevant";

function makeDeps(toolExecutor) {
  const deps = { getDATA_DIR: D };
  if (toolExecutor !== undefined) deps.toolExecutor = toolExecutor;
  return deps;
}

describe("execute-skill — lazy-getter wiring (row 840)", () => {
  it("delegates to the executor when deps pass a lazy getter (RED pin for the dead wire)", async () => {
    const ipcMain = makeIpc();
    register(ipcMain, makeDeps(STUB_EXECUTOR));
    const res = await call(ipcMain, "execute-skill", { name: "ping" });
    expect(res).toEqual({ success: true, probe: "ping" });
  });

  it("getter resolving to null keeps the unavailable fallback envelope", async () => {
    const ipcMain = makeIpc();
    register(
      ipcMain,
      makeDeps(() => null),
    );
    const res = await call(ipcMain, "execute-skill", { name: "ping" });
    expect(res).toEqual({ success: false, error: "Tool executor not available" });
  });

  it("no toolExecutor dep at all keeps the unavailable fallback envelope", async () => {
    const ipcMain = makeIpc();
    register(ipcMain, makeDeps(undefined));
    const res = await call(ipcMain, "execute-skill", { name: "ping" });
    expect(res).toEqual({ success: false, error: "Tool executor not available" });
  });

  it("direct-object deps (non-getter shape) still delegate", async () => {
    const ipcMain = makeIpc();
    register(ipcMain, makeDeps({ execTool: async (n) => ({ success: true, probe: n }) }));
    const res = await call(ipcMain, "execute-skill", { name: "ping" });
    expect(res).toEqual({ success: true, probe: "ping" });
  });

  it("falls back to toolName when name is absent", async () => {
    const ipcMain = makeIpc();
    register(ipcMain, makeDeps(STUB_EXECUTOR));
    const res = await call(ipcMain, "execute-skill", { toolName: "ping" });
    expect(res).toEqual({ success: true, probe: "ping" });
  });
});
