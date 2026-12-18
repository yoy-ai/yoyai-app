/**
 * P3 IPC smoke — kb-handlers (C785 ring 9)
 *
 * OUTSIDE CONTRACT ONLY. No local replica of the module: this file require()s
 * the REAL src/ipc/kb-handlers.js and drives the REAL
 * registerKbHandlers(ipcMain, deps) against a fresh in-memory ipcMain.
 *
 * Why this module (fresh C785 census 2026-11-09 16:44, real disk bytes, no
 * cached numbers and no repo memory):
 *   src/ipc/kb-handlers.js — 6,142B / 17 ipcMain.handle / 0 ipcMain.on
 *   Layer 1 (a *ipc-smoke* file naming it) ............ ABSENT
 *   Layer 2 (a test that really calls the registrar) ... ABSENT. r142-boot-smoke
 *        only lists the path as a "does the file parse" boot sample; it never
 *        registers. The only real caller is Layer 3.
 *   Layer 3 (ipc-critical-smoke minHandlers) .......... 17 — a ">= 17" count-only
 *        contract. assertModuleSmoke wraps every handler invocation in
 *        expect().not.toThrow(), so it stays green if every channel is renamed,
 *        if the order is scrambled, or if every handler throws.
 *   => all 17 channel names AND their order were unguarded. That is the gap.
 *
 * Fresh census ranking that chose it: among modules with zero layer-1 and zero
 * layer-2 coverage, kb-handlers carries the MOST channels (17) at the SMALLEST
 * byte cost (6,142B = the whole surface is contractible, zero filler). Next
 * best were ai-engine-handlers (16ch, but r126 pins its require order and w310
 * source-guards the file) and window-startup-handlers (10ch).
 * Excluded as already-covered: sc (C784), integration-mcp (C783), qa/backup
 * (C781/C782), email/plugin/memory-import/channel (dedicated smoke files).
 *
 * No real disk, no network, no spawn, no timers, no electron. Every behaviour
 * assertion rides an injected dep or a guard that returns BEFORE any I/O.
 */
"use strict";

const path = require("path");

const MODULE_PATH = path.join(__dirname, "..", "..", "ipc", "kb-handlers.js");

/** Exact channel names in exact source order (read off production, never guessed). */
const EXPECTED_CHANNELS = [
  // ── status + scan lifecycle ──
  "kb-get-status",
  "kb-scan-now",
  "kb-cancel-scan",
  "kb-pause-scan",
  "kb-resume-scan",
  // ── folder management ──
  "kb-open-folder",
  "kb-add-path",
  "kb-remove-path",
  "kb-browse-folder",
  // ── works + compare ──
  "kb-copy-to-works",
  "kb-compare-files",
  "kb-open-works",
  // ── thumbnails + source detail ──
  "kb-read-thumbnail",
  "kb-get-source-detail",
  "kb-scan-source",
  // ── cloud awareness + open ──
  "kb-check-cloud",
  "kb-open-source-folder",
];

const NOT_READY = { error: "FileAgent not ready" };

/** The exact zero-state object kb-get-status returns when the agent is cold. */
const COLD_STATUS = {
  ready: false,
  totalFiles: 0,
  totalSizeMb: "0.0",
  types: "",
  knowledgeDir: "",
  extraPaths: [],
  lastScan: null,
  scanning: false,
};

/** Fresh, throwaway ipcMain that records handle()/on() in call order. */
// [L115 65992d-triplet fold] hand-copied ipcMain double -> ipc-fixture owner
// (../helpers/ipc-fixture.js makeIpcDouble). Local alias keeps call sites.
const { makeIpcDouble: makeIpc } = require("../helpers/ipc-fixture.js");

/**
 * Inert stub: absorbs any read / call / construct without touching disk,
 * network or timers. `then` is undefined so it never looks thenable to await.
 */
function inertStub() {
  const target = function () {};
  return new Proxy(target, {
    get: (_t, prop) => {
      if (prop === "then") return undefined;
      if (prop === Symbol.toPrimitive) return () => "";
      if (prop === "toString") return () => "";
      return inertStub();
    },
    apply: () => inertStub(),
    construct: () => inertStub(),
  });
}

/**
 * Injected deps shaped exactly like the production destructure:
 *   const { fileAgent, BrowserWindow, dialog, fs, shell } = deps;
 * Counters live in `calls` so a guard that refuses early can be PROVEN to
 * refuse before the delegate layer is reached.
 */
function baseDeps(overrides) {
  const calls = {
    getKbStatus: 0,
    scan: 0,
    cancelScan: 0,
    addExtraPath: [],
    removeExtraPath: [],
    getExtraPaths: 0,
    copyToWorks: [],
    compareFiles: [],
    openPath: [],
    showOpenDialog: 0,
    existsSync: [],
    readFileSync: [],
  };

  const agent = {
    _ready: false,
    _knowledgeDir: "/vault/kb",
    _worksDir: "/vault/kb/projects",
    _thumbDir: "/vault/kb/thumbs",
    _kb: { _index: {} },
    getKbStatus() {
      calls.getKbStatus += 1;
      return { ready: true, totalFiles: 3, totalSizeMb: "1.2", types: "pdf" };
    },
    scan() {
      calls.scan += 1;
      return Promise.resolve({ scanned: 1 });
    },
    cancelScan() {
      calls.cancelScan += 1;
      return { ok: true, cancelled: true };
    },
    pauseScan() {
      return { ok: true, paused: true };
    },
    resumeScan() {
      return { ok: true, paused: false };
    },
    addExtraPath(p) {
      calls.addExtraPath.push(p);
    },
    removeExtraPath(p) {
      calls.removeExtraPath.push(p);
    },
    getExtraPaths() {
      calls.getExtraPaths += 1;
      return ["/vault/extra"];
    },
    copyToWorks(paths, folderName) {
      calls.copyToWorks.push([paths, folderName]);
      return Promise.resolve({ ok: true, copied: 2 });
    },
    compareFiles(question, fileRefs) {
      calls.compareFiles.push([question, fileRefs]);
      return Promise.resolve({ answer: "diff" });
    },
  };

  const fsDep = {
    existsSync(p) {
      calls.existsSync.push(p);
      return true;
    },
    readFileSync(p) {
      calls.readFileSync.push(p);
      return Buffer.from("JPEGDATA");
    },
  };

  const deps = {
    get fileAgent() {
      return () => agent;
    },
    BrowserWindow: {
      getAllWindows() {
        return [{ webContents: { send() {} } }];
      },
    },
    dialog: {
      showOpenDialog() {
        calls.showOpenDialog += 1;
        return Promise.resolve({ canceled: true, filePaths: [] });
      },
    },
    fs: fsDep,
    shell: {
      openPath(p) {
        calls.openPath.push(p);
        return Promise.resolve("");
      },
    },
    __agent: agent,
    __calls: calls,
  };

  return Object.assign(deps, overrides || {});
}

/** Register the REAL module into a fresh ipcMain and return the recording. */
function registerFresh(deps) {
  const harness = makeIpc();
  const mod = require(MODULE_PATH);
  mod.registerKbHandlers(harness.ipcMain, deps || baseDeps());
  return harness;
}

describe("kb-handlers — IPC registration contract (17 channels)", () => {
  it("registers exactly 17 handle() channels in exact source order", () => {
    const { handled, listened } = registerFresh();

    expect(handled).toEqual(EXPECTED_CHANNELS);
    expect(handled).toHaveLength(17);
    // zero ipcMain.on(): this module is request/response only
    expect(listened).toEqual([]);
  });

  it("exposes no extra and no duplicate channels (Set equality)", () => {
    const { handled } = registerFresh();
    const unique = new Set(handled);

    expect(unique.size).toBe(handled.length);
    expect([...unique].sort()).toEqual([...EXPECTED_CHANNELS].sort());
  });

  it("registers a callable function for every channel", () => {
    const { handlers } = registerFresh();

    for (const channel of EXPECTED_CHANNELS) {
      expect(typeof handlers[channel]).toBe("function");
    }
  });

  it("is deterministic across two fresh ipcMain instances (no accumulated state)", () => {
    const first = registerFresh();
    const second = registerFresh();

    expect(second.handled).toEqual(first.handled);
    expect(second.handled).toEqual(EXPECTED_CHANNELS);
    expect(second.listened).toEqual([]);
  });

  it("registers without throwing on a fully inert dependency graph", () => {
    const harness = makeIpc();
    const mod = require(MODULE_PATH);
    const inert = {
      fileAgent: inertStub(),
      BrowserWindow: inertStub(),
      dialog: inertStub(),
      fs: inertStub(),
      shell: inertStub(),
    };

    expect(() => mod.registerKbHandlers(harness.ipcMain, inert)).not.toThrow();
    expect(harness.handled).toEqual(EXPECTED_CHANNELS);
  });
});

describe("kb-handlers — behaviour + error contracts", () => {
  it("kb-get-status: cold agent returns the exact zero-state WITHOUT calling the delegate", () => {
    const deps = baseDeps();
    const { handlers } = registerFresh(deps);

    const result = handlers["kb-get-status"]();

    expect(result).toEqual(COLD_STATUS);
    // guard fires BEFORE the delegate layer
    expect(deps.__calls.getKbStatus).toBe(0);
  });

  it("kb-get-status: warm agent delegates straight to getKbStatus()", () => {
    const deps = baseDeps();
    deps.__agent._ready = true;
    const { handlers } = registerFresh(deps);

    expect(handlers["kb-get-status"]()).toEqual({
      ready: true,
      totalFiles: 3,
      totalSizeMb: "1.2",
      types: "pdf",
    });
    expect(deps.__calls.getKbStatus).toBe(1);
  });

  it("kb-read-thumbnail: rejects a path outside _thumbDir BEFORE any fs read", () => {
    const deps = baseDeps();
    deps.__agent._ready = true;
    const { handlers } = registerFresh(deps);

    // resolves to /etc/passwd — outside the /vault/kb/thumbs sandbox
    const result = handlers["kb-read-thumbnail"]({}, "/vault/kb/thumbs/../../etc/passwd");

    expect(result).toBeNull();
    // the guard returns before I/O: the file is never opened
    expect(deps.__calls.readFileSync).toEqual([]);
    expect(deps.__calls.existsSync).toEqual(["/vault/kb/thumbs/../../etc/passwd"]);
  });

  it("kb-read-thumbnail: serves an in-sandbox file as a jpeg data URI", () => {
    const deps = baseDeps();
    deps.__agent._ready = true;
    const { handlers } = registerFresh(deps);

    const result = handlers["kb-read-thumbnail"]({}, "/vault/kb/thumbs/ok.jpg");

    expect(result).toBe(`data:image/jpeg;base64,${Buffer.from("JPEGDATA").toString("base64")}`);
    expect(deps.__calls.readFileSync).toEqual(["/vault/kb/thumbs/ok.jpg"]);
  });

  it("kb-read-thumbnail: missing path short-circuits to null without touching fs", () => {
    const deps = baseDeps();
    const { handlers } = registerFresh(deps);

    expect(handlers["kb-read-thumbnail"]({}, "")).toBeNull();
    expect(handlers["kb-read-thumbnail"]({})).toBeNull();
    expect(deps.__calls.existsSync).toEqual([]);
    expect(deps.__calls.readFileSync).toEqual([]);
  });

  it("kb-scan-now: refuses on a cold agent with a typed error, not a crash", async () => {
    const deps = baseDeps();
    const { handlers } = registerFresh(deps);

    await expect(handlers["kb-scan-now"]({}, {})).resolves.toEqual(NOT_READY);
    expect(deps.__calls.scan).toBe(0);
  });

  it("kb-copy-to-works: converts a delegate throw into {error} without leaking a stack", async () => {
    const deps = baseDeps();
    deps.__agent._ready = true;
    deps.__agent.copyToWorks = () => Promise.reject(new Error("EACCES: permission denied"));
    const { handlers } = registerFresh(deps);

    const result = await handlers["kb-copy-to-works"]({}, { paths: ["/a"], folderName: "f" });

    expect(result).toEqual({ error: "EACCES: permission denied" });
    expect(Object.keys(result)).toEqual(["error"]);
  });

  it("kb-open-source-folder: opens the requested path via injected shell and acks", () => {
    const deps = baseDeps();
    const { handlers } = registerFresh(deps);

    const result = handlers["kb-open-source-folder"]({}, "/vault/extra");

    expect(result).toEqual({ ok: true });
    expect(deps.__calls.openPath).toEqual(["/vault/extra"]);
  });

  it("kb-check-cloud: reports a boolean isCloud and never throws on a bad path", () => {
    const { handlers } = registerFresh();

    const result = handlers["kb-check-cloud"]({}, "/vault/extra");

    expect(result).toHaveProperty("isCloud");
    expect(typeof result.isCloud).toBe("boolean");
  });

  it("kb-get-source-detail: cold agent returns an empty, non-throwing payload", () => {
    const deps = baseDeps();
    const { handlers } = registerFresh(deps);

    expect(handlers["kb-get-source-detail"]({}, "/vault/kb")).toEqual({
      files: [],
      sourcePath: "/vault/kb",
    });
  });
});
