/**
 * Regression: #925 F8 — nerve:get-status ghost call
 *
 * Before fix: src/ipc/qa-handlers.js did `const nerveBus = require("../chatroom/nerve-bus")`
 * then called `nerveBus.getStatus()` — but nerve-bus exports { nerveBus, STATUS, THRESHOLDS },
 * so the MODULE has no getStatus. TypeError was swallowed by the handler catch and the
 * IPC always returned { success:false }.
 *
 * After fix: destructure the shared instance { nerveBus } (same as nerve-endpoints.js L25).
 */
// vitest injects globals (describe/it/expect) — no import needed in this setup
const path = require("path");

// Direct guard: module shape must expose the instance and NOT a top-level getStatus.
describe("#925 F8 — nerve-bus module shape", () => {
  it("exports the shared instance, not a top-level getStatus", () => {
    const mod = require(path.join(__dirname, "../../chatroom/nerve-bus"));
    expect(mod.nerveBus).toBeTruthy();
    expect(typeof mod.nerveBus.getStatus).toBe("function");
    expect(typeof mod.getStatus).toBe("undefined");
  });
});

// Behaviour guard: register the handlers against a mock ipcMain and invoke the
// nerve:get-status channel — must resolve success:true with a real status object.
describe("#925 F8 — nerve:get-status IPC behaviour", () => {
  it("handler returns success:true (no swallowed TypeError)", async () => {
    const channels = {};
    const ipcMain = {
      handle: (ch, fn) => {
        channels[ch] = fn;
      },
    };
    const { registerQaHandlers } = require(path.join(__dirname, "../../ipc/qa-handlers"));
    registerQaHandlers(ipcMain, {
      telemetry: { log: () => {}, event: () => {} },
      getChatroomRelay: () => null,
      getAgentRuntime: () => null,
      getChatroomRelayInitialized: () => false,
      aiEnabled: false,
      fs: require("fs"),
      path: require("path"),
      app: { getPath: () => "/tmp" },
      normalizeIncomingDataUri: (x) => x,
      DATA_DIR: "/tmp",
      HQ_CONFIG: {},
      loadConfig: () => ({}),
    });
    expect(typeof channels["nerve:get-status"]).toBe("function");
    const res = await channels["nerve:get-status"]();
    expect(res.success).toBe(true);
    expect(res.status).toBeTruthy();
  });
});
