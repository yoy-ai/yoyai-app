import { mkTmpDir } from "../helpers/tmp-dir.js";
/**
 * C775 — Atomic writes for the FOURTH shared-file surface:
 * tools-layer JSON state stores.
 *   C771 scheduler claim fence → C772 TBM usage mutex
 *   → C773 memory/skill/knowledge writes → C775 tools state layer:
 *     - failure-patterns.json  (Experience Graph L1, debounced flush)
 *     - flow-metrics.json      (P0 flow & latency metrics, PERSIST_EVERY=20)
 *     - generation-registry.json (image/video request dedup, survives restart)
 *
 * Root cause class (src/runtime/util/atomic-write.js header): raw
 * writeFileSync truncates before write — a concurrent reader (second
 * Electron instance, parallel session) observes 0-byte or torn JSON.
 *
 * These tests verify the three files write atomically AND preserve
 * read-modify-write semantics (signature dedup, state transitions,
 * cross-instance reload) with zero .tmp residue.
 */
// vitest globals: true — describe/it/expect/beforeEach/afterEach are injected
const fs = require("fs");
const os = require("os");
const path = require("path");

const SRC = path.resolve(__dirname, "../../..");

const tmpDir = () => mkTmpDir("c775-");

function tmpResidue(dir) {
  return fs.readdirSync(dir, { recursive: true }).filter((f) => String(f).endsWith(".tmp"));
}

/** Load a module fresh with YOY_DATA_DIR pointed at a scratch dir.
 *  failure-patterns and flow-metrics cache state at module level, so a
 *  cache-busting require is required for per-test isolation. */
function freshRequire(rel, envDir) {
  process.env.YOY_DATA_DIR = envDir;
  const abs = path.join(SRC, rel);
  delete require.cache[require.resolve(abs)];
  return require(abs);
}

describe("C775 generation-registry — atomic registry writes", () => {
  let dir;
  beforeEach(() => {
    dir = tmpDir();
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("markInFlight → markCompleted round-trips as valid JSON + survives reload", () => {
    const { createGenerationRegistry } = require(path.join(SRC, "src/tools/generation-registry.js"));
    const reg = createGenerationRegistry(dir);
    const key = reg.markInFlight({ type: "img", prompt: "a cat", model: "fal" });
    expect(reg.get(key).state).toBe("in-flight");
    reg.markCompleted(key, { localPath: "/tmp/x.png", url: "https://x/y.png" });

    // on-disk file is ALWAYS parseable (never torn under concurrent read)
    const raw = fs.readFileSync(path.join(dir, "generation-registry.json"), "utf8");
    expect(() => JSON.parse(raw)).not.toThrow();
    const disk = JSON.parse(raw);
    expect(disk[key].state).toBe("completed");
    expect(disk[key].localPath).toBe("/tmp/x.png");

    // cross-instance reload (restart dedup): a new registry sees the entry
    const reg2 = createGenerationRegistry(dir);
    expect(reg2.get(key).state).toBe("completed");
  });

  it("markFailed keeps file valid JSON + zero .tmp residue after all write paths", () => {
    const { createGenerationRegistry } = require(path.join(SRC, "src/tools/generation-registry.js"));
    const reg = createGenerationRegistry(dir);
    const k1 = reg.markInFlight({ type: "img", prompt: "one" });
    const k2 = reg.markInFlight({ type: "vid", prompt: "two" });
    reg.markFailed(k1, "boom");
    reg.markCompleted(k2, { url: "https://x" });
    const disk = JSON.parse(fs.readFileSync(path.join(dir, "generation-registry.json"), "utf8"));
    expect(disk[k1].state).toBe("failed");
    expect(disk[k2].state).toBe("completed");
    expect(tmpResidue(dir)).toEqual([]);
  });
});

describe("C775 flow-metrics — atomic persist", () => {
  let dir;
  beforeEach(() => {
    dir = tmpDir();
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    delete process.env.YOY_DATA_DIR;
  });

  it("flush() writes valid JSON state, zero .tmp residue", () => {
    const fm = freshRequire("src/tools/flow-metrics.js", dir);
    fm.onToolStart("shell_exec");
    fm.flush();
    const f = path.join(dir, "system", "flow-metrics.json");
    expect(fs.existsSync(f)).toBe(true);
    const disk = JSON.parse(fs.readFileSync(f, "utf8")); // never torn
    expect(typeof disk).toBe("object");
    expect(Array.isArray(disk.flows)).toBe(true);
    expect(tmpResidue(dir)).toEqual([]);
  });
});

describe("C775 failure-patterns — atomic pattern store", () => {
  let dir;
  beforeEach(() => {
    dir = tmpDir();
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    delete process.env.YOY_DATA_DIR;
  });

  it("backfill aggregates jsonl → immediate atomic write, dedup by signature", () => {
    const fp = freshRequire("src/tools/failure-patterns.js", dir);
    const jsonl = path.join(dir, "failure-log.jsonl");
    const line = (n) =>
      JSON.stringify({
        toolName: "web_search",
        error: `boom ${n} at /a/b/c.js:12`,
        args: { q: `q${n}` },
        ts: "2026-11-08T00:00:00Z",
      });
    fs.writeFileSync(jsonl, [line(1), line(2), "not-json{"].join("\n"), "utf8");

    const res = fp.backfill(jsonl);
    expect(res.success).toBe(true);
    expect(res.ingested).toBe(2);
    expect(res.skipped).toBe(1);
    // digits/paths stripped from fingerprint → both lines collapse to 1 pattern
    expect(res.total).toBe(1);

    const f = path.join(dir, "system", "failure-patterns.json");
    const disk = JSON.parse(fs.readFileSync(f, "utf8")); // never torn
    expect(disk.patterns).toHaveLength(1);
    expect(disk.patterns[0].count).toBe(2);
    expect(disk.stats.totalIngested).toBe(2);
    expect(tmpResidue(dir)).toEqual([]);
  });
});

describe("C775 source-level guard — no raw writeFileSync in tools state layer", () => {
  const files = ["src/tools/failure-patterns.js", "src/tools/flow-metrics.js", "src/tools/generation-registry.js"];

  it.each(files)("%s writes JSON state only via atomic-write", (rel) => {
    const src = fs.readFileSync(path.join(SRC, rel), "utf8");
    expect((src.match(/writeFileSync/g) || []).length).toBe(0);
    expect(src).toMatch(/writeJsonAtomicSync/);
  });
});
