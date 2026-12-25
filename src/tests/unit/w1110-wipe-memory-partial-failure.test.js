// [guard-drift re-anchor 2026-12-21] Advanced-tab inline depth controls + drop percentages + remove Ultra tier (PR #5331) — src/renderer/index.html, src/renderer/js/advanced-tab.js, src/renderer/i18n/packs/en.js, src/runtime/sdk/providers.js. This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.
// W1110 — wipe-memory confidentiality chain: no more false "Memory wiped".
//
// Before: the wipe-memory IPC handler swallowed per-file unlink failures
// (catch (_) {}) and the renderer showed "Memory wiped" unconditionally.
// Files could survive on disk while the UI promised deletion — a privacy
// incident, not a logging nit. Now the handler collects failures into
// { success:false, incomplete, failures[] }, honours resetMemory()'s
// {ok,error}, and the renderer toasts the truth.
const fs = require("fs");
const path = require("path");

const HANDLER_SRC = fs.readFileSync(path.join(__dirname, "../../ipc/memory-session-handlers.js"), "utf8");
const RENDERER_SRC = fs.readFileSync(path.join(__dirname, "../../renderer/js/advanced-tab.js"), "utf8");

// Single owner for the "fs error carrying a code" ritual: 5 throw sites had
// hand-spelled `const e = new Error(m); e.code = c; throw e`.
function err(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

// Single owner for "make unlinkSync fail for this one file name": 3 sites
// hand-wrote `if (p.endsWith(name)) { const e = ...; throw e; }`.
// Only the code is load-bearing (assertions read failures[].error); the message
// is inert, so it derives from the filename instead of being re-typed.
function unlinkFailsOn(name, code) {
  return (p) => {
    if (p.endsWith(name)) throw err(code, name);
  };
}

// 3 sites repeated this exact assertion pair verbatim.
function expectIncomplete(res) {
  expect(res.success).toBe(false);
  expect(res.incomplete).toBe(true);
}

// Minimal-but-real harness: drive the real handler through ipcMain.invoke.
function buildHarness(opts = {}) {
  const invocations = [];
  const warns = [];
  const deleted = [];
  const unlinkBehaviour = opts.unlinkBehaviour || (() => {}); // default: succeed

  const MEM = "/data/memories";
  const MEM_LEGACY = "/data/memory";
  // One table keyed by dirPath: was two parallel maps joined by an invented
  // "mem"/"memLegacy" set via keyFor() — 3 edits per new dir, and that bridge
  // had already drifted (=== vs startsWith). `+ "/"`: "/data/memory" prefixes
  // "/data/memories".
  const dirs = {
    [MEM]: { "lesson-a.json": "{}", "lesson-b.json": "{}", "corpus.md": "# x" },
    [MEM_LEGACY]: { "old.json": "{}" },
  };
  const dirFor = (p) => Object.keys(dirs).find((d) => p === d || p.startsWith(d + "/"));

  const fsStub = {
    existsSync: (p) => p in dirs,
    readdirSync: (p) => {
      if (opts.readdirThrowsOn === p) throw err("EACCES", "permission denied");
      return Object.keys(dirs[dirFor(p)]);
    },
    unlinkSync: (p) => {
      const name = p.split("/").pop();
      const dir = dirFor(p);
      if (!(name in dirs[dir])) throw err("ENOENT", "no such file");
      unlinkBehaviour(p);
      if (!deleted.includes(p)) deleted.push(p);
      delete dirs[dir][name];
    },
  };

  const pathStub = { join: (...parts) => parts.join("/") };
  const deps = {
    loadMemory: () => [],
    searchMemory: () => [],
    memorySystem: {
      resetMemory: opts.resetMemory || (async () => ({ ok: true })),
    },
    getSessionManager: () => null,
    getPath: (kind) => (kind === "memories" ? MEM : MEM_LEGACY),
    dataDir: "/data",
    DATA_DIR: "/data",
    getChatroomRelay: () => null,
    app: {},
    fs: fsStub,
    path: pathStub,
    log: { warn: (...a) => warns.push(a.join(" ")), info() {}, error() {} },
    dialog: {},
    mainWindow: null,
  };

  const ipcMain = { handle: (channel, fn) => invocations.push([channel, fn]) };
  const moduleFactory = new Function(
    "require",
    "module",
    "exports",
    "ipcMain",
    "deps",
    HANDLER_SRC + "\n;module.exports = { registerMemorySessionHandlers };",
  );
  const mod = { exports: {} };
  moduleFactory(
    (name) => {
      if (name.includes("atomic-write")) return { writeFileAtomicSync: () => {} };
      // #1763 (9454c5e13) routed this module's raw console calls through
      // runtime/logger at module scope. That dependency is inert for the
      // wipe-memory contract under test, so stub it; any OTHER undeclared
      // require still throws — the strict-harness guard is not relaxed.
      if (name.includes("runtime/logger")) {
        return { debug() {}, info() {}, warn() {}, error() {} };
      }
      throw new Error("unexpected require: " + name);
    },
    mod,
    mod.exports,
    ipcMain,
    deps,
  );
  mod.exports.registerMemorySessionHandlers(ipcMain, deps);

  const wipe = invocations.find(([c]) => c === "wipe-memory")[1];
  return {
    wipe,
    deleted,
    warns,
    filesLeft: () => Object.values(dirs).flatMap((files) => Object.keys(files)),
  };
}

describe("W1110 — wipe-memory partial-failure honesty", () => {
  it("B1: happy path — all files deleted, {success:true}, no warn", async () => {
    const h = buildHarness();
    const res = await h.wipe();
    expect(res).toEqual({ success: true });
    expect(h.filesLeft()).toEqual([]);
    expect(h.deleted.length).toBe(4);
    expect(h.warns.length).toBe(0);
  });

  it("B2: unlink EPERM on one file — success:false, incomplete, failure named, file survives", async () => {
    const h = buildHarness({ unlinkBehaviour: unlinkFailsOn("lesson-b.json", "EBUSY") });
    const res = await h.wipe();
    expectIncomplete(res);
    expect(res.failures).toHaveLength(1);
    expect(res.failures[0].path).toContain("lesson-b.json");
    expect(res.failures[0].error).toBe("EBUSY");
    expect(h.filesLeft()).toContain("lesson-b.json"); // the truth: it survived
    expect(h.warns.join(" ")).toContain("NOT deleted");
  });

  it("B3: readdir EACCES — dir failure collected, wipe does NOT lie", async () => {
    const h = buildHarness({ readdirThrowsOn: "/data/memories" });
    const res = await h.wipe();
    expectIncomplete(res);
    expect(res.failures[0].path).toBe("/data/memories");
    expect(res.failures[0].error).toBe("EACCES");
  });

  it("B4: ENOENT mid-wipe is NOT a failure (already gone = success)", async () => {
    const h = buildHarness({ unlinkBehaviour: unlinkFailsOn("old.json", "ENOENT") });
    const res = await h.wipe();
    expect(res.success).toBe(true);
    expect(res.incomplete).toBeUndefined();
  });

  it("B5: resetMemory {ok:false} is honoured as a failure", async () => {
    const h = buildHarness({ resetMemory: async () => ({ ok: false, error: "cache stuck" }) });
    const res = await h.wipe();
    expect(res.success).toBe(false);
    expect(res.failures.some((f) => f.path === "resetMemory" && f.error === "cache stuck")).toBe(true);
  });

  it("B6: renderer no longer toasts success unconditionally — branches on result", () => {
    expect(RENDERER_SRC).toContain("res.success === false");
    expect(RENDERER_SRC).toContain("Memory wipe incomplete");
    // old unconditional toast must be gone from the wipe function
    expect(RENDERER_SRC).not.toMatch(/wipeMemory\?\.\(\);?\s*\n\s*showToast\("Memory wiped"/);
  });

  it("B7: handler never returns bare success when failures exist (structural)", () => {
    // the old swallow pattern must be gone from the wipe-memory region
    const start = HANDLER_SRC.indexOf('ipcMain.handle("wipe-memory"');
    const end = HANDLER_SRC.indexOf("ipcMain.handle", start + 10);
    const region = HANDLER_SRC.slice(start, end === -1 ? undefined : end);
    expect(region).not.toMatch(/catch \(_\) \{\}/);
    expect(region).toContain("failures.push");
    expect(region).toContain("incomplete: true");
  });

  it("B8: legacy silent handler contract is dead — success only when nothing failed", async () => {
    // combined scenario: 3 succeed, 1 EBUSY + resetMemory fails => 2 failures
    const h = buildHarness({
      unlinkBehaviour: unlinkFailsOn("corpus.md", "EPERM"),
      resetMemory: async () => ({ ok: false, error: "summarizer cache busy" }),
    });
    const res = await h.wipe();
    expect(res.success).toBe(false);
    expect(res.failures).toHaveLength(2);
    expect(res.error).toBe("partial wipe failure");
  });
});
