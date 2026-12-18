// c774b-import-openclaw-count.test.js — [2026-11-08] C774b (Eric)
//
// WHY THIS EXISTS:
//   C774 (c5a62f1bb) wrapped the OpenClaw import loop in withRmwLockSync, which
//   made `index` callback-scoped — but the return line still referenced it:
//     return { success: true, imported: index.facts.length + ... }
//   Runtime consequence: after the save ALREADY hit disk, the return line threw
//   ReferenceError ("index is not defined"), the catch swallowed it, and the
//   handler reported { success:false, error:"index is not defined" } — a
//   successful import reported as failure. This was also the ONLY thing failing
//   the CI sync-check ESLint gate (no-undef ×2) on main runs
//   42477757760 / 42478038389 / 42478256843 (2026-11-08).
//
// WHAT THIS GUARDS (behaviour, pinned from OUTSIDE — no byte pins):
//   1. import-openclaw-memory returns { success:true } on a picked file
//   2. `imported` count is a real number matching topics + deduped facts
//   3. memory_index.json actually persisted (save happened before the return)
//   4. canceled dialog → { success:false, error:"No file selected" } (no throw)
//
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

const SRC = path.resolve(__dirname, "../../..");

// ── Mock electron: only dialog.showOpenDialog is needed by this handler ──
const { electronMock, state } = vi.hoisted(() => {
  const state = {
    dialogResult: { canceled: false, filePaths: ["/tmp/openclaw-import.txt"] },
  };
  const electronMock = {
    dialog: { showOpenDialog: async () => state.dialogResult },
  };
  return { electronMock, state };
});

// Intercept electron for ALL CJS requires in this worker (the handler does a
// dynamic require("electron") INSIDE the ipc callback — see
// screenshot-clipboard-ipc-smoke for the house pattern).
const __origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") return electronMock;
  return __origLoad.call(this, request, parent, isMain);
};

function buildIpcMain() {
  const handlers = {};
  const ipcMain = { handle: (ch, fn) => { handlers[ch] = fn; } };
  return { handlers, ipcMain };
}

describe("C774b import-openclaw-memory — count scope fix (ReferenceError regression)", () => {
  let dir, handlers, importFile;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "c774b-"));
    importFile = path.join(dir, "openclaw.txt");
    fs.writeFileSync(importFile, [
      "## Projects",
      "Eric is working on the YOY AME heartbeat improvements today",
      "## Projects", // duplicate topic — must not double count
      "Eric is working on the YOY AME heartbeat improvements today", // dup fact
      "short", // < 10 chars — ignored
    ].join("\n"));
    state.dialogResult = { canceled: false, filePaths: [importFile] };

    const { ipcMain, handlers: h } = buildIpcMain();
    handlers = h;
    const paths = {
      longTermKnowledge: path.join(dir, "longTermKnowledge"),
      skillsJson: path.join(dir, "skills", "skills.json"),
      memoryContext: path.join(dir, "memoryContext"),
    };
    const deps = {
      DATA_DIR: dir,
      getDATA_DIR: () => dir,
      getPath: (name, d) => paths[name] || path.join(d || dir, name),
    };
    const mod = require(path.join(SRC, "src/ipc/memory-import-handlers.js"));
    mod.register(ipcMain, { mainWindow: null, ...deps, memorySystem: null });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("reports success:true with a numeric imported count (was ReferenceError → success:false)", async () => {
    const res = await handlers["import-openclaw-memory"]({});
    // Pre-fix behaviour: { success:false, error:"index is not defined" }
    expect(res.success).toBe(true);
    expect(res.error).toBeUndefined();
    expect(typeof res.imported).toBe("number");
    expect(res.imported).toBeGreaterThan(0);
    // 1 topic ("projects") + 1 deduped fact
    expect(res.imported).toBe(2);
    expect(res.file).toBe(importFile);
  });

  it("actually persisted the index BEFORE returning (save-before-return ordering)", async () => {
    await handlers["import-openclaw-memory"]({});
    const idxPath = path.join(dir, "memoryContext", "memory_index.json");
    expect(fs.existsSync(idxPath)).toBe(true);
    const idx = JSON.parse(fs.readFileSync(idxPath, "utf8"));
    expect(idx.facts).toHaveLength(1);
    expect(Object.keys(idx.topics)).toEqual(["projects"]);
  });

  it("canceled dialog → honest { success:false } without touching disk", async () => {
    state.dialogResult = { canceled: true, filePaths: [] };
    const res = await handlers["import-openclaw-memory"]({});
    expect(res.success).toBe(false);
    expect(res.error).toBe("No file selected");
    expect(fs.existsSync(path.join(dir, "memoryContext", "memory_index.json"))).toBe(false);
  });
});
