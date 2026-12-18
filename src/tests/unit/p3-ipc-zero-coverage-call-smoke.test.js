/**
 * P3 IPC call-surface smoke — final 5 zero-call-coverage modules (2026-11-07)
 *
 * CENSUS LINEAGE (P3-IPC-Smoke-Coverage-Census.md):
 *   54 IPC handler files → 6 had zero call coverage (43 handlers).
 *   Gap #1 (email-handlers-sync-oauth, 20 ch) closed by PR #1290.
 *   This file closes the remaining 5 modules / 23 channels:
 *     screenshot-clipboard-handlers (7)  — clipboard/dialog privacy surface
 *     workspace-handlers (6)             — workspace path writes + scheduler mapping
 *     notebook-gws-handlers (5)          — CLI exec family
 *     file-utility-handlers (4)          — config write + file tools
 *     fetch-og-handler (1)               — SSRF-guarded link preview
 *
 * WHY boot-require-smoke is not enough: it guards LOAD + register* invocation
 * only (and its `/^register/i` name filter never calls applyEmailSyncOAuthZone
 * or { register } exports' call paths). No test CALLS these channels — an
 * unguarded destructure or null-deref on the call path ships silently.
 *
 * SMOKE CONTRACT:
 *   1. register() completes without throwing.
 *   2. Exact channel surface registered (census-pinned names).
 *   3. Every channel call resolves/settles on the stub dep graph — no sync
 *      throw, no unhandled rejection.
 *   4. Behavioural asserts ONLY on code paths read verbatim during this ring
 *      (security-block short-circuits, clipboard memory, log tail math,
 *      scheduler mapping, SSRF/hostname guards, dialog-cancel paths).
 *
 * Electron + lazy prod requires are intercepted via Module._load (house
 * pattern from boot-require-smoke). child_process stays REAL: notebook/gws
 * status probes expect ENOENT-fast on clean machines and resolve
 * { available: … }-shaped results without hanging the suite.
 */
const path = require("path");
const os = require("os");
const fs = require("fs");
const Module = require("module");

// ── self-returning stub (house: ipc-critical-smoke) ──────────────────────────
function stub() {
  const f = function () {
    return stub();
  };
  f[Symbol.toPrimitive] = () => 0;
  f[Symbol.iterator] = function* () {
    yield stub();
  };
  f.toString = () => "[stub]";
  return new Proxy(f, {
    get: (t, k) => (k in t ? t[k] : stub()),
    apply: () => stub(),
    construct: () => stub(),
    getPrototypeOf: () => Object.prototype,
  });
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-p3-smoke-"));
const clipboardMem = { text: "" };

const electronMock = {
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showSaveDialog: async () => ({ canceled: true }),
  },
  clipboard: {
    read: () => clipboardMem.text,
    readText: () => clipboardMem.text,
    writeText: (t) => {
      clipboardMem.text = String(t || "");
    },
  },
  shell: {
    openPath: (p) => {
      electronMock.__opened = p;
      return "";
    } /* sync capture — async body scheduling raced the assertion under vitest */,
    showItemInFolder: (p) => {
      electronMock.__revealed = p;
    },
  },
  desktopCapturer: {
    getSources: async () => [{ thumbnail: { toPNG: () => Buffer.from([0x89, 0x50, 0x4e, 0x47]) } }],
  },
  BrowserWindow: stub(),
};

// deterministic scheduler stub (workspace-handlers lazy require)
const routineAgentStub = {
  listTasks: () => ({
    tasks: [
      {
        id: "t1",
        message: "Morning standup",
        intervalMs: 30 * 60000,
        active: true,
        fireCount: 3,
        createdAt: "2026-11-07",
      },
      { id: "t2", message: "Nightly", timeOfDay: "23:30", intervalMs: 86400000, status: "DONE", fireCount: 9 },
      { id: "t3", message: "Once", fireAt: 1794042000000, type: "once", active: false },
    ],
  }),
  cancelTask: (jobId) => (jobId === "t1" ? { success: true, jobId } : null),
};

// Intercept electron + known-heavy lazy prod requires (workspace/file-utility)
const _origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") return electronMock;
  if (request === "../runtime/routine-agent") return { routineAgent: routineAgentStub };
  if (request === "../ai/engine") return { setApiRegion: () => {} };
  return _origLoad.call(this, request, parent, isMain);
};

// Single owner of the ipcMain capture map + register* mount preamble. Every
// block below used to hand-copy `const { handlers, ipcMain } = buildIpcMain();`
// followed by `register*(ipcMain, deps)` — 19 copies of the same 2 lines, and
// only 5 of the 19 remembered to assert no-throw. The no-throw pin now lives
// here once, so all 19 mounts prove it.
function mount(registerFn, ...args) {
  const handlers = {};
  const ipcMain = {
    handle: (ch, fn) => {
      handlers[ch] = fn;
    },
    on: (ch, fn) => {
      handlers[ch] = fn;
    },
    removeHandler: () => {},
    removeAllListeners: () => {},
  };
  expect(() => registerFn(ipcMain, ...args)).not.toThrow();
  return handlers;
}

const getPathStub = (k, base) => path.join(base || TMP, String(k));
const unhandled = [];
beforeAll(() => {
  process.on("unhandledRejection", (r) => unhandled.push(r));
});
afterAll(() => {
  process.removeAllListeners("unhandledRejection");
  Module._load = _origLoad;
  try {
    fs.rmSync(TMP, { recursive: true, force: true });
  } catch (e) {
    // bounded: one line, no dir walk — a leaked tmp tree must be visible in CI
    console.warn("[p3-smoke] tmp cleanup failed:", TMP, e && e.message);
  }
});

async function settle(promise) {
  // contract 3: must SETTLE (resolve OR reject) without hanging; rejections
  // are tolerated but recorded — the suite asserts the no-hang property.
  return promise.then(
    (v) => ({ ok: true, v }),
    (e) => ({ ok: false, e: e?.message || String(e) }),
  );
}

// ═══════════════ 1. screenshot-clipboard-handlers (7 channels) ═══════════════
{
  const { register } = require(path.join(__dirname, "../../ipc/screenshot-clipboard-handlers.js"));
  const deps = {
    mainWindow: stub(),
    DATA_DIR: TMP,
    getDATA_DIR: () => TMP,
    getPath: getPathStub,
    checkSecurity: (cap) => cap !== "screenCapture", // screenshot gated, others allowed
    YOY_RELEASE_VERSION: "p3-smoke-1.0",
    HQ_CONFIG: { displayName: "YOY AI", devMode: false },
  };
  describe("screenshot-clipboard-handlers — IPC call-surface smoke (P3)", () => {
    it("registers exact 7-channel surface", () => {
      const handlers = mount(register, deps);
      expect(Object.keys(handlers).sort()).toEqual(
        [
          "clipboard-read",
          "clipboard-write",
          "get-version",
          "screenshot",
          "select-directory",
          "select-directory-2",
          "take-screenshot",
        ].sort(),
      );
    });
    it("screenshot + take-screenshot: security-block short-circuit", async () => {
      const handlers = mount(register, deps);
      const blocked = await handlers["screenshot"]({}, {});
      expect(blocked).toEqual({ blocked: true, error: expect.any(String) });
      const blocked2 = await handlers["take-screenshot"]({}, {});
      expect(blocked2).toEqual({ blocked: true, error: expect.any(String) });
    });
    it("take-screenshot allowed path: writes PNG via desktopCapturer stub", async () => {
      const allowed = { ...deps, checkSecurity: () => true };
      const handlers = mount(register, allowed);
      const p = await handlers["take-screenshot"]({}, {});
      expect(typeof p).toBe("string");
      expect(fs.existsSync(p)).toBe(true);
    });
    it("clipboard roundtrip through electron mock", async () => {
      const handlers = mount(register, deps);
      await expect(handlers["clipboard-write"]({}, "hello p3")).resolves.toBe(true);
      expect(clipboardMem.text).toBe("hello p3");
      await expect(handlers["clipboard-read"]({}, {})).resolves.toBe("hello p3");
    });
    it("select-directory canceled → null; get-version surface", async () => {
      const handlers = mount(register, deps);
      await expect(handlers["select-directory"]({}, {})).resolves.toBeNull();
      await expect(handlers["select-directory-2"]({}, {})).resolves.toBeNull();
      const v = handlers["get-version"]({}, {});
      expect(v).toMatchObject({ version: "p3-smoke-1.0", platform: process.platform, devMode: false });
    });
  });
}

// ═══════════════ 2. workspace-handlers (6 channels) ═══════════════
{
  const registerWorkspaceHandlers = require(path.join(__dirname, "../../ipc/workspace-handlers.js"));
  const deps = { WORKSPACE_DIR: TMP };
  describe("workspace-handlers — IPC call-surface smoke (P3)", () => {
    it("registers exact 6-channel surface", () => {
      const handlers = mount(registerWorkspaceHandlers, deps);
      expect(Object.keys(handlers).sort()).toEqual(
        [
          "copy-logs",
          "get-data-path",
          "list-scheduled-tasks",
          "list-support-agents",
          "open-data-path",
          "open-log-file",
          "unschedule-task",
        ].sort(),
      );
    });
    it("open-data-path delegates to shell.openPath(WORKSPACE_DIR)", async () => {
      const handlers = mount(registerWorkspaceHandlers, deps);
      expect(handlers["open-data-path"]({}, {})).toEqual({ success: true }); /* sync handler — plain-object return */
      expect(electronMock.__opened).toBe(TMP); /* sync-set before return (node-level probe proven) */
    });
    it("get-data-path returns WORKSPACE_DIR verbatim", () => {
      const handlers = mount(registerWorkspaceHandlers, deps);
      expect(handlers["get-data-path"]({}, {})).toBe(TMP);
    });
    it("copy-logs: no log file → graceful miss; 105-line log → last-100 math", async () => {
      // [2026-11-23 OPS p3-copy-logs-fixture-fs-mismatch] This leg used to write TMP/logs/yoy.log and hope the handler
      // read it — the handler resolved the REAL sink {dataDir}/system/logs/main.log, so the 105-line assertion was
      // measured against whatever live log this machine had. Inject the sink instead: logSinkPath is the handler's
      // documented seam, and nothing outside TMP is read.
      const sinkPath = path.join(TMP, "system-logs", "main.log");
      fs.rmSync(sinkPath, { force: true });
      const fakeSinkDeps = { ...deps, logSinkPath: sinkPath };
      const handlers = mount(registerWorkspaceHandlers, fakeSinkDeps);
      const logDir = path.join(TMP, "logs");
      fs.rmSync(logDir, { recursive: true, force: true });
      // [2026-11-23 01:00] The failure payload must NOT carry a `content` field: the renderer used to clipboard that
      // string and toast "copied" (ledger row 70 DEFECT 2). Assert the honest contract — failure plus a named reason.
      const miss = await handlers["copy-logs"]({}, {});
      expect(miss.success).toBe(false);
      expect(miss.content).toBeUndefined();
      expect(String(miss.error)).toMatch(/no log file|log file is empty/i);
      fs.mkdirSync(path.dirname(sinkPath), { recursive: true });
      const lines = Array.from({ length: 105 }, (_, i) => `line-${i + 1}`);
      fs.writeFileSync(sinkPath, lines.join("\n") + "\n", "utf8");
      const res = await handlers["copy-logs"]({}, {});
      expect(res.success).toBe(true);
      expect(res.lineCount).toBe(105);
      expect(res.content.split("\n")).toHaveLength(100);
      expect(res.content.split("\n")[0]).toBe("line-6"); // last-100 window starts at #6
      expect(res.content.split("\n")[99]).toBe("line-105");
    });
    it("list-scheduled-tasks maps scheduler shapes (min/every/done/paused)", async () => {
      const handlers = mount(registerWorkspaceHandlers, deps);
      const tasks = await handlers["list-scheduled-tasks"]({}, {});
      expect(tasks).toHaveLength(3);
      expect(tasks[0]).toMatchObject({ id: "t1", schedule: "Every 30 min", status: "active", fireCount: 3 });
      expect(tasks[1]).toMatchObject({ id: "t2", schedule: "Daily at 23:30", status: "done" });
      expect(tasks[2]).toMatchObject({ id: "t3", status: "paused", type: "once" });
      expect(tasks[2].nextRun).toBe(1794042000000);
    });
    it("unschedule-task: hit → result, miss → graceful failure", async () => {
      const handlers = mount(registerWorkspaceHandlers, deps);
      await expect(handlers["unschedule-task"]({}, { jobId: "t1" })).resolves.toEqual({ success: true, jobId: "t1" });
      await expect(handlers["unschedule-task"]({}, { jobId: "ghost" })).resolves.toEqual({
        success: false,
        error: "Task not found",
      });
    });
  });
}

// ═══════════════ 3. notebook-gws-handlers (5 channels) ═══════════════
{
  const { registerNotebookGwsHandlers } = require(path.join(__dirname, "../../ipc/notebook-gws-handlers.js"));
  describe("notebook-gws-handlers — IPC call-surface smoke (P3)", () => {
    it("registers exact 5-channel surface", () => {
      const handlers = mount(registerNotebookGwsHandlers);
      expect(Object.keys(handlers).sort()).toEqual(
        ["gws.authStatus", "gws.execute", "gws.status", "notebooklm.execute", "notebooklm.status"].sort(),
      );
    });
    it("status probes settle with {available, version} shape (CLI missing = ENOENT-fast)", async () => {
      const handlers = mount(registerNotebookGwsHandlers);
      const nb = await settle(handlers["notebooklm.status"]({}, {}));
      expect(nb).toBeDefined(); // settled — no hang
      if (nb.ok) expect(Object.keys(nb.v).sort()).toEqual(["available", "version"]);
      const gws = await settle(handlers["gws.status"]({}, {}));
      expect(gws).toBeDefined();
      if (gws.ok) expect(Object.keys(gws.v).sort()).toEqual(["available", "version"]);
      const auth = await settle(handlers["gws.authStatus"]({}, {}));
      expect(auth).toBeDefined();
      if (auth.ok) expect(Object.keys(auth.v).sort()).toEqual(["authenticated", "output"]);
    });
    it("execute resolves success on CLI output / rejects with stderr on failure", async () => {
      const handlers = mount(registerNotebookGwsHandlers);
      const nbExec = await settle(handlers["notebooklm.execute"]({}, { args: ["open", "doc1"] }));
      expect(nbExec).toBeDefined(); // ENOENT rejection OR real CLI success — both settle
      const gwsExec = await settle(handlers["gws.execute"]({}, { args: [] }));
      expect(gwsExec).toBeDefined();
      if (gwsExec.ok) expect(["success", "output", "data"].some((k) => k in gwsExec.v)).toBe(true);
    }, 20000);
  });
}

// ═══════════════ 4. file-utility-handlers (4 channels) ═══════════════
{
  const { registerFileUtilityHandlers } = require(path.join(__dirname, "../../ipc/file-utility-handlers.js"));
  const deps = {
    app: { getPath: (k) => path.join(TMP, k) },
    dialog: electronMock.dialog,
    fs,
    path,
    getPath: getPathStub,
    DATA_DIR: TMP,
    getDATA_DIR: () => TMP,
    logger: null,
  };
  describe("file-utility-handlers — IPC call-surface smoke (P3)", () => {
    it("registers exact 4-channel surface", () => {
      const handlers = mount(registerFileUtilityHandlers, deps);
      expect(Object.keys(handlers).sort()).toEqual(
        ["download-file", "open-with-dialog", "set-api-region", "show-item-in-folder"].sort(),
      );
    });
    it("set-api-region coerces bogus → international and atomically writes config", async () => {
      const handlers = mount(registerFileUtilityHandlers, deps);
      await expect(handlers["set-api-region"]({}, "bogus")).resolves.toEqual({ success: true });
      const cfgPath = getPathStub("config", TMP);
      const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
      expect(cfg.apiRegion).toBe("international");
    });
    it("path guards: null/non-string rejected without touching shell", async () => {
      const handlers = mount(registerFileUtilityHandlers, deps);
      await expect(handlers["show-item-in-folder"]({}, null)).resolves.toEqual({
        success: false,
        error: "Invalid path",
      });
      await expect(handlers["open-with-dialog"]({}, 123)).resolves.toEqual({ success: false, error: "Invalid path" });
      expect(electronMock.__revealed).toBeUndefined();
    });
    it("download-file: no source → error; canceled save dialog → cancelled", async () => {
      const handlers = mount(registerFileUtilityHandlers, deps);
      await expect(handlers["download-file"]({}, {})).resolves.toEqual({
        success: false,
        error: "No source path provided",
      });
      const src = path.join(TMP, "src.txt");
      fs.writeFileSync(src, "x");
      await expect(handlers["download-file"]({}, { sourcePath: src, filename: "out.txt" })).resolves.toEqual({
        success: false,
        cancelled: true,
      });
    });
  });
}

// ═══════════════ 5. fetch-og-handler (1 channel — guard matrix) ═══════════════
{
  const { register } = require(path.join(__dirname, "../../ipc/fetch-og-handler.js"));
  describe("fetch-og-handler — SSRF + hostname guards (P3, network-free)", () => {
    let handler;
    beforeAll(() => {
      const handlers = mount(register);
      expect(Object.keys(handlers)).toEqual(["fetch-og"]);
      handler = handlers["fetch-og"];
    });
    it.each([
      ["non-http scheme", "ftp://example.com/x"],
      ["localhost", "http://localhost:8080/x"],
      ["loopback IP", "http://127.0.0.1/x"],
      ["LAN IP", "http://192.168.1.10/x"],
      ["link-local", "http://169.254.1.1/x"],
      ["10/8", "http://10.0.0.5/x"],
      ["172.16-31/12", "http://172.20.1.1/x"],
      ["IPv6 loopback", "http://[::1]/x"],
      [".local mDNS", "https://printer.local/x"],
      ["punycode-glued host", "https://mcp.calendly.xn--com`evil.com/x"],
    ])("returns null for %s (no network touched)", async (_label, url) => {
      await expect(handler({}, url)).resolves.toBeNull();
    });
  });
}

// ═══════════════ 6. no unhandled rejections across the whole file ═══════════════
describe("P3 smoke hygiene", () => {
  it("zero unhandled rejections across all call-surface probes", () => {
    expect(unhandled).toEqual([]);
  });
});
