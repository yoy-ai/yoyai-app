/**
 * memory-skill-handlers-ipc-smoke.test.js — [2026-11-10] P3 IPC smoke (AME C806 ring27)
 *
 * WHY THIS EXISTS
 * Census (disk, 2026-11-10): src/ipc/memory-skill-handlers.js = 5,532B, 6 channels,
 * `register(ipcMain, deps)` resolver (no ipcMain.on). Prior coverage was PARTIAL:
 *   • c773-memory-atomic-writes → pins memory-save (append), save-skill (upsert), delete-skill
 *   • c774-rmw-mutex           → cross-process lock for memory-save / save-skill
 *   • ipc-critical-smoke       → COUNT-ONLY (assertModuleSmoke(..., 6))
 * The remaining 3 channels had ZERO behavioural coverage. This file closes them:
 *   memory-load  → missing file, corrupt JSON, missing DATA_DIR, stem guards, 64-char clamp
 *   list-skills  → missing file, corrupt JSON (SWALLOWED — asymmetric vs memory-load),
 *                  non-array passthrough, missing DATA_DIR (still success:true)
 *   execute-skill→ raw executor passthrough (NOT enveloped), args||{} default,
 *                  no executor, non-function execTool, sync throw + rejection both swallowed
 *
 * HARNESS NOTES (inherited traps)
 *   • `call()` wrapper: every handler is async, but a sync throw inside a future refactor
 *     must become a rejection, never "must provide a Promise".
 *   • Paths are derived from the SAME runtime/paths resolver the handler uses
 *     (getPath("longTermKnowledge"|"skillsJson", dir)) — no hand-copied path formula,
 *     and deps.getPath is ignored by this module (it requires runtime/paths directly).
 *   • Sandbox: deps.getDATA_DIR() → mkdtemp under os.tmpdir(); teardown double-guards
 *     that it only ever deletes a `c806-mskill-` dir inside the OS tmp dir.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const SRC = path.resolve(__dirname, "../../..");
const MOD_PATH = path.join(SRC, "src/ipc/memory-skill-handlers.js");
const { getPath, getDataDir } = require(path.join(SRC, "src/runtime/paths.js"));

/** Always returns a Promise — converts a synchronous throw into a rejection. */
function call(fn, ...args) {
  return new Promise((resolve, reject) => {
    try {
      Promise.resolve(fn(...args)).then(resolve, reject);
    } catch (e) {
      reject(e);
    }
  });
}

function buildIpcMain() {
  const handlers = {};
  const ipcMain = {
    handle: (ch, fn) => {
      handlers[ch] = fn;
    },
    removeHandler: (ch) => {
      delete handlers[ch];
    },
    on: () => {},
    removeAllListeners: () => {},
  };
  return { handlers, ipcMain };
}

/** Register the real module against a sandbox data dir and return the channel map. */
function registerWith(deps) {
  const mod = require(MOD_PATH);
  const { handlers, ipcMain } = buildIpcMain();
  mod.register(ipcMain, deps);
  return handlers;
}

function makeSandbox() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "c806-mskill-"));
}

function killSandbox(dir) {
  if (!dir) return;
  const real = fs.realpathSync(dir);
  const tmpRoot = fs.realpathSync(os.tmpdir());
  if (!real.startsWith(tmpRoot + path.sep)) {
    throw new Error(`refusing to delete outside os.tmpdir(): ${real}`);
  }
  if (!path.basename(real).startsWith("c806-mskill-")) {
    throw new Error(`refusing to delete non-sandbox dir: ${real}`);
  }
  fs.rmSync(real, { recursive: true, force: true });
}

const knowledgeDir = (dir) => getPath("longTermKnowledge", dir);
const skillsFile = (dir) => getPath("skillsJson", dir);

describe("C806 memory-skill-handlers — registration surface", () => {
  let dir;
  let H;

  beforeEach(() => {
    dir = makeSandbox();
    H = registerWith({ getDATA_DIR: () => dir });
  });

  afterEach(() => killSandbox(dir));

  it("registers exactly the 6 documented channels (no extras, no renames)", () => {
    expect(Object.keys(H).sort()).toEqual([
      "delete-skill",
      "execute-skill",
      "list-skills",
      "memory-load",
      "memory-save",
      "save-skill",
    ]);
  });

  it("every registered channel is callable", () => {
    for (const ch of Object.keys(H)) {
      expect(typeof H[ch]).toBe("function");
    }
  });

  it("sandbox is isolated: resolved dirs live under the sandbox, never the real data root", () => {
    expect(knowledgeDir(dir).startsWith(dir)).toBe(true);
    expect(skillsFile(dir).startsWith(dir)).toBe(true);
    expect(dir).not.toBe(getDataDir());
  });
});

describe("C806 memory-load", () => {
  let dir;
  let H;

  beforeEach(() => {
    dir = makeSandbox();
    H = registerWith({ getDATA_DIR: () => dir });
  });

  afterEach(() => killSandbox(dir));

  it("missing file → { success:true, data:[] } (absence is not an error)", async () => {
    const res = await call(H["memory-load"], {}, "never-written");
    expect(res).toEqual({ success: true, data: [] });
    expect(res.error).toBeUndefined();
  });

  it("valid JSON → returns the parsed array verbatim", async () => {
    const seeded = [
      { text: "first", timestamp: 111 },
      { text: "second", timestamp: 222 },
    ];
    fs.mkdirSync(knowledgeDir(dir), { recursive: true });
    fs.writeFileSync(path.join(knowledgeDir(dir), "notes.json"), JSON.stringify(seeded));

    const res = await call(H["memory-load"], {}, "notes");
    expect(res).toEqual({ success: true, data: seeded });
    expect(res.data).toHaveLength(2);
    // no timestamp/field injection on read path
    expect(Object.keys(res.data[1]).sort()).toEqual(["text", "timestamp"]);
  });

  it("corrupt JSON → { success:false, error } (load REPORTS, it does not swallow)", async () => {
    fs.mkdirSync(knowledgeDir(dir), { recursive: true });
    fs.writeFileSync(path.join(knowledgeDir(dir), "broken.json"), "{not json at all");

    const res = await call(H["memory-load"], {}, "broken");
    expect(res.success).toBe(false);
    expect(typeof res.error).toBe("string");
    expect(res.error.length).toBeGreaterThan(0);
    expect(res.data).toBeUndefined();
  });

  it("path-like type (a/b) is rejected by the stem guard → empty, never reads the collapsed file", async () => {
    fs.mkdirSync(knowledgeDir(dir), { recursive: true });
    // If the guard were removed, "a/b" would be sanitised to "ab" and this sentinel
    // file WOULD be read. Guard present ⇒ the collapsed name is never constructed.
    fs.writeFileSync(path.join(knowledgeDir(dir), "ab.json"), JSON.stringify([{ sentinel: "leak" }]));

    const res = await call(H["memory-load"], {}, "a/b");
    expect(res).toEqual({ success: true, data: [] });
  });

  it("dot-dot type is rejected outright (no ../ traversal into the profile dir)", async () => {
    fs.mkdirSync(knowledgeDir(dir), { recursive: true });
    fs.writeFileSync(path.join(knowledgeDir(dir), "..escape.json"), JSON.stringify([{ sentinel: "dotdot" }]));

    const res = await call(H["memory-load"], {}, "..escape");
    expect(res).toEqual({ success: true, data: [] });
  });

  it("long type is clamped to 64 chars (stem clamp is what reaches path.join)", async () => {
    fs.mkdirSync(knowledgeDir(dir), { recursive: true });
    const clamped = "x".repeat(64);
    fs.writeFileSync(path.join(knowledgeDir(dir), `${clamped}.json`), JSON.stringify([{ clamped: true }]));

    const res = await call(H["memory-load"], {}, "x".repeat(100));
    expect(res).toEqual({ success: true, data: [{ clamped: true }] });
  });

  it("no DATA_DIR → { success:false, error:'No data directory' } (guard before path build)", async () => {
    const bare = registerWith({});
    const res = await call(bare["memory-load"], {}, "notes");
    expect(res).toEqual({ success: false, error: "No data directory" });
  });

  it("falls back to deps.DATA_DIR when getDATA_DIR is not a function", async () => {
    fs.mkdirSync(knowledgeDir(dir), { recursive: true });
    fs.writeFileSync(path.join(knowledgeDir(dir), "legacy.json"), JSON.stringify([{ via: "DATA_DIR" }]));

    const bare = registerWith({ DATA_DIR: dir });
    const res = await call(bare["memory-load"], {}, "legacy");
    expect(res).toEqual({ success: true, data: [{ via: "DATA_DIR" }] });
  });
});

describe("C806 list-skills", () => {
  let dir;
  let H;

  beforeEach(() => {
    dir = makeSandbox();
    H = registerWith({ getDATA_DIR: () => dir });
  });

  afterEach(() => killSandbox(dir));

  it("missing skills.json → { success:true, skills:[] }", async () => {
    const res = await call(H["list-skills"], {});
    expect(res).toEqual({ success: true, skills: [] });
  });

  it("returns the stored array in order with all fields intact", async () => {
    const seeded = [
      { name: "alpha", description: "a", handler: "h1", createdAt: 1 },
      { name: "beta", description: "b", handler: "h2", createdAt: 2 },
    ];
    fs.writeFileSync(skillsFile(dir), JSON.stringify(seeded));

    const res = await call(H["list-skills"], {});
    expect(res).toEqual({ success: true, skills: seeded });
    expect(res.skills.map((s) => s.name)).toEqual(["alpha", "beta"]);
  });

  it("corrupt skills.json is REPORTED (not swallowed) → success:false + error, symmetric with memory-load", async () => {
    fs.writeFileSync(skillsFile(dir), "%%%% not json");
    const res = await call(H["list-skills"], {});
    expect(res.success).toBe(false);
    expect(typeof res.error).toBe("string");
    expect(res.error.length).toBeGreaterThan(0);
    expect(Array.isArray(res.skills)).toBe(true);
  });

  it("non-array JSON passes through unvalidated (no shape guard on read)", async () => {
    fs.writeFileSync(skillsFile(dir), JSON.stringify({ alpha: { handler: "h1" } }));
    const res = await call(H["list-skills"], {});
    expect(res).toEqual({ success: true, skills: { alpha: { handler: "h1" } } });
  });

  it("no DATA_DIR → still success:true with [] (differs from memory-load's success:false)", async () => {
    const bare = registerWith({});
    const res = await call(bare["list-skills"], {});
    expect(res).toEqual({ success: true, skills: [] });
    expect(res.error).toBeUndefined();
  });
});

describe("C806 execute-skill", () => {
  let dir;

  beforeEach(() => {
    dir = makeSandbox();
  });

  afterEach(() => killSandbox(dir));

  it("delegates to toolExecutor.execTool and returns its result RAW (no envelope wrapping)", async () => {
    const calls = [];
    const H = registerWith({
      getDATA_DIR: () => dir,
      toolExecutor: {
        execTool: (toolName, args) => {
          calls.push([toolName, args]);
          return { success: true, output: "ran", tool: toolName };
        },
      },
    });

    const res = await call(H["execute-skill"], {}, { toolName: "web_search", args: { q: "yoy" } });
    expect(calls).toEqual([["web_search", { q: "yoy" }]]);
    expect(res).toEqual({ success: true, output: "ran", tool: "web_search" });
    expect(Object.keys(res).sort()).toEqual(["output", "success", "tool"]);
  });

  it("missing args default to {} (never undefined into the executor)", async () => {
    const calls = [];
    const H = registerWith({
      getDATA_DIR: () => dir,
      toolExecutor: {
        execTool: (toolName, args) => {
          calls.push(args);
          return { success: true };
        },
      },
    });

    await call(H["execute-skill"], {}, { toolName: "read_file" });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({});
    expect(typeof calls[0]).toBe("object");
  });

  it("no toolExecutor → { success:false, error:'Tool executor not available' }", async () => {
    const H = registerWith({ getDATA_DIR: () => dir });
    const res = await call(H["execute-skill"], {}, { toolName: "web_search", args: {} });
    expect(res).toEqual({ success: false, error: "Tool executor not available" });
  });

  it("toolExecutor present but execTool is not a function → same unavailable envelope", async () => {
    const H = registerWith({ getDATA_DIR: () => dir, toolExecutor: { execTool: "not-a-fn" } });
    const res = await call(H["execute-skill"], {}, { toolName: "web_search" });
    expect(res).toEqual({ success: false, error: "Tool executor not available" });
  });

  it("executor throwing synchronously is caught → { success:false, error } (no propagation)", async () => {
    const H = registerWith({
      getDATA_DIR: () => dir,
      toolExecutor: {
        execTool: () => {
          throw new Error("boom-sync");
        },
      },
    });

    const res = await call(H["execute-skill"], {}, { toolName: "x", args: {} });
    expect(res).toEqual({ success: false, error: "boom-sync" });
  });

  it("executor rejecting is caught → { success:false, error } (no propagation)", async () => {
    const H = registerWith({
      getDATA_DIR: () => dir,
      toolExecutor: {
        execTool: async () => {
          throw new Error("boom-async");
        },
      },
    });

    const res = await call(H["execute-skill"], {}, { toolName: "x", args: {} });
    expect(res).toEqual({ success: false, error: "boom-async" });
  });

  it("execute-skill needs no DATA_DIR at all (executor path is filesystem-free)", async () => {
    const H = registerWith({ toolExecutor: { execTool: () => ({ success: true, ok: 1 }) } });
    const res = await call(H["execute-skill"], {}, { toolName: "x", args: {} });
    expect(res).toEqual({ success: true, ok: 1 });
  });
});

// A116 (2026-11-17): RMW read-or-bootstrap collapsed to ONE _readArr owner. MISSING is a
// benign first write; CORRUPT is overwritten one line later — both used to return [] silently.
describe("A116 RMW bootstrap — one owner, bounded log", () => {
  let dir, H, warn;
  beforeEach(() => {
    dir = makeSandbox();
    H = registerWith({ getDATA_DIR: () => dir });
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    warn.mockRestore();
    killSandbox(dir);
  });

  it("missing file = benign first write: appends, never warns", async () => {
    fs.mkdirSync(knowledgeDir(dir), { recursive: true });
    expect(await call(H["memory-save"], {}, { type: "notes", data: { a: 1 } })).toEqual({ success: true });
    expect(warn).not.toHaveBeenCalled();
    const p = path.join(knowledgeDir(dir), "notes.json");
    expect(JSON.parse(fs.readFileSync(p, "utf8"))).toHaveLength(1);
  });

  it("CORRUPT file bootstraps [] AND warns once — the overwrite is observable", async () => {
    fs.mkdirSync(knowledgeDir(dir), { recursive: true });
    const p = path.join(knowledgeDir(dir), "notes.json");
    fs.writeFileSync(p, "{not json at all");
    expect(await call(H["memory-save"], {}, { type: "notes", data: { a: 1 } })).toEqual({ success: true });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("memory-save");
    expect(JSON.parse(fs.readFileSync(p, "utf8"))).toHaveLength(1);
  });

  it("log is BOUNDED: second corrupt read on the same path never warns again", async () => {
    fs.mkdirSync(knowledgeDir(dir), { recursive: true });
    const p = path.join(knowledgeDir(dir), "notes.json");
    fs.writeFileSync(p, "{broken");
    await call(H["memory-save"], {}, { type: "notes", data: { a: 1 } });
    fs.writeFileSync(p, "{broken again");
    expect(await call(H["memory-save"], {}, { type: "notes", data: { b: 2 } })).toEqual({ success: true });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("delete-skill site bootstraps corrupt skills.json and warns once", async () => {
    fs.writeFileSync(skillsFile(dir), "%%%% not json");
    expect(await call(H["delete-skill"], {}, "nope")).toEqual({ success: true });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fs.readFileSync(skillsFile(dir), "utf8"))).toEqual([]);
  });
});
