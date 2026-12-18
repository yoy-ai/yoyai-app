// notebook-gws-handlers-ipc-smoke.test.js — [2026-11-07] P3 smoke gap #4 (Hugo)
//
// WHY THIS EXISTS:
//   P3 IPC smoke census (18:45): src/ipc/notebook-gws-handlers.js = 5 handlers,
//   ZERO coverage. NotebookLM + Google Workspace CLI integration — status/execute/
//   authStatus all shell out via child_process.exec. A regression here (command
//   injection, broken version probe, wrong auth verdict) is silent. This smoke
//   pins the OUTSIDE contract: channel wiring + return shapes + the arg-quote
//   sanitisation + JSON-parse fallback.
//
// WHAT THIS GUARDS:
//   1. Register wiring: exactly the 5 known channels
//   2. status: exec failure → {available:false, version:null}
//   3. status: exec success → {available:true, version:trimmed}
//   4. execute: args are quote-sanitised (embedded " stripped)
//   5. execute: exec error → rejects with stderr
//   6. gws.execute: JSON output parsed to data, non-JSON falls back to output
//   7. gws.authStatus: "not authenticated" in stdout → authenticated:false

const Module = require("module");

const { childProcessMock, state } = vi.hoisted(() => {
  const state = { results: new Map(), lastCmd: null };
  const childProcessMock = {
    exec: (cmd, opts, cb) => {
      state.lastCmd = cmd;
      // match by first token prefix (notebooklm / gws)
      const key = cmd.startsWith("notebooklm") ? "notebooklm" : "gws";
      const r = state.results.get(key) || { err: null, out: "", stderr: "" };
      cb(r.err, r.out, r.stderr);
    },
  };
  return { childProcessMock, state };
});

const __origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "child_process") return childProcessMock;
  return __origLoad.call(this, request, parent, isMain);
};

const { registerNotebookGwsHandlers } = require("../../ipc/notebook-gws-handlers.js");

const handlers = new Map();
const ipcMainStub = { handle: (ch, fn) => handlers.set(ch, fn) };

describe("notebook-gws-handlers — P3 smoke (gap #4)", () => {
  beforeAll(() => { registerNotebookGwsHandlers(ipcMainStub); });

  // 1 ── wiring
  it("wires exactly the 5 known channels", () => {
    const expected = ["notebooklm.status", "notebooklm.execute",
      "gws.status", "gws.execute", "gws.authStatus"].sort();
    expect([...handlers.keys()].sort()).toEqual(expected);
  });

  // 2 ── notebooklm.status available
  it("notebooklm.status: success → available true + trimmed version", async () => {
    state.results.set("notebooklm", { err: null, out: "notebooklm 1.2.3\n", stderr: "" });
    const r = await handlers.get("notebooklm.status")();
    expect(r.available).toBe(true);
    expect(r.version).toBe("notebooklm 1.2.3");
  });

  // 3 ── notebooklm.status unavailable
  it("notebooklm.status: exec error → available false", async () => {
    state.results.set("notebooklm", { err: new Error("not found"), out: "", stderr: "no notebooklm" });
    const r = await handlers.get("notebooklm.status")();
    expect(r.available).toBe(false);
    expect(r.version).toBeNull();
  });

  // 4 ── notebooklm.execute arg sanitisation + happy path
  it("notebooklm.execute: quotes sanitised from args, returns output", async () => {
    state.results.set("notebooklm", { err: null, out: "ran ok", stderr: "" });
    const r = await handlers.get("notebooklm.execute")(null, { args: ["do\"thing", "x"] });
    expect(state.lastCmd).toBe('notebooklm "dothing" "x"');
    expect(r).toEqual({ success: true, output: "ran ok" });
  });

  // 5 ── notebooklm.execute error → reject
  it("notebooklm.execute: exec error → rejects with stderr", async () => {
    state.results.set("notebooklm", { err: new Error("fail"), out: "", stderr: "stderr boom" });
    await expect(handlers.get("notebooklm.execute")(null, { args: [] }))
      .rejects.toThrow("stderr boom");
  });

  // 6 ── gws.status
  it("gws.status: maps available + version", async () => {
    state.results.set("gws", { err: null, out: "gws 3.0.0", stderr: "" });
    const r = await handlers.get("gws.status")();
    expect(r).toEqual({ available: true, version: "gws 3.0.0" });
  });

  // 7 ── gws.execute JSON parse
  it("gws.execute: JSON output parsed to data", async () => {
    state.results.set("gws", { err: null, out: '{"a":1}', stderr: "" });
    const r = await handlers.get("gws.execute")(null, { args: [] });
    expect(r.success).toBe(true);
    expect(r.data).toEqual({ a: 1 });
  });

  // 8 ── gws.execute non-JSON fallback
  it("gws.execute: non-JSON output falls back to output", async () => {
    state.results.set("gws", { err: null, out: "plain text", stderr: "" });
    const r = await handlers.get("gws.execute")(null, { args: [] });
    expect(r.success).toBe(true);
    expect(r.output).toBe("plain text");
    expect(r.data).toBeUndefined();
  });

  // 9 ── gws.authStatus
  it("gws.authStatus: authenticated when no 'not authenticated' marker", async () => {
    state.results.set("gws", { err: null, out: "Logged in as user@x", stderr: "" });
    const r = await handlers.get("gws.authStatus")();
    expect(r.authenticated).toBe(true);
  });

  it("gws.authStatus: unauthenticated on 'not authenticated'", async () => {
    state.results.set("gws", { err: null, out: "not authenticated", stderr: "" });
    const r = await handlers.get("gws.authStatus")();
    expect(r.authenticated).toBe(false);
  });
});
