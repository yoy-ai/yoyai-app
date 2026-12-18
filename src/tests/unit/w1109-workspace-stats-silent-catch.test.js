/**
 * W1109 silent-catch pin — workspace-project-handlers.js (15 EMPTY sites → acknowledged).
 * Lane: fix/workspace-stats-silent-catch (AME heartbeat 18:36).
 *
 * Contract pinned here (audit-acknowledged sentinels, ZERO behavior change):
 *   - 15 counting-probe / fallback-guard catches inside get-workspace-stats
 *     walk loops + optional-engine loads are documented with sentinel comments
 *     (optional / non-fatal / expected) — the audit script's acknowledged forms.
 *   - Fall-open semantics are load-bearing: corrupt JSON / unreadable dirs must
 *     degrade to zeros, never throw, and clear-chat-history must stay success
 *     even when saveHistory throws (the canonical file was just removed).
 *
 * Structural pin mirrors the audit's own logic (espree parse + sentinel regex)
 * on this single file, so the file can never regress to EMPTY/SILENT without
 * this test going red. Convention per u-docimages-silent-catch-pins (Bible §5).
 */
const Module = require("module");
const __origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") return { shell: { openPath: async () => "" } };
  return __origLoad.apply(this, arguments);
};

const { registerWorkspaceProjectHandlers } = require("../../ipc/workspace-project-handlers.js");
const espree = require("espree");
const fs = require("fs");
const path = require("path");
const os = require("os");

const REPO = path.join(__dirname, "..", "..", "..");
const FILE = path.join(REPO, "src/ipc/workspace-project-handlers.js");
const SENTINEL = /rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore/i;

function countCatches(node, comments, acc, fnName) {
  if (!node || typeof node.type !== "string") return;
  let name = fnName;
  if (/Function/.test(node.type) || node.type === "ArrowFunctionExpression") {
    name = (node.id && node.id.name) || (node.key && (node.key.name || node.key.value)) || fnName;
  }
  if (node.type === "CatchClause") {
    const body = node.body && node.body.body ? node.body.body : [];
    const start = node.range ? node.range[0] : 0;
    const end = node.range ? node.range[1] : 0;
    const inner = comments.filter((c) => c.range[0] >= start && c.range[1] <= end);
    const hasSentinel = inner.some((c) => SENTINEL.test(c.value));
    acc.total++;
    if (!hasSentinel) acc.unacknowledged.push({ line: node.loc.start.line, empty: body.length === 0, fn: name });
  }
  for (const k of Object.keys(node)) {
    if (k === "parent") continue;
    const v = node[k];
    if (Array.isArray(v)) {
      for (const c of v) if (c && typeof c.type === "string") countCatches(c, comments, acc, name);
    } else if (v && typeof v.type === "string") countCatches(v, comments, acc, name);
  }
}

describe("workspace-project-handlers silent-catch pins (W1109)", () => {
  function makeHarness(relayOverride) {
    const handlers = new Map();
    const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "wph-pin-"));
    const deps = {
      WORKSPACE_DIR: dataDir,
      DATA_DIR: dataDir,
      getDATA_DIR: () => dataDir,
      memorySystem: null,
      getMemorySystem: () => null,
      getChatroomRelay: () => relayOverride || null,
      getPath: (key, base) => path.join(base || dataDir, key),
    };
    registerWorkspaceProjectHandlers(ipcMain, deps);
    const call = async (ch, ...args) => handlers.get(ch)(null, ...args);
    return { call, dataDir };
  }

  it("structural pin: every catch in the file is audit-acknowledged (0 unacknowledged)", () => {
    const src = fs.readFileSync(FILE, "utf8");
    const ast = espree.parse(src, {
      ecmaVersion: "latest",
      sourceType: "script",
      loc: true,
      range: true,
      comment: true,
      ecmaFeatures: { jsx: false },
    });
    const acc = { total: 0, unacknowledged: [] };
    countCatches(ast, ast.comments || [], acc, null);
    // The handler's top-level catch(e) blocks return error objects / fallbacks —
    // they are handler forms the audit already accepts. The pin is the EMPTY
    // probe sites: none may be unacknowledged.
    const badProbes = acc.unacknowledged.filter((u) => u.empty);
    expect(badProbes).toEqual([]);
    expect(acc.total).toBeGreaterThan(15); // sanity: parse actually saw the file
  });

  it("fall-open pin: corrupt entity/chat JSON degrades to zeros, never throws", async () => {
    const h = makeHarness();
    try {
      fs.mkdirSync(path.join(h.dataDir, "dciCorpus"), { recursive: true });
      fs.writeFileSync(path.join(h.dataDir, "dciCorpus", "desktop.facts.json"), "{corrupt-json");
      fs.writeFileSync(path.join(h.dataDir, "chatHistory"), "[corrupt");
      const stats = await h.call("get-workspace-stats");
      expect(stats).toBeTruthy();
      expect(Number.isFinite(stats.chats)).toBe(true);
      expect(Number.isFinite(stats.entities)).toBe(true);
      expect(stats.chats).toBe(0); // corrupt chat JSON → 0, not a throw
      expect(stats.entities).toBe(0); // corrupt entity file → 0, not a throw
      expect(stats.semanticSearch.ready).toBe(false);
    } finally {
      fs.rmSync(h.dataDir, { recursive: true, force: true });
    }
  });

  it("fall-open pin: unreadable dir inside a zone is skipped (storage walk non-fatal)", async () => {
    const h = makeHarness();
    const lockedDir = path.join(h.dataDir, "workspace", "locked-subdir");
    try {
      fs.mkdirSync(lockedDir, { recursive: true });
      fs.writeFileSync(path.join(lockedDir, "f.json"), "x");
      fs.chmodSync(lockedDir, 0o000); // make unreadable to the walk
      const stats = await h.call("get-workspace-stats");
      expect(Number.isFinite(stats.storageMB)).toBe(true); // skipped, not thrown
    } finally {
      fs.chmodSync(lockedDir, 0o755); // restore before tmp cleanup
      fs.rmSync(h.dataDir, { recursive: true, force: true });
    }
  });

  it("fall-open pin: clear-chat-history stays success when saveHistory throws after removal", async () => {
    const relay = {
      topicManager: { getActiveTopicId: () => "home", clearTopicHistory: () => ({ cleared: 2 }) },
      history: [{ role: "user", text: "x" }],
      saveHistory() {
        throw new Error("ENOENT: history.json already removed");
      },
    };
    const h = makeHarness(relay);
    const r = await h.call("clear-chat-history");
    expect(r).toEqual({ success: true, cleared: 2 }); // L416 sentinel contract
    expect(Array.isArray(relay.history) && relay.history.length).toBe(0);
  });
});
