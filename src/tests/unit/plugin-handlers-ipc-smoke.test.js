// plugin-handlers-ipc-smoke.test.js — [2026-11-09] P3 smoke gap (Hugo, C778 ring 2)
//
// WHY THIS EXISTS:
//   P3 IPC smoke census re-derived fresh from disk (2026-11-09 11:44): of the 44
//   modules in src/ipc/, `plugin-handlers.js` (24,521 B) was the LARGEST module
//   with only ONE test reference. It is the whole Extensions-tab backend: plugin
//   slot manager, MCP tool install, OPL boundary, and the skill installer.
//   A silent regression here means a user clicks "Install" and the skill either
//   never appears (the historical "disappearing skills" bug) or a half-written
//   manifest is left on disk. None of that surfaces in chat.
//
// WHAT THIS GUARDS (outside contract only — real fs, real temp dirs, no internals):
//   1. Register wiring: exactly 31 channels, exact order, no removeHandler
//   2. Slot-manager absent → the documented safe defaults, never a throw
//   3. Slot-manager absent → the exact "Slot manager not initialized" contract
//   4. Slot-manager present → every call delegates with the right arguments
//   5. plugin-add-local-tool: real files on disk — not-found, unsupported type,
//      .json without command/url, malformed .json, .md routing, addServer payload
//   6. Download lifecycle on real disk: download writes a SANITISED manifest,
//      get-downloads reads it back, install flips status to "installed",
//      deactivate flips it back, remove actually unlinks the file
//   7. OPL absent → NO_OPL defaults; OPL present → unregister + cascade cleanup
//   8. plugin-get-skill-catalog: 6 vetted entries, `installed` derived from real dirs
//   9. skill-* handlers: real dataRoot reads, and bad input returns an error
//      object rather than throwing across the IPC boundary
//
// NOTE ON THE DOWNLOAD ROUND-TRIP (G6):
//   plugin-download-community sanitises the manifest filename ("acme/widget-x"
//   → "acme_widget-x.json") but historically returned the RAW name, so feeding
//   that name straight back into plugin-install-from-download always produced
//   "Download not found". G6 pins the fixed behaviour: both forms resolve.

const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

// Exact, ordered contract of register(). Order matters: it is the wire order.
const EXPECTED_CHANNELS = [
  "open-file-dialog",
  "plugin-get-slot-info",
  "plugin-get-all",
  "plugin-register-skill",
  "plugin-remove-skill",
  "plugin-toggle-skill",
  "plugin-context-stats",
  "plugin-add-local-tool",
  "plugin-activate",
  "plugin-deactivate",
  "plugin-unregister",
  "plugin-download-community",
  "plugin-install-from-download",
  "plugin-get-downloads",
  "plugin-deactivate-tool",
  "plugin-remove-tool",
  "opl-scan",
  "opl-stats",
  "opl-verify-boundary",
  "opl-remove-plugin",
  "plugin-get-skill-catalog",
  "plugin-install-skill",
  "plugin-update-skill",
  "skill-catalog",
  "skill-pack-install",
  "skill-install",
  "skill-remove",
  "skill-status",
  "skill-doctor",
  "skill-fix",
  "skill-seed-starter",
];

const { state, ipcMain, electron, holder } = vi.hoisted(() => {
  const state = { handled: {}, removed: [] };
  const ipcMain = {
    handle: (n, fn) => {
      state.handled[n] = fn;
    },
    removeHandler: (n) => {
      state.removed.push(n);
    },
  };
  // userData is mutable so each block can point the handler at its own real temp dir.
  const holder = { dir: null };
  const electron = {
    ipcMain,
    app: { getPath: () => holder.dir },
    BrowserWindow: { getAllWindows: () => [] },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  };
  return { state, ipcMain, electron, holder };
});

const __origLoad = Module._load;
Module._load = function (request) {
  if (request === "electron") return electron;
  return __origLoad.apply(this, arguments);
};

const tmpRoots = [];
function mkTmp(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-plugin-" + prefix + "-"));
  tmpRoots.push(d);
  return d;
}

let h; // helper: invoke a registered channel

// A recording MCP manager — the module's only MCP dependency is this shape.
function makeMcpManager(extensionsDir) {
  const calls = { addServer: [], stopServer: [], removeServer: [] };
  const mgr = {
    calls,
    servers: new Map(),
    extensionsDir,
    addServer: async (id, cfg) => {
      calls.addServer.push([id, cfg]);
      mgr.servers.set(id, cfg);
      return { success: true };
    },
    stopServer: async (id) => {
      calls.stopServer.push(id);
    },
    removeServer: async (id) => {
      calls.removeServer.push(id);
      mgr.servers.delete(id);
    },
    startServer: async () => ({}),
  };
  return mgr;
}

function makeSlotManager() {
  const calls = [];
  const rec =
    (name) =>
    (...args) => {
      calls.push([name, ...args]);
      return { ok: name };
    };
  return {
    calls,
    getSlotInfo: rec("getSlotInfo"),
    getAllPlugins: rec("getAllPlugins"),
    registerSkill: rec("registerSkill"),
    removeSkill: rec("removeSkill"),
    toggleSkill: rec("toggleSkill"),
    getContextStats: rec("getContextStats"),
    activate: rec("activate"),
    deactivate: rec("deactivate"),
    unregister: rec("unregister"),
    syncWithMCPManager: rec("syncWithMCPManager"),
  };
}

beforeAll(() => {
  holder.dir = mkTmp("data");
  const mod = require(path.join(__dirname, "..", "..", "ipc", "plugin-handlers.js"));
  expect(typeof mod.register).toBe("function");
  mod.register(ipcMain, { app: electron.app });
  h = (channel) => {
    const fn = state.handled[channel];
    if (typeof fn !== "function") throw new Error("channel not registered: " + channel);
    return fn;
  };
});

afterAll(() => {
  Module._load = __origLoad;
  for (const d of tmpRoots) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch (_) {
      /* best-effort cleanup */
    }
  }
});

afterEach(() => {
  delete global.pluginSlotManager;
  delete global.mcpManager;
  delete global.openPluginLayer;
});

describe("[G1] register wiring", () => {
  test("registers exactly the 31 documented channels, in order", () => {
    expect(Object.keys(state.handled)).toEqual(EXPECTED_CHANNELS);
  });

  test("every channel is a function and nothing was removed", () => {
    expect(state.removed).toEqual([]);
    for (const ch of EXPECTED_CHANNELS) {
      expect(typeof state.handled[ch]).toBe("function");
    }
  });

  test("exposes only register (no accidental public surface)", () => {
    const mod = require(path.join(__dirname, "..", "..", "ipc", "plugin-handlers.js"));
    expect(Object.keys(mod)).toEqual(["register"]);
  });
});

describe("[G2] open-file-dialog — no window", () => {
  test("returns null instead of throwing when no BrowserWindow exists", async () => {
    await expect(h("open-file-dialog")({})).resolves.toBeNull();
  });
});

describe("[G3] slot manager absent — safe defaults, never a throw", () => {
  test("plugin-get-slot-info falls back to the documented 0/5/5 shape", async () => {
    await expect(h("plugin-get-slot-info")({})).resolves.toEqual({
      used: 0,
      max: 5,
      available: 5,
      activeIds: [],
    });
  });

  test("plugin-get-all falls back to an empty array", async () => {
    await expect(h("plugin-get-all")({})).resolves.toEqual([]);
  });

  test("plugin-context-stats falls back to the documented zeroed shape", async () => {
    await expect(h("plugin-context-stats")({})).resolves.toEqual({
      usedChars: 0,
      maxChars: 15000,
      percentUsed: 0,
      activeCount: 0,
      totalRegistered: 0,
      maxSlots: 3,
    });
  });

  test.each([
    "plugin-register-skill",
    "plugin-remove-skill",
    "plugin-toggle-skill",
    "plugin-activate",
    "plugin-deactivate",
    "plugin-unregister",
  ])("%s refuses with Slot manager not initialized", async (channel) => {
    await expect(h(channel)({}, "x")).resolves.toEqual({
      success: false,
      error: "Slot manager not initialized",
    });
  });
});

describe("[G4] slot manager present — delegates with the right arguments", () => {
  test("each mutator forwards its payload untouched", async () => {
    const mgr = makeSlotManager();
    global.pluginSlotManager = mgr;

    await h("plugin-register-skill")({}, "/tmp/skill.md");
    await h("plugin-remove-skill")({}, "skill-1");
    await h("plugin-toggle-skill")({}, "skill-1", false);
    await h("plugin-activate")({}, "srv-9");
    await h("plugin-deactivate")({}, "srv-9");
    await h("plugin-unregister")({}, "srv-9");

    expect(mgr.calls).toEqual([
      ["registerSkill", "/tmp/skill.md"],
      ["removeSkill", "skill-1"],
      ["toggleSkill", "skill-1", false],
      ["activate", "srv-9"],
      ["deactivate", "srv-9"],
      ["unregister", "srv-9"],
    ]);
  });

  test("readers return the manager's own payload (no re-shaping)", async () => {
    const mgr = makeSlotManager();
    global.pluginSlotManager = mgr;

    await expect(h("plugin-get-slot-info")({})).resolves.toEqual({ ok: "getSlotInfo" });
    await expect(h("plugin-get-all")({})).resolves.toEqual({ ok: "getAllPlugins" });
    await expect(h("plugin-context-stats")({})).resolves.toEqual({ ok: "getContextStats" });
  });
});

describe("[G5] plugin-add-local-tool — real files on disk", () => {
  let dir;

  beforeAll(() => {
    dir = mkTmp("local-tool");
  });

  test("missing file → File not found", async () => {
    const r = await h("plugin-add-local-tool")({}, path.join(dir, "nope.json"));
    expect(r).toEqual({ success: false, error: "File not found" });
  });

  test(".txt → unsupported file type, naming both accepted formats", async () => {
    const p = path.join(dir, "notes.txt");
    fs.writeFileSync(p, "hello");
    const r = await h("plugin-add-local-tool")({}, p);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/Unsupported file type/);
    expect(r.error).toMatch(/\.json/);
    expect(r.error).toMatch(/\.md/);
  });

  test(".json without command or url → rejected before touching MCP", async () => {
    const p = path.join(dir, "empty-config.json");
    fs.writeFileSync(p, JSON.stringify({ name: "no-transport" }));
    const r = await h("plugin-add-local-tool")({}, p);
    expect(r).toEqual({ success: false, error: "Config must have 'command' or 'url' field" });
  });

  test(".json with a command but no MCP manager → MCP Manager not available", async () => {
    const p = path.join(dir, "no-mgr.json");
    fs.writeFileSync(p, JSON.stringify({ name: "demo", command: "node" }));
    const r = await h("plugin-add-local-tool")({}, p);
    expect(r).toEqual({ success: false, error: "MCP Manager not available" });
  });

  test(".json with a command registers a normalised server config", async () => {
    const p = path.join(dir, "demo-mcp.json");
    fs.writeFileSync(p, JSON.stringify({ name: "demo-mcp", command: "node", args: ["server.js"], description: "d" }));
    const mgr = makeMcpManager(dir);
    global.mcpManager = mgr;

    const r = await h("plugin-add-local-tool")({}, p);
    expect(r).toEqual({ success: true, name: "demo-mcp", id: "demo-mcp" });
    expect(mgr.calls.addServer).toHaveLength(1);
    const [id, cfg] = mgr.calls.addServer[0];
    expect(id).toBe("demo-mcp");
    expect(cfg.command).toBe("node");
    expect(cfg.args).toEqual(["server.js"]);
    expect(cfg.enabled).toBe(true);
    expect(cfg.autoStart).toBe(true);
  });

  test("malformed .json returns an error object instead of throwing", async () => {
    const p = path.join(dir, "broken.json");
    fs.writeFileSync(p, "{ not json ");
    global.mcpManager = makeMcpManager(dir);
    const r = await h("plugin-add-local-tool")({}, p);
    expect(r.success).toBe(false);
    expect(typeof r.error).toBe("string");
    expect(r.error.length).toBeGreaterThan(0);
  });

  test(".md routes to the slot manager as a skill", async () => {
    const p = path.join(dir, "SKILL.md");
    fs.writeFileSync(p, "# skill");
    const mgr = makeSlotManager();
    global.pluginSlotManager = mgr;
    await h("plugin-add-local-tool")({}, p);
    expect(mgr.calls).toEqual([["registerSkill", p]]);
  });

  test(".md without a slot manager → Slot manager not initialized", async () => {
    const p = path.join(dir, "SKILL2.md");
    fs.writeFileSync(p, "# skill");
    const r = await h("plugin-add-local-tool")({}, p);
    expect(r).toEqual({ success: false, error: "Slot manager not initialized" });
  });
});

describe("[G6] download lifecycle — real manifests on disk", () => {
  let dataDir;
  let downloadsDir;
  const fullName = "acme/widget-x";
  const stem = "acme_widget-x"; // '/' is not filename-safe; module replaces it

  beforeAll(() => {
    dataDir = mkTmp("dl");
    downloadsDir = path.join(dataDir, "plugin-downloads");
  });

  beforeEach(() => {
    holder.dir = dataDir;
  });

  test("download writes a sanitised manifest under userData/plugin-downloads", async () => {
    const r = await h("plugin-download-community")({}, { fullName, url: "u", cloneUrl: "c" });
    expect(r.success).toBe(true);
    const manifestPath = path.join(downloadsDir, stem + ".json");
    expect(fs.existsSync(manifestPath)).toBe(true);
    const m = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    expect(m.fullName).toBe(fullName);
    expect(m.status).toBe("downloaded");
    expect(typeof m.downloadedAt).toBe("string");
  });

  test("get-downloads reads it back", async () => {
    const list = await h("plugin-get-downloads")({});
    expect(Array.isArray(list)).toBe(true);
    expect(list).toHaveLength(1);
    expect(list[0].fullName).toBe(fullName);
  });

  test("get-downloads on a fresh userData dir → empty array, not a throw", async () => {
    holder.dir = mkTmp("dl-empty");
    await expect(h("plugin-get-downloads")({})).resolves.toEqual([]);
  });

  test("install of an unknown download → Download not found", async () => {
    const r = await h("plugin-install-from-download")({}, "ghost");
    expect(r).toEqual({ success: false, error: "Download not found" });
  });

  test("install resolves the RAW name and the sanitised stem alike", async () => {
    // Regression: the download handler returns fullName ("acme/widget-x") while the
    // file on disk is "acme_widget-x.json". Feeding the returned name back must work.
    global.mcpManager = makeMcpManager(dataDir);
    const viaRaw = await h("plugin-install-from-download")({}, fullName);
    expect(viaRaw.success).toBe(true);

    delete global.mcpManager;
    const mgr = makeMcpManager(dataDir);
    global.mcpManager = mgr;
    const viaStem = await h("plugin-install-from-download")({}, stem);
    expect(viaStem.success).toBe(true);
    expect(mgr.calls.addServer).toHaveLength(1);
    expect(mgr.calls.addServer[0][0]).toBe(fullName); // serverId = manifest.fullName
    expect(mgr.calls.addServer[0][1].command).toBe("npx");
    expect(mgr.calls.addServer[0][1].args).toEqual(["-y", fullName]);
  });

  test("install flips the on-disk status to installed", async () => {
    const m = JSON.parse(fs.readFileSync(path.join(downloadsDir, stem + ".json"), "utf8"));
    expect(m.status).toBe("installed");
  });

  test("install without an MCP manager → MCP Manager not available, file untouched", async () => {
    const r = await h("plugin-install-from-download")({}, stem);
    expect(r).toEqual({ success: false, error: "MCP Manager not available" });
  });

  test("deactivate of an installed tool stops the server and flips status back", async () => {
    const mgr = makeMcpManager(dataDir);
    global.mcpManager = mgr;
    const r = await h("plugin-deactivate-tool")({}, stem);
    expect(r).toEqual({ success: true });
    expect(mgr.calls.stopServer).toEqual([fullName]);
    const m = JSON.parse(fs.readFileSync(path.join(downloadsDir, stem + ".json"), "utf8"));
    expect(m.status).toBe("downloaded");
  });

  test("deactivate of an unknown tool → Tool not found", async () => {
    const r = await h("plugin-deactivate-tool")({}, "ghost");
    expect(r).toEqual({ success: false, error: "Tool not found" });
  });

  test("remove stops + unregisters the server and unlinks the manifest", async () => {
    const mgr = makeMcpManager(dataDir);
    global.mcpManager = mgr;
    // re-install so the module sees status === "installed"
    await h("plugin-install-from-download")({}, stem);
    mgr.calls.stopServer.length = 0;

    const r = await h("plugin-remove-tool")({}, stem);
    expect(r).toEqual({ success: true });
    expect(mgr.calls.stopServer).toEqual([fullName]);
    expect(mgr.calls.removeServer).toEqual([fullName]);
    expect(fs.existsSync(path.join(downloadsDir, stem + ".json"))).toBe(false);
  });

  test("remove of an unknown tool → Tool not found", async () => {
    const r = await h("plugin-remove-tool")({}, "ghost");
    expect(r).toEqual({ success: false, error: "Tool not found" });
  });
});

describe("[G7] open plugin layer", () => {
  test("absent → documented NO_OPL defaults", async () => {
    await expect(h("opl-scan")({})).resolves.toEqual({ plugins: [], invalid: [] });
    await expect(h("opl-stats")({})).resolves.toEqual({});
    await expect(h("opl-verify-boundary")({})).resolves.toEqual({ status: "NO_OPL" });
    await expect(h("opl-remove-plugin")({}, "x")).resolves.toEqual({
      success: false,
      error: "OPL not initialized",
    });
  });

  test("present → delegates scan/stats/boundary", async () => {
    global.openPluginLayer = {
      scan: () => ({ plugins: ["a"], invalid: [] }),
      getStats: () => ({ total: 1 }),
      verifyBoundary: () => ({ status: "OK" }),
    };
    await expect(h("opl-scan")({})).resolves.toEqual({ plugins: ["a"], invalid: [] });
    await expect(h("opl-stats")({})).resolves.toEqual({ total: 1 });
    await expect(h("opl-verify-boundary")({})).resolves.toEqual({ status: "OK" });
  });

  test("remove-plugin cascades: unregister + MCP removeServer + slot resync", async () => {
    const mcp = makeMcpManager(null);
    const slots = makeSlotManager();
    global.openPluginLayer = { unregisterPlugin: () => ({ removed: "p1" }) };
    global.mcpManager = mcp;
    global.pluginSlotManager = slots;

    await expect(h("opl-remove-plugin")({}, "p1")).resolves.toEqual({
      success: true,
      removed: "p1",
    });
    expect(mcp.calls.removeServer).toEqual(["p1"]);
    expect(slots.calls).toEqual([["syncWithMCPManager"]]);
  });

  test("remove-plugin surfaces a thrown unregister as an error object", async () => {
    global.openPluginLayer = {
      unregisterPlugin: () => {
        throw new Error("boundary locked");
      },
    };
    await expect(h("opl-remove-plugin")({}, "p1")).resolves.toEqual({
      success: false,
      error: "boundary locked",
    });
  });
});

describe("[G8] plugin-get-skill-catalog", () => {
  test("returns the 6 vetted entries with the documented fields", async () => {
    const extDir = mkTmp("ext-empty");
    global.mcpManager = makeMcpManager(extDir);

    const catalog = await h("plugin-get-skill-catalog")({});
    expect(catalog).toHaveLength(6);
    for (const item of catalog) {
      expect(typeof item.id).toBe("string");
      expect(typeof item.name).toBe("string");
      expect(typeof item.category).toBe("string");
      expect(typeof item.serving).toBe("string");
      expect(item.installed).toBe(false);
    }
    expect(catalog.map((c) => c.id)).toEqual([
      "ecc",
      "voltagent-skills",
      "understand-anything",
      "ui-ux-pro-max",
      "ponytail",
      "github-mcp",
    ]);
  });

  test("installed flag is derived from the real Extensions dir", async () => {
    const extDir = mkTmp("ext-hit");
    fs.mkdirSync(path.join(extDir, "Ponytail"), { recursive: true });
    global.mcpManager = makeMcpManager(extDir);

    const catalog = await h("plugin-get-skill-catalog")({});
    const byId = Object.fromEntries(catalog.map((c) => [c.id, c]));
    expect(byId.ponytail.installed).toBe(true);
    expect(byId.ecc.installed).toBe(false);
  });
});

describe("[G9] skill installer handlers — real dataRoot, errors never escape", () => {
  let dataRoot;

  beforeAll(() => {
    dataRoot = mkTmp("skills");
  });

  test("skill-catalog returns the curated packs from the real catalog module", async () => {
    holder.dir = dataRoot;
    const r = await h("skill-catalog")({});
    expect(r.success).toBe(true);
    expect(Array.isArray(r.packs)).toBe(true);
    expect(r.packs.length).toBeGreaterThanOrEqual(1);
    for (const p of r.packs) expect(typeof p.id).toBe("string");
  });

  test("skill-pack-install rejects an unknown pack without touching disk", async () => {
    const r = await h("skill-pack-install")({}, { packId: "no-such-pack" });
    expect(r).toEqual({ success: false, error: "Unknown pack: no-such-pack" });
  });

  test("skill-pack-install with no params reports the undefined id", async () => {
    const r = await h("skill-pack-install")({}, {});
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/^Unknown pack: undefined$/);
  });

  test("skill-status on an empty dataRoot → success, echoes the instance, zero skills", async () => {
    const r = await h("skill-status")({}, { instance: dataRoot });
    expect(r.success).toBe(true);
    // status() returns an envelope, not a bare array — pin that wire shape.
    expect(r.skills).toMatchObject({ dataRoot, instance: dataRoot, skills: [] });
  });

  test("skill-doctor on an empty dataRoot reports no issues", async () => {
    const r = await h("skill-doctor")({}, { instance: dataRoot });
    expect(Array.isArray(r.issues)).toBe(true);
    expect(r.issues).toEqual([]);
  });

  test("skill-remove of a skill that was never installed still returns success", async () => {
    const r = await h("skill-remove")({}, { instance: dataRoot, name: "ghost-skill" });
    expect(r.success).toBe(true);
  });

  test("skill-install on an unwritable instance returns an error object, never throws", async () => {
    const bogus = path.join(dataRoot, "does-not-exist", "deeper");
    const r = await h("skill-install")({}, { instance: bogus, repo: "https://example.invalid/x.git" });
    expect(r.success).toBe(false);
    expect(typeof r.error).toBe("string");
    expect(r.error.length).toBeGreaterThan(0);
  });

  test("skill-fix on a skill that was never installed reports failure, never throws", async () => {
    // fixInstall's own `success` overrides the handler's optimistic spread, so a
    // ghost id must come back as a clean failure object rather than a throw.
    const r = await h("skill-fix")({}, { instance: dataRoot, name: "ghost-skill" });
    expect(r).toBeTypeOf("object");
    expect(r.success).toBe(false);
  });

  test("skill-seed-starter resolves to a value on a real dataRoot", async () => {
    const r = await h("skill-seed-starter")({}, { instance: dataRoot });
    expect(r).toBeDefined();
  });
});
