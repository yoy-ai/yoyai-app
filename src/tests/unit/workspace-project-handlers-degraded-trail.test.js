// AME W1109 — pin: workspace-project-handlers must never swallow a failure.
//
// Why this file exists:
//   get-workspace-stats feeds the Memory Tab, and get-chat-history feeds the
//   BOOT render. Both used to end in `catch {}` / `catch (_) {}`. A failure
//   there (corrupt meta.json, unreadable topic dir, throwing memory getter)
//   was byte-identical to "genuinely zero data" — the renderer painted 0 chats
//   and the cause never surfaced anywhere. This pins BOTH halves:
//     (a) SOURCE: no empty catch blocks, all sites report, bounded + de-duped,
//         and error MESSAGES are never logged (they can carry user paths);
//     (b) BEHAVIOUR: the handlers still resolve (never throw), still fall back
//         correctly, and a repeated identical failure does not spam.
//
// NOTE: the degraded-trail state is MODULE scope (process-wide dedupe/cap), so
// every behaviour test loads a fresh module instance via vi.resetModules().
// Without that, test #1 exhausts the (site, code) key and later tests observe
// legitimately-de-duped silence — a false failure, not a false pass.
const Module = require("module");
const __origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") {
    return { shell: { openPath: async () => "" } };
  }
  return __origLoad.apply(this, arguments);
};

const fs = require("fs");
const path = require("path");
const os = require("os");

const SRC = path.join(__dirname, "../../ipc/workspace-project-handlers.js");
const src = fs.readFileSync(SRC, "utf8");

// All sites that must report. Missing one means a catch was silently reverted.
const EXPECTED_SITES = [
  "memory.getter",
  "dci.stats",
  "memories.legacyCount",
  "entities.parse",
  "chatHistory.parse",
  "emotional.load",
  "relationship.load",
  "topics.metaParse",
  "topics.loadHistory",
  "clearHistory.topicManager",
  "clearHistory.saveLegacy",
  "fileExists.probe",
];

// RE-ANCHORED 2026-11-15 (debt row: workspace-project-handlers non-literal-fs).
// The four walker sites (dirSize.stat/readdir, memFiles.stat/readdir) are no
// longer four hand-written literals: the two drifting walk loops were merged into
// ONE _walkFiles owner that reports site + ".stat" / site + ".readdir", and the
// two callers name their zone ("dirSize", "memFiles"). A literal grep cannot see
// them, so the SAME guarantee is pinned structurally in the next test instead —
// reducing the list without that would have dropped the guard on exactly the
// sites where a silent catch could return.

let registerFn = null;
let loggerMod = null;

function loadFresh() {
  // vi.resetModules() does not clear the CJS require.cache, and the trail state
  // is module scope — so delete the entries explicitly to get a pristine
  // (empty _wphTrailSeen / _wphTrailCount) instance per test.
  delete require.cache[require.resolve("../../runtime/logger")];
  delete require.cache[require.resolve("../../ipc/workspace-project-handlers.js")];
  loggerMod = require("../../runtime/logger");
  registerFn = require("../../ipc/workspace-project-handlers.js").registerWorkspaceProjectHandlers;
}

function makeHarness(overrides = {}) {
  const handlers = new Map();
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "wsproj-trail-"));
  // deps is read ONCE at registration (destructuring) — overrides must be
  // supplied here, never mutated on the returned object afterwards.
  const deps = {
    WORKSPACE_DIR: wsDir,
    DATA_DIR: wsDir,
    getDATA_DIR: () => wsDir,
    memorySystem: null,
    getMemorySystem: () => null,
    getChatroomRelay: () => null,
    getPath: (key, base) => path.join(base || wsDir, key),
    _yoyLastUsage: { tokens: 1 },
    ...overrides,
  };
  registerFn(ipcMain, deps);
  const call = async (ch, ...args) => handlers.get(ch)(null, ...args);
  return { handlers, deps, call, wsDir };
}

function warnLines(spy) {
  return spy.mock.calls.map((c) => String(c[0]));
}

// Single owner for "this dependency throws when used". Six call sites hand-copied
// the same `() => { throw new Error("...") }` triple (3 lines each), so the throw
// shape was re-spelled per site instead of named once. Call sites now name the
// failure only; the harness contract is unchanged.
const throwing = (msg) => () => {
  throw new Error(msg);
};

describe("workspace-project-handlers degraded trail — source guards", () => {
  it("has zero empty catch blocks (the original defect)", () => {
    const empty = src.match(/catch\s*(\([^)]*\))?\s*\{\s*\}/g) || [];
    expect(empty).toEqual([]);
  });

  it("reports every literal site (KNOWN GAP closed — fileExists.probe now reports)", () => {
    // This gap is CLOSED (2026-11-15 debt row). History: #3096 was closed as a duplicate and
    // the file-exists probe coverage went with it, so "fileExists.probe" was listed in
    // EXPECTED_SITES but skipped here rather than failing the suite for something main had not
    // fixed. The probe now reports through workspace-fs.isFile(p, onError) — the same
    // single-owner hook readDir() already exposes — so no site is exempt any more.
    const KNOWN_GAP = new Set();
    for (const site of EXPECTED_SITES) {
      if (KNOWN_GAP.has(site)) continue;
      expect(src).toContain(`_wphDegraded.report("${site}"`);
    }
  });

  it("keeps BOTH walker failure sites reporting by literal name", () => {
    // #3095 replaced the concatenated suffix with literal site names — better for grep and for
    // traces, and the two distinct failure modes of a single walk (stat vs readdir) must both
    // still report. The walker itself now lives in src/ipc/workspace-fs.js; what matters here is
    // that this file still routes both of its failure paths into the degraded trail.
    expect(src).toContain('_wphDegraded.report("dirSize.stat", e)');
    expect(src).toContain('_wphDegraded.report("dirSize.readdir", e)');
    expect(src).toContain('"memories.legacyCount"');
  });

  it("is bounded and de-duplicated by (site, code)", () => {
    expect(src).toContain("const _WPH_TRAIL_CAP = 6;");
    expect(src).toContain('const key = site + "|" + code;');
    expect(src).toContain("if (_wphTrailSeen.has(key)) return null;");
    expect(src).toContain("if (_wphTrailCount >= _WPH_TRAIL_CAP) return null;");
  });

  it("never logs err.message from the reporting helper", () => {
    const block = src.slice(
      src.indexOf("const _WPH_TRAIL_CAP"),
      src.indexOf("function registerWorkspaceProjectHandlers"),
    );
    expect(block.length).toBeGreaterThan(200);
    expect(block).not.toMatch(/\.message/);
    expect(block).toContain("err.code || err.name");
  });
});

describe("workspace-project-handlers degraded trail — behaviour", () => {
  let warnSpy;
  beforeEach(() => {
    loadFresh();
    warnSpy = vi.spyOn(loggerMod, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    warnSpy.mockRestore();
  });

  // Single owner for "this site reported its degradation".
  // Five call sites hand-copied the same (lines.some -> toBe(true)) triad, and
  // EVERY copy re-spelled the " degraded" suffix itself - so that suffix was
  // the drift surface: rename it in the handlers and the copies keep passing
  // against nothing. Call sites now name sites only.
  function expectReported(...sites) {
    const lines = warnLines(warnSpy);
    for (const site of sites) {
      expect(lines.some((l) => l.includes(`${site} degraded`))).toBe(true);
    }
  }

  it("get-workspace-stats still resolves when the memory getter throws", async () => {
    const h = makeHarness({
      getMemorySystem: throwing("getter exploded"),
    });
    const stats = await h.call("get-workspace-stats");
    // Never throws, never returns undefined — the Memory Tab keeps rendering.
    expect(stats).toBeTruthy();
    expect(stats.chats).toBe(0);
    expect(stats.semanticSearch).toEqual({ ready: false, failReason: null });
    expectReported("memory.getter");
  });

  it("does NOT leak the error message into the log", async () => {
    const SECRET = "SECRET_/Users/alice/private/notes.md";
    const h = makeHarness({
      getMemorySystem: throwing(SECRET),
    });
    await h.call("get-workspace-stats");
    const joined = warnLines(warnSpy).join("\n");
    expect(joined).not.toContain(SECRET);
    expect(joined).toContain("memory.getter degraded (Error)");
  });

  it("de-dupes: the same (site, code) failure warns once, not per call", async () => {
    const h = makeHarness({
      getMemorySystem: throwing("boom"),
    });
    await h.call("get-workspace-stats");
    await h.call("get-workspace-stats");
    const hits = warnLines(warnSpy).filter((l) => l.includes("memory.getter degraded"));
    expect(hits).toHaveLength(1);
  });

  it("boot history survives a corrupt meta.json and still serves disk messages", async () => {
    const relay = {
      history: [],
      topicManager: {
        getActiveTopicId: () => "home",
        loadTopicHistory: throwing("topic store down"),
      },
      _relayReady: null,
    };
    const h = makeHarness({ getChatroomRelay: () => relay });

    const topicsDir = path.join(h.wsDir, "topics");
    fs.mkdirSync(path.join(topicsDir, "home"), { recursive: true });
    fs.writeFileSync(path.join(topicsDir, "meta.json"), "{ this is not json");
    fs.writeFileSync(
      path.join(topicsDir, "home", "history.json"),
      JSON.stringify({ messages: [{ text: "a" }, { text: "b" }] }),
    );

    const out = await h.call("get-chat-history");
    expect(Array.isArray(out)).toBe(true);
    expect(out).toHaveLength(2);
    expectReported("topics.loadHistory", "topics.metaParse");
  });

  it("clear-chat-history resolves even when the topic manager throws", async () => {
    const relay = {
      history: [{ text: "x" }],
      _activeTopicId: "home",
      saveHistory: throwing("disk gone"),
      topicManager: {
        clearTopicHistory: throwing("store gone"),
      },
    };
    const h = makeHarness({ getChatroomRelay: () => relay });

    const res = await h.call("clear-chat-history");
    expect(res).toEqual({ success: true, cleared: 0 });
    expect(relay.history).toEqual([]);
    expectReported("clearHistory.topicManager", "clearHistory.saveLegacy");
  });

  // Salvaged 2026-11-15 from the closed-branch lineage (#3096 -> #3103). Those PRs fixed the
  // probe AND added this behaviour test, but were closed as duplicates and the coverage was
  // lost with them — the source guard above kept `KNOWN_GAP` skip-listing the site precisely
  // because nothing here asserted it. The fix itself landed via #3102; this test is the half
  // that did not, so a revert of the probe now fails by name instead of passing silently.
  it("file-exists probe still answers false but REPORTS a stat failure", async () => {
    // The one renderer-originated path. A path that exists but cannot be stat'ed (locked or
    // cloud-synced-away file) used to be byte-identical to "no such file": both returned
    // false with nothing logged, so the renderer's rich card went stale with no cause on
    // record. Pin BOTH halves: unchanged renderer contract (boolean, never throws) AND the
    // fact that the degradation now reaches the bounded trail.
    const h = makeHarness({});
    const target = path.join(h.wsDir, "locked.txt");
    fs.writeFileSync(target, "x");
    // exists() answers true (real file on disk); only the stat is what fails.
    const statSpy = vi.spyOn(fs, "statSync").mockImplementation(() => {
      const err = new Error("EACCES: permission denied, stat 'locked.txt'");
      err.code = "EACCES";
      throw err;
    });
    try {
      const res = await h.call("file-exists", target);
      // Contract unchanged for the renderer: still a boolean, never a throw.
      expect(res).toBe(false);
      expectReported("fileExists.probe");
      // Only the machine-readable code may reach the log — the path is renderer-supplied,
      // so a message carrying it must never be logged.
      const logged = warnLines(warnSpy).join("\n");
      expect(logged).toContain("fileExists.probe degraded (EACCES)");
      expect(logged).not.toContain("permission denied");
    } finally {
      statSpy.mockRestore();
    }
  });
});
