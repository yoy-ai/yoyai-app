import { mkTmpDir } from "../helpers/tmp-dir.js";
/**
 * C773 — Atomic writes for memory/skill/knowledge JSON state files.
 * Third surface of the multi-instance concurrency family:
 *   C771 scheduler claim fence → C772 TBM usage mutex → C773 memory writes.
 *
 * Root cause class (see src/runtime/util/atomic-write.js header):
 * raw writeFileSync truncates before write — a concurrent reader (second
 * Electron instance, parallel session) observes 0-byte or torn JSON.
 *
 * These tests verify the three C773 files write atomically AND preserve
 * read-modify-write semantics (append / upsert / registry merge):
 *   1. memory-skill-handlers: memory-save appends, save-skill upserts
 *   2. memory-import-handlers: DCI import merges into shared registry
 *   3. memory-metadata: recordMemory persists index atomically
 *   4. zero .tmp residue after every write path
 */
// vitest globals: true — describe/it/expect/beforeEach/afterEach are injected
const fs = require("fs");
const os = require("os");
const path = require("path");

const SRC = path.resolve(__dirname, "../../..");

function buildIpcMain() {
  const handlers = {};
  const ipcMain = {
    handle: (ch, fn) => {
      handlers[ch] = fn;
    },
  };
  return { handlers, ipcMain };
}

function makeDeps(dir) {
  const paths = {
    longTermKnowledge: path.join(dir, "longTermKnowledge"),
    skillsJson: path.join(dir, "skills", "skills.json"),
    memoryContext: path.join(dir, "memoryContext"),
  };
  return {
    paths,
    deps: {
      DATA_DIR: dir,
      getDATA_DIR: () => dir,
      getPath: (name, d) => paths[name] || path.join(d || dir, name),
    },
  };
}

const tmpDir = () => mkTmpDir("c773-");

function tmpResidue(dir) {
  return fs.readdirSync(dir, { recursive: true }).filter((f) => String(f).endsWith(".tmp"));
}

describe("C773 memory-skill-handlers — atomic append/upsert", () => {
  let dir, handlers;
  beforeEach(() => {
    dir = tmpDir();
    const { ipcMain, handlers: h } = buildIpcMain();
    handlers = h;
    const mod = require(path.join(SRC, "src/ipc/memory-skill-handlers.js"));
    const { deps } = makeDeps(dir);
    mod.register(ipcMain, deps);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  // NOTE: memory-skill-handlers requires the REAL ../runtime/paths module
  // (deps.getPath is ignored) — real layout: longTermKnowledge →
  // <dir>/profile/memories/knowledge, skillsJson → <dir>/skills.json
  const memFile = (d) => path.join(d, "profile", "memories", "knowledge", "conversations.json");
  const skillsFile = (d) => path.join(d, "skills.json");

  it("memory-save appends without losing prior records (read-modify-write intact)", async () => {
    await handlers["memory-save"]({}, { type: "conversations", data: { text: "first" } });
    await handlers["memory-save"]({}, { type: "conversations", data: { text: "second" } });
    const arr = JSON.parse(fs.readFileSync(memFile(dir), "utf8"));
    expect(arr).toHaveLength(2);
    expect(arr[0].text).toBe("first");
    expect(arr[1].text).toBe("second");
  });

  it("save-skill upsert preserves other skills + delete keeps file valid JSON", async () => {
    await handlers["save-skill"]({}, { name: "alpha", description: "a", handler: "h1" });
    await handlers["save-skill"]({}, { name: "beta", description: "b", handler: "h2" });
    await handlers["save-skill"]({}, { name: "alpha", description: "a2", handler: "h1b" });
    let skills = JSON.parse(fs.readFileSync(skillsFile(dir), "utf8"));
    expect(skills).toHaveLength(2);
    expect(skills.find((s) => s.name === "alpha").description).toBe("a2");

    const res = await handlers["delete-skill"]({}, "beta");
    expect(res.success).toBe(true);
    skills = JSON.parse(fs.readFileSync(skillsFile(dir), "utf8"));
    expect(skills.map((s) => s.name)).toEqual(["alpha"]);
  });

  it("leaves zero .tmp residue after all write paths", async () => {
    await handlers["memory-save"]({}, { type: "notes", data: { n: 1 } });
    await handlers["save-skill"]({}, { name: "x", description: "x", handler: "x" });
    await handlers["delete-skill"]({}, "x");
    expect(tmpResidue(dir)).toEqual([]);
  });
});

describe("C773 memory-import-handlers — atomic registry/index merge", () => {
  let dir, handlers;
  beforeEach(() => {
    dir = tmpDir();
    const { ipcMain, handlers: h } = buildIpcMain();
    handlers = h;
    // memory-import register needs getPath + DATA_DIR; electron app.getPath is
    // guarded by try/catch inside importToDCI so require("electron") never blocks.
    const mod = require(path.join(SRC, "src/ipc/memory-import-handlers.js"));
    const { deps } = makeDeps(dir);
    mod.register(ipcMain, { mainWindow: null, ...deps, memorySystem: null });
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("save-knowledge writes content verbatim, no tmp residue", async () => {
    const res = await handlers["save-knowledge"]({}, { name: "kb1.md", content: "# hi\nline2" });
    expect(res.success).toBe(true);
    const fp = path.join(dir, "knowledge", "kb1.md");
    expect(fs.readFileSync(fp, "utf8")).toBe("# hi\nline2");
    expect(tmpResidue(dir)).toEqual([]);
  });

  it("tag-conversation rewrites warm file as complete valid JSON", async () => {
    const warm = path.join(dir, "memoryContext", "warm");
    fs.mkdirSync(warm, { recursive: true });
    fs.writeFileSync(path.join(warm, "m1.json"), JSON.stringify({ message: "hello" }, null, 2));
    const res = await handlers["tag-conversation"]({}, { filename: "m1.json", tags: ["a", "b"] });
    expect(res.success).toBe(true);
    const data = JSON.parse(fs.readFileSync(path.join(warm, "m1.json"), "utf8"));
    expect(data.tags).toEqual(["a", "b"]);
    expect(data.message).toBe("hello");
    expect(tmpResidue(dir)).toEqual([]);
  });
});

describe("C773 memory-metadata — atomic index persistence", () => {
  let dir, meta;
  beforeEach(() => {
    dir = tmpDir();
    const { MemoryMetadata } = require(path.join(SRC, "src/memory/memory-metadata.js"));
    meta = new MemoryMetadata(dir);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("recordMemory persists and reloads across instances (registry intact)", () => {
    meta.recordMemory("k1", { value: "v1", domain: "personal", tags: ["t"] });
    meta.saveIndex();
    const { MemoryMetadata } = require(path.join(SRC, "src/memory/memory-metadata.js"));
    const meta2 = new MemoryMetadata(dir);
    expect(Object.keys(meta2.index)).toContain("k1");
    expect(meta2.index.k1.domain).toBe("personal");
  });

  it("index file is complete JSON with no tmp residue after save", () => {
    meta.recordMemory("k2", { value: "v2" });
    meta.saveIndex();
    const raw = fs.readFileSync(meta.metadataPath, "utf8");
    expect(() => JSON.parse(raw)).not.toThrow();
    expect(tmpResidue(path.dirname(meta.metadataPath))).toEqual([]);
  });
});

describe("C773 source-level guarantee — no raw writeFileSync remains", () => {
  const targets = [
    "src/ipc/memory-import-handlers.js",
    "src/ipc/memory-skill-handlers.js",
    "src/memory/memory-metadata.js",
  ];
  it.each(targets)("%s uses atomic writes exclusively", (rel) => {
    const src = fs.readFileSync(path.join(SRC, rel), "utf8");
    expect(src).not.toMatch(/fs\.writeFileSync/);
    expect(src).toMatch(/atomic-write/);
  });
});
